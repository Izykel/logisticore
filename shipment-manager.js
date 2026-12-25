// Shared constants, helpers and the API client used by the website and the
// staff dashboard. All data lives in the database behind the /api server.

const STATUSES = ["Pending", "In Transit", "Out for Delivery", "Delivered"];
const QUOTE_STATUSES = ["New", "Contacted", "Won", "Lost"];
const CURRENCIES = ["USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR", "CAD", "AUD", "AED", "INR", "CNY", "JPY"];
const PAYMENT_STATUSES = ["Unpaid", "Paid"];
const MAX_PHOTO_CHARS = 600000; // ~450 KB image once decoded

// Pages under /page/ and the homepage both talk to /api on the same server
const API_BASE = "/api";

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0);
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    /* empty or non-JSON body */
  }
  if (!res.ok) throw new ApiError((data && data.error) || `Request failed (${res.status}).`, res.status);
  return data;
}

function normalizeTracking(trackingNumber) {
  return String(trackingNumber || "").trim().toUpperCase();
}

function isValidTracking(trackingNumber) {
  return /^[A-Z0-9-]{3,20}$/.test(normalizeTracking(trackingNumber));
}

function findCountry(locationName) {
  const key = String(locationName || "").trim().toLowerCase();
  return countryDatabase[key] || null;
}

// ---- Public ----
async function getShipmentLocation(trackingNumber) {
  const tracking = normalizeTracking(trackingNumber);
  if (!isValidTracking(tracking)) return null;
  try {
    return await api(`/track/${encodeURIComponent(tracking)}`);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

function saveQuoteRequest(data) {
  return api("/quotes", { method: "POST", body: data }).then((r) => r.id);
}

// ---- Staff ----
const staffApi = {
  login: (username, password) => api("/auth/login", { method: "POST", body: { username, password } }),
  logout: () => api("/auth/logout", { method: "POST", body: {} }),
  me: () => api("/auth/me"),
  shipments: () => api("/admin/shipments"),
  shipment: (id) => api(`/admin/shipments/${encodeURIComponent(normalizeTracking(id))}`),
  saveShipment: (id, location, status, details) =>
    api(`/admin/shipments/${encodeURIComponent(normalizeTracking(id))}`, {
      method: "PUT",
      body: { location, status, details },
    }),
  deleteShipment: (id) => api(`/admin/shipments/${encodeURIComponent(normalizeTracking(id))}`, { method: "DELETE" }),
  quotes: () => api("/admin/quotes"),
  setQuoteStatus: (id, status) =>
    api(`/admin/quotes/${encodeURIComponent(id)}`, { method: "PATCH", body: { status } }),
  deleteQuote: (id) => api(`/admin/quotes/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

// ---- Shared helpers ----
function formatFee(s) {
  if (s.fee === null || s.fee === undefined) return "";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: s.currency || "USD" }).format(s.fee);
  } catch (e) {
    return `${s.currency || ""} ${s.fee}`;
  }
}

// Photo URLs come from our own API only
function isPhotoUrl(url) {
  return typeof url === "string" && /^\/api\/photos\/[A-Z0-9%-]+\?v=\d+$/.test(url);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function formatDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  return isNaN(d) ? value : d.toLocaleString();
}

function statusClass(status) {
  return "status-" + String(status).toLowerCase().replace(/\s+/g, "-");
}
