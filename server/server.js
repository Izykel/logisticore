// LogistiCore web server: serves the website and the JSON API backed by Neon Postgres.
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const express = require("express");
const db = require("./db");
const auth = require("./auth");

const ROOT = path.join(__dirname, "..");
const PORT = Number(process.env.PORT) || 5510;

// Reuse the browser's country list so both sides agree on names and coordinates
const countries = (() => {
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "locations.js"), "utf8") + ";this.c = countryDatabase;", ctx);
  return ctx.c;
})();
const findCountry = (name) => countries[String(name || "").trim().toLowerCase()] || null;

const app = express();
app.disable("x-powered-by");
if (process.env.TRUST_PROXY) app.set("trust proxy", process.env.TRUST_PROXY);

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  next();
});

// ---------- Small helpers ----------
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, message, code = 400) => res.status(code).json({ error: message });

const normalizeTracking = (v) => String(v || "").trim().toUpperCase();
const validTracking = (v) => /^[A-Z0-9-]{3,20}$/.test(v);
const text = (v, max) => String(v ?? "").trim().slice(0, max);
function number(v, { min = 0, max = 1e9, integer = false } = {}) {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return integer ? Math.round(n) : Math.round(n * 100) / 100;
}

// Simple in-memory rate limit (per IP, per bucket)
const hits = new Map();
function rateLimit(bucket, max, windowMs) {
  return (req, res, next) => {
    const key = `${bucket}:${req.ip}`;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.reset < now) {
      hits.set(key, { n: 1, reset: now + windowMs });
      return next();
    }
    if (++entry.n > max) {
      res.setHeader("Retry-After", Math.ceil((entry.reset - now) / 1000));
      return bad(res, "Too many attempts. Please wait a few minutes and try again.", 429);
    }
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
}, 60000).unref();

// Writes must be JSON: blocks cross-site form posts
function jsonOnly(req, res, next) {
  if (["POST", "PUT", "PATCH"].includes(req.method) && !req.is("application/json")) {
    return bad(res, "Send JSON.", 415);
  }
  next();
}

const requireStaff = ah(async (req, res, next) => {
  const user = auth.sessionUser(req);
  if (!user || !(await db.staffExists(user))) return bad(res, "Please log in again.", 401);
  req.staff = user;
  next();
});

const MAX_PHOTO_BYTES = 450 * 1024;
function decodePhoto(dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!m) return { error: "Photo must be a JPG, PNG or WebP image." };
  const data = Buffer.from(m[2], "base64");
  if (data.length > MAX_PHOTO_BYTES) return { error: "Photo is too large (450 KB max)." };
  const sig = data.subarray(0, 12);
  const ok =
    (m[1] === "jpeg" && sig[0] === 0xff && sig[1] === 0xd8) ||
    (m[1] === "png" && sig.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) ||
    (m[1] === "webp" && sig.subarray(0, 4).toString() === "RIFF" && sig.subarray(8, 12).toString() === "WEBP");
  if (!ok) return { error: "That file isn't a valid image." };
  return { photo: { data, type: `image/${m[1]}` } };
}

// ---------- API ----------
const api = express.Router();
api.use(express.json({ limit: "1mb" }));
api.use(jsonOnly);

api.get("/health", ah(async (req, res) => {
  await db.pool.query("SELECT 1");
  res.json({ ok: true });
}));

// Public tracking lookup
api.get("/track/:tracking", rateLimit("track", 120, 60000), ah(async (req, res) => {
  const tracking = normalizeTracking(req.params.tracking);
  if (!validTracking(tracking)) return bad(res, "Not a valid tracking number.", 404);
  const s = await db.getShipment(tracking);
  if (!s) return bad(res, "No shipment found.", 404);
  delete s.createdAt;
  res.setHeader("Cache-Control", "no-store");
  res.json(s);
}));

api.get("/photos/:tracking", ah(async (req, res) => {
  const tracking = normalizeTracking(req.params.tracking);
  if (!validTracking(tracking)) return res.sendStatus(404);
  const p = await db.getPhoto(tracking);
  if (!p) return res.sendStatus(404);
  res.setHeader("Content-Type", p.type);
  res.setHeader("Cache-Control", "private, max-age=86400"); // URL changes when the shipment is updated
  res.setHeader("Content-Security-Policy", "default-src 'none'");
  res.send(p.data);
}));

// Public quote request form
api.post("/quotes", rateLimit("quote", 5, 3600000), ah(async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.status(201).json({ id: "Q-OK" }); // honeypot: bots fill hidden fields
  const q = {
    name: text(b.name, 100),
    email: text(b.email, 200),
    from: text(b.from, 80),
    to: text(b.to, 80),
    service: text(b.service, 40),
    weightKg: number(b.weightKg, { min: 0.1, max: 1e6 }),
    details: text(b.details, 2000),
    estimate: text(b.estimate, 120),
  };
  if (!q.name) return bad(res, "Please enter your name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q.email)) return bad(res, "Please enter a valid email address.");
  if (!q.from || !q.to) return bad(res, "Please enter where you're shipping from and to.");
  if (!["Air Freight", "Ocean Freight", "Warehousing"].includes(q.service)) return bad(res, "Please choose a service.");
  if (q.weightKg === null) return bad(res, "Please enter the weight in kg.");
  const id = await db.createQuote(q);
  res.status(201).json({ id });
}));

// Staff sign-in
api.post("/auth/login", rateLimit("login", 10, 15 * 60000), ah(async (req, res) => {
  const username = text(req.body?.username, 60).toLowerCase();
  const password = String(req.body?.password ?? "").slice(0, 200);
  if (!username || !password) return bad(res, "Enter your username and password.");
  const hash = await db.getStaffHash(username);
  if (!auth.verifyPassword(password, hash)) return bad(res, "Invalid username or password.", 401);
  auth.setSessionCookie(req, res, username);
  res.json({ username });
}));

api.post("/auth/logout", (req, res) => {
  auth.clearSessionCookie(req, res);
  res.json({ ok: true });
});

api.get("/auth/me", requireStaff, (req, res) => res.json({ username: req.staff }));

// Staff-only: shipments
api.get("/admin/shipments", requireStaff, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await db.listShipments());
}));

api.get("/admin/shipments/:tracking", requireStaff, ah(async (req, res) => {
  const s = await db.getShipment(normalizeTracking(req.params.tracking));
  if (!s) return bad(res, "No shipment found.", 404);
  res.setHeader("Cache-Control", "no-store");
  res.json(s);
}));

api.put("/admin/shipments/:tracking", requireStaff, ah(async (req, res) => {
  const tracking = normalizeTracking(req.params.tracking);
  if (!validTracking(tracking)) return bad(res, "Tracking number must be 3–20 letters, numbers or dashes.");
  const b = req.body || {};
  const country = findCountry(b.location);
  if (!country) return bad(res, `"${text(b.location, 80)}" is not a known country.`);
  const status = db.STATUSES.includes(b.status) ? b.status : "In Transit";

  let details;
  if (b.details && typeof b.details === "object") {
    const d = b.details;
    details = {
      fee: number(d.fee),
      currency: db.CURRENCIES.includes(d.currency) ? d.currency : "USD",
      paymentStatus: db.PAYMENT_STATUSES.includes(d.paymentStatus) ? d.paymentStatus : "Unpaid",
      description: text(d.description, 200),
      weightKg: number(d.weightKg, { max: 1e6 }),
      pieces: number(d.pieces, { min: 1, max: 100000, integer: true }),
      receiver: text(d.receiver, 80),
    };
    if (d.photo === "" || d.photo === null) details.photo = null;
    else if (d.photo !== undefined) {
      const p = decodePhoto(d.photo);
      if (p.error) return bad(res, p.error);
      details.photo = p.photo;
    }
  }

  const { created } = await db.upsertShipment({ tracking, country, status, details });
  res.status(created ? 201 : 200).json({
    created,
    message: `Shipment ${tracking} ${created ? "created" : "updated"}: ${country.name}, ${status}`,
  });
}));

api.delete("/admin/shipments/:tracking", requireStaff, ah(async (req, res) => {
  const ok = await db.deleteShipment(normalizeTracking(req.params.tracking));
  if (!ok) return bad(res, "No shipment found.", 404);
  res.json({ ok: true });
}));

// Staff-only: quote requests
api.get("/admin/quotes", requireStaff, ah(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await db.listQuotes());
}));

api.patch("/admin/quotes/:id", requireStaff, ah(async (req, res) => {
  const status = req.body?.status;
  if (!db.QUOTE_STATUSES.includes(status)) return bad(res, "Unknown status.");
  const ok = await db.setQuoteStatus(text(req.params.id, 40), status);
  if (!ok) return bad(res, "Quote request not found.", 404);
  res.json({ ok: true });
}));

api.delete("/admin/quotes/:id", requireStaff, ah(async (req, res) => {
  const ok = await db.deleteQuote(text(req.params.id, 40));
  if (!ok) return bad(res, "Quote request not found.", 404);
  res.json({ ok: true });
}));

api.use((req, res) => bad(res, "Not found.", 404));
app.use("/api", api);

// ---------- Website ----------
// Only the site's own files are served; server code, .env and node_modules never are.
const staticOpts = { dotfiles: "deny", index: false, maxAge: "1h" };

app.get("/page/admin.html", (req, res, next) => {
  // Don't even send the dashboard page to someone who isn't signed in
  if (!auth.sessionUser(req)) return res.redirect(302, "/page/login.html");
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.use("/page", express.static(path.join(ROOT, "page"), staticOpts));
app.use("/asset", express.static(path.join(ROOT, "asset"), { ...staticOpts, maxAge: "7d" }));
for (const file of ["index.html", "styles.css", "script.js", "locations.js", "shipment-manager.js"]) {
  app.get("/" + file, (req, res) => res.sendFile(path.join(ROOT, file), { maxAge: file.endsWith(".html") ? 0 : "1h" }));
}
app.get("/", (req, res) => res.sendFile(path.join(ROOT, "index.html")));
app.get("/admin", (req, res) => res.redirect(302, "/page/admin.html"));

app.use((req, res) => res.status(404).type("text").send("Not found"));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === "entity.too.large") return bad(res, "That upload is too large.", 413);
  if (err.type === "entity.parse.failed") return bad(res, "Invalid JSON.");
  console.error(err);
  bad(res, "Something went wrong on our side. Please try again.", 500);
});

(async () => {
  auth.secret(); // fail fast if missing
  await db.migrate();
  const staff = await db.countStaff();
  app.listen(PORT, () => {
    console.log(`LogistiCore running at http://localhost:${PORT}`);
    if (!staff) console.log("No staff accounts yet. Create one with:  npm run create-staff -- <username>");
  });
})().catch((e) => {
  console.error("Could not start:", e.message);
  process.exit(1);
});
