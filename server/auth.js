// Staff passwords (scrypt) and signed session cookies.
const crypto = require("crypto");

const COOKIE = "lc_session";
const SESSION_HOURS = 12;

function secret() {
  const s = process.env.SESSION_SECRET || "";
  if (s.length < 32) {
    console.error("SESSION_SECRET must be set in .env (at least 32 characters).");
    process.exit(1);
  }
  return s;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

// A fixed hash to compare against when the username doesn't exist,
// so a wrong username takes as long as a wrong password.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString("hex"));

function verifyPassword(password, stored) {
  const [scheme, saltB64, hashB64] = String(stored || DUMMY_HASH).split("$");
  if (scheme !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, "base64"), expected.length, {
    N: 16384, r: 8, p: 1,
  });
  return crypto.timingSafeEqual(actual, expected) && !!stored;
}

function sign(payload) {
  return crypto.createHmac("sha256", secret()).update(payload).digest("base64url");
}

function createSessionToken(username) {
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const payload = Buffer.from(JSON.stringify({ u: username, exp })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function readSessionToken(token) {
  if (!token || typeof token !== "string") return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const { u, exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (typeof u !== "string" || !(exp > Date.now())) return null;
    return u;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  String(header || "")
    .split(";")
    .forEach((part) => {
      const i = part.indexOf("=");
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    });
  return out;
}

function cookieOptions(req) {
  const secure = req.secure || process.env.NODE_ENV === "production";
  return `Path=/; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}

function setSessionCookie(req, res, username) {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${createSessionToken(username)}; Max-Age=${SESSION_HOURS * 3600}; ${cookieOptions(req)}`,
  );
}

function clearSessionCookie(req, res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; Max-Age=0; ${cookieOptions(req)}`);
}

function sessionUser(req) {
  return readSessionToken(parseCookies(req.headers.cookie)[COOKIE]);
}

module.exports = {
  secret, hashPassword, verifyPassword, setSessionCookie, clearSessionCookie, sessionUser,
};
