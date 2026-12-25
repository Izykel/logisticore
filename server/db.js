// Postgres (Neon) connection, schema and data access.
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  console.error(
    "DATABASE_URL is not set. Copy .env.example to .env and paste your Neon connection string into it.",
  );
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: true },
  max: 5,
  idleTimeoutMillis: 30000,
});

const STATUSES = ["Pending", "In Transit", "Out for Delivery", "Delivered"];
const QUOTE_STATUSES = ["New", "Contacted", "Won", "Lost"];
const CURRENCIES = ["USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR", "CAD", "AUD", "AED", "INR", "CNY", "JPY"];
const PAYMENT_STATUSES = ["Unpaid", "Paid"];

const list = (arr) => arr.map((s) => `'${s.replace(/'/g, "''")}'`).join(", ");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shipments (
  tracking       text PRIMARY KEY CHECK (tracking ~ '^[A-Z0-9-]{3,20}$'),
  country        text NOT NULL,
  lat            double precision NOT NULL,
  lng            double precision NOT NULL,
  status         text NOT NULL CHECK (status IN (${list(STATUSES)})),
  fee            numeric(14,2) CHECK (fee >= 0),
  currency       text NOT NULL DEFAULT 'USD' CHECK (currency IN (${list(CURRENCIES)})),
  payment_status text NOT NULL DEFAULT 'Unpaid' CHECK (payment_status IN (${list(PAYMENT_STATUSES)})),
  description    text NOT NULL DEFAULT '',
  weight_kg      numeric(12,2) CHECK (weight_kg >= 0),
  pieces         integer CHECK (pieces >= 1),
  receiver       text NOT NULL DEFAULT '',
  photo          bytea,
  photo_type     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_updated   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shipment_events (
  id         bigserial PRIMARY KEY,
  tracking   text NOT NULL REFERENCES shipments(tracking) ON DELETE CASCADE,
  country    text NOT NULL,
  status     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shipment_events_tracking_idx ON shipment_events (tracking, created_at);

CREATE TABLE IF NOT EXISTS quotes (
  id           text PRIMARY KEY,
  name         text NOT NULL,
  email        text NOT NULL,
  from_country text NOT NULL,
  to_country   text NOT NULL,
  service      text NOT NULL,
  weight_kg    numeric(12,2) NOT NULL,
  details      text NOT NULL DEFAULT '',
  estimate     text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'New' CHECK (status IN (${list(QUOTE_STATUSES)})),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quotes_created_idx ON quotes (created_at DESC);

CREATE TABLE IF NOT EXISTS staff_users (
  username      text PRIMARY KEY,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_meta (
  key   text PRIMARY KEY,
  value text NOT NULL
);
`;

// Sample shipments for the "try a sample" chips on the homepage. Added once,
// on first start; deleting them later does not bring them back.
const DEMO_SHIPMENTS = [
  ["PKG001", "United Kingdom", 51.5074, -0.1278, "In Transit"],
  ["PKG002", "France", 48.8566, 2.3522, "In Transit"],
  ["PKG003", "Japan", 35.6762, 139.6503, "Delivered"],
  ["PKG004", "Australia", -33.8688, 151.2093, "In Transit"],
  ["PKG005", "Singapore", 1.3521, 103.8198, "Out for Delivery"],
];

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(724411)"); // one migrator at a time
    await client.query(SCHEMA);
    const seeded = await client.query("SELECT 1 FROM app_meta WHERE key = 'demo_seeded'");
    if (!seeded.rowCount) {
      for (const [tracking, country, lat, lng, status] of DEMO_SHIPMENTS) {
        const r = await client.query(
          `INSERT INTO shipments (tracking, country, lat, lng, status) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (tracking) DO NOTHING`,
          [tracking, country, lat, lng, status],
        );
        if (r.rowCount) {
          await client.query("INSERT INTO shipment_events (tracking, country, status) VALUES ($1,$2,$3)", [
            tracking, country, status,
          ]);
        }
      }
      await client.query("INSERT INTO app_meta (key, value) VALUES ('demo_seeded', now()::text)");
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

function shipmentFromRow(r) {
  const updated = new Date(r.last_updated).toISOString();
  return {
    tracking: r.tracking,
    country: r.country,
    lat: r.lat,
    lng: r.lng,
    status: r.status,
    fee: num(r.fee),
    currency: r.currency,
    paymentStatus: r.payment_status,
    description: r.description,
    weightKg: num(r.weight_kg),
    pieces: r.pieces,
    receiver: r.receiver,
    photoUrl: r.has_photo ? `/api/photos/${encodeURIComponent(r.tracking)}?v=${Date.parse(updated)}` : "",
    createdAt: new Date(r.created_at).toISOString(),
    lastUpdated: updated,
  };
}

const SHIPMENT_COLS = `tracking, country, lat, lng, status, fee, currency, payment_status, description,
  weight_kg, pieces, receiver, (photo IS NOT NULL) AS has_photo, created_at, last_updated`;

async function getShipment(tracking) {
  const r = await pool.query(`SELECT ${SHIPMENT_COLS} FROM shipments WHERE tracking = $1`, [tracking]);
  if (!r.rowCount) return null;
  const ev = await pool.query(
    "SELECT country, status, created_at FROM shipment_events WHERE tracking = $1 ORDER BY created_at, id",
    [tracking],
  );
  return {
    ...shipmentFromRow(r.rows[0]),
    history: ev.rows.map((e) => ({ country: e.country, status: e.status, time: new Date(e.created_at).toISOString() })),
  };
}

async function listShipments() {
  const r = await pool.query(`SELECT ${SHIPMENT_COLS} FROM shipments ORDER BY last_updated DESC`);
  return r.rows.map(shipmentFromRow);
}

async function getPhoto(tracking) {
  const r = await pool.query("SELECT photo, photo_type FROM shipments WHERE tracking = $1 AND photo IS NOT NULL", [
    tracking,
  ]);
  return r.rowCount ? { data: r.rows[0].photo, type: r.rows[0].photo_type } : null;
}

// Create or update. `details` undefined = keep existing parcel details.
// details.photo: undefined = keep, null = remove, {data, type} = replace.
async function upsertShipment({ tracking, country, status, details }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const ex = await client.query("SELECT country, status FROM shipments WHERE tracking = $1 FOR UPDATE", [tracking]);
    const existing = ex.rows[0];

    if (!existing) {
      const d = details || {};
      await client.query(
        `INSERT INTO shipments (tracking, country, lat, lng, status, fee, currency, payment_status,
           description, weight_kg, pieces, receiver, photo, photo_type)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          tracking, country.name, country.lat, country.lng, status,
          d.fee ?? null, d.currency || "USD", d.paymentStatus || "Unpaid", d.description || "",
          d.weightKg ?? null, d.pieces ?? null, d.receiver || "",
          d.photo ? d.photo.data : null, d.photo ? d.photo.type : null,
        ],
      );
    } else {
      await client.query(
        `UPDATE shipments SET country = $2, lat = $3, lng = $4, status = $5, last_updated = now() WHERE tracking = $1`,
        [tracking, country.name, country.lat, country.lng, status],
      );
      if (details) {
        await client.query(
          `UPDATE shipments SET fee = $2, currency = $3, payment_status = $4, description = $5,
             weight_kg = $6, pieces = $7, receiver = $8 WHERE tracking = $1`,
          [
            tracking, details.fee, details.currency, details.paymentStatus, details.description,
            details.weightKg, details.pieces, details.receiver,
          ],
        );
        if (details.photo === null) {
          await client.query("UPDATE shipments SET photo = NULL, photo_type = NULL WHERE tracking = $1", [tracking]);
        } else if (details.photo) {
          await client.query("UPDATE shipments SET photo = $2, photo_type = $3 WHERE tracking = $1", [
            tracking, details.photo.data, details.photo.type,
          ]);
        }
      }
    }

    // A new line in the history only when the parcel moved or changed status
    if (!existing || existing.country !== country.name || existing.status !== status) {
      await client.query("INSERT INTO shipment_events (tracking, country, status) VALUES ($1,$2,$3)", [
        tracking, country.name, status,
      ]);
    }
    await client.query("COMMIT");
    return { created: !existing };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function deleteShipment(tracking) {
  const r = await pool.query("DELETE FROM shipments WHERE tracking = $1", [tracking]);
  return r.rowCount > 0;
}

function quoteFromRow(r) {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    from: r.from_country,
    to: r.to_country,
    service: r.service,
    weightKg: num(r.weight_kg),
    details: r.details,
    estimate: r.estimate,
    status: r.status,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

async function createQuote(q) {
  const id = "Q-" + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
  await pool.query(
    `INSERT INTO quotes (id, name, email, from_country, to_country, service, weight_kg, details, estimate)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, q.name, q.email, q.from, q.to, q.service, q.weightKg, q.details, q.estimate],
  );
  return id;
}

async function listQuotes() {
  const r = await pool.query("SELECT * FROM quotes ORDER BY created_at DESC LIMIT 1000");
  return r.rows.map(quoteFromRow);
}

async function setQuoteStatus(id, status) {
  const r = await pool.query("UPDATE quotes SET status = $2 WHERE id = $1", [id, status]);
  return r.rowCount > 0;
}

async function deleteQuote(id) {
  const r = await pool.query("DELETE FROM quotes WHERE id = $1", [id]);
  return r.rowCount > 0;
}

async function getStaffHash(username) {
  const r = await pool.query("SELECT password_hash FROM staff_users WHERE username = $1", [username]);
  return r.rowCount ? r.rows[0].password_hash : null;
}

async function setStaffPassword(username, hash) {
  await pool.query(
    `INSERT INTO staff_users (username, password_hash) VALUES ($1, $2)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
    [username, hash],
  );
}

async function staffExists(username) {
  const r = await pool.query("SELECT 1 FROM staff_users WHERE username = $1", [username]);
  return r.rowCount > 0;
}

async function countStaff() {
  const r = await pool.query("SELECT count(*)::int AS n FROM staff_users");
  return r.rows[0].n;
}

module.exports = {
  pool, migrate, STATUSES, QUOTE_STATUSES, CURRENCIES, PAYMENT_STATUSES,
  getShipment, listShipments, getPhoto, upsertShipment, deleteShipment,
  createQuote, listQuotes, setQuoteStatus, deleteQuote,
  getStaffHash, setStaffPassword, staffExists, countStaff,
};
