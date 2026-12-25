let map;
let currentMarker;

document.addEventListener("DOMContentLoaded", () => {
  initializeMap();
  initNav();
  initForms();
  initContainerTilt();
  initQuoteEstimator();
  initServiceShortcuts();
  initScrollChrome();
  document.getElementById("year").textContent = new Date().getFullYear();
});

/* ---------------- Instant estimate ----------------
   ILLUSTRATIVE RATES — replace with your real pricing before going live. */
const RATES = {
  "Air Freight": { base: 45, perKg: 4.2, minDays: 1, maxDays: 5 },
  "Ocean Freight": { base: 180, perKg: 0.35, minDays: 12, maxDays: 40 },
  "Warehousing": { perPalletMonth: 18, kgPerPallet: 500 },
};

function distanceKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const money = (n) => "$" + Math.round(n).toLocaleString("en-US");

function initQuoteEstimator() {
  document.getElementById("countryList").innerHTML = Object.values(countryDatabase)
    .map((c) => `<option value="${escapeHtml(c.name)}"></option>`)
    .join("");
  const form = document.getElementById("quoteForm");
  ["from", "to", "service", "weight"].forEach((name) =>
    form.elements[name].addEventListener("input", updateEstimate),
  );
  updateEstimate();
}

function updateEstimate() {
  const form = document.getElementById("quoteForm");
  const box = document.getElementById("estimate");
  const valueEl = document.getElementById("estimateValue");
  const noteEl = document.getElementById("estimateNote");
  const service = form.elements.service.value;
  const kg = parseFloat(form.elements.weight.value);
  const from = findCountry(form.elements.from.value);
  const to = findCountry(form.elements.to.value);
  const fromTyped = form.elements.from.value.trim();
  const toTyped = form.elements.to.value.trim();

  const set = (value, note, ready) => {
    const changed = valueEl.textContent !== value;
    valueEl.textContent = value;
    noteEl.textContent = note;
    box.classList.toggle("ready", ready);
    if (ready && changed) {
      box.classList.add("flash");
      clearTimeout(updateEstimate.t);
      updateEstimate.t = setTimeout(() => box.classList.remove("flash"), 400);
    }
  };

  if (service === "Warehousing") {
    if (!(kg > 0)) return set("—", "Add the total weight to estimate storage.", false);
    const r = RATES.Warehousing;
    const pallets = Math.ceil(kg / r.kgPerPallet);
    return set(
      `${money(pallets * r.perPalletMonth)}/mo`,
      `About ${pallets} pallet${pallets > 1 ? "s" : ""}. Same-day dispatch on orders before 2 pm.`,
      true,
    );
  }

  if ((fromTyped && !from) || (toTyped && !to)) {
    return set("—", "Choose countries from the list to see an estimate.", false);
  }
  if (!from || !to || !(kg > 0)) {
    return set("—", "Add origin, destination and weight to see an estimate.", false);
  }

  const r = RATES[service];
  const km = distanceKm(from, to);
  const distanceFactor = 0.75 + Math.min(km, 20000) / 20000;
  const mid = r.base + kg * r.perKg * distanceFactor;
  const spread = (r.maxDays - r.minDays) * Math.min(km, 20000) / 20000;
  const days = Math.max(r.minDays, Math.round(r.minDays + spread));
  const daysHigh = Math.min(r.maxDays, days + (service === "Air Freight" ? 1 : 6));
  set(
    `${money(mid * 0.9)} – ${money(mid * 1.1)}`,
    `${from.name} to ${to.name}, about ${days}–${daysHigh} days door to door.`,
    true,
  );
}

function initServiceShortcuts() {
  document.querySelectorAll("[data-service]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const form = document.getElementById("quoteForm");
      form.elements.service.value = btn.dataset.service;
      updateEstimate();
      document.getElementById("quote").scrollIntoView({ behavior: "smooth" });
      setTimeout(() => form.elements.from.focus({ preventScroll: true }), 500);
    }),
  );
}

// Header gains a border once scrolled; mobile action bar appears after the hero
// and hides while the quote form is on screen.
function initScrollChrome() {
  const navbar = document.querySelector(".navbar");
  const bar = document.getElementById("mobileCta");
  const hero = document.getElementById("hero");
  const quote = document.getElementById("quote");
  let pastHero = false;
  let inQuote = false;
  const sync = () => bar.classList.toggle("show", pastHero && !inQuote);

  new IntersectionObserver(([e]) => {
    pastHero = !e.isIntersecting;
    navbar.classList.toggle("scrolled", pastHero || e.intersectionRatio < 0.9);
    sync();
  }, { threshold: [0, 0.9] }).observe(hero);

  new IntersectionObserver(([e]) => {
    inQuote = e.isIntersecting;
    sync();
  }, { threshold: 0.15 }).observe(quote);
}

// Container leans slightly toward the mouse (desktop only, respects reduced motion)
function initContainerTilt() {
  const hero = document.getElementById("hero");
  const img = document.querySelector(".container-float img");
  if (!hero || !img) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (!matchMedia("(hover: hover)").matches) return;

  hero.addEventListener("mousemove", (e) => {
    const r = img.getBoundingClientRect();
    const x = (e.clientX - (r.left + r.width / 2)) / window.innerWidth;
    const y = (e.clientY - (r.top + r.height / 2)) / window.innerHeight;
    img.style.setProperty("--tilt-y", `${(x * 14).toFixed(2)}deg`);
    img.style.setProperty("--tilt-x", `${(-y * 10).toFixed(2)}deg`);
  });
  hero.addEventListener("mouseleave", () => {
    img.style.setProperty("--tilt-x", "0deg");
    img.style.setProperty("--tilt-y", "0deg");
  });
}

function initializeMap() {
  if (typeof L === "undefined") {
    document.getElementById("map").innerHTML =
      '<p class="map-fallback">Map could not load. Check your internet connection.</p>';
    return;
  }
  map = L.map("map", { zoomControl: false, scrollWheelZoom: false }).setView([20, 0], 2);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "© OpenStreetMap contributors",
    maxZoom: 19,
  }).addTo(map);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  // Enable scroll zoom only after the user clicks the map (avoids scroll hijacking)
  map.on("click", () => map.scrollWheelZoom.enable());
}

function initNav() {
  const toggle = document.getElementById("navToggle");
  const nav = document.getElementById("mainNav");
  toggle.addEventListener("click", () => {
    const open = nav.classList.toggle("open");
    toggle.setAttribute("aria-expanded", open);
  });
  nav.querySelectorAll("a").forEach((a) =>
    a.addEventListener("click", () => {
      nav.classList.remove("open");
      toggle.setAttribute("aria-expanded", "false");
    }),
  );
}

function initForms() {
  document.getElementById("heroTrackForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const value = document.getElementById("trackInput").value;
    document.getElementById("trackingNumberInput").value = value;
    trackPackageLocation();
    document.getElementById("tracking").scrollIntoView({ behavior: "smooth" });
  });

  document.getElementById("mapTrackForm").addEventListener("submit", (e) => {
    e.preventDefault();
    trackPackageLocation();
  });

  document.getElementById("quoteForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const msg = document.getElementById("quoteMsg");
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const el = form.elements;
    const submit = form.querySelector('[type="submit"]');
    const hasEstimate = document.getElementById("estimate").classList.contains("ready");
    submit.disabled = true;
    msg.className = "form-msg";
    msg.textContent = "Sending your request…";
    try {
      await saveQuoteRequest({
        name: el.name.value.trim(),
        email: el.email.value.trim(),
        from: el.from.value.trim(),
        to: el.to.value.trim(),
        service: el.service.value,
        weightKg: Number(el.weight.value),
        details: el.details.value.trim(),
        estimate: hasEstimate ? document.getElementById("estimateValue").textContent : "",
        website: el.website ? el.website.value : "",
      });
    } catch (err) {
      msg.className = "form-msg error";
      msg.textContent = `${err.message} You can also call +1 (800) 123-4567 or email support@logisticore.com and we'll quote you directly.`;
      return;
    } finally {
      submit.disabled = false;
    }
    const name = el.name.value.trim().split(" ")[0];
    const email = el.email.value.trim();
    msg.className = "form-msg success";
    msg.textContent = `Quote requested. Thanks, ${name}. We'll email your confirmed price to ${email} within one business day.`;
    form.reset();
    updateEstimate();
  });

  // Sample tracking-number chips
  document.querySelectorAll("[data-sample]").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.getElementById("trackingNumberInput").value = btn.dataset.sample;
      trackPackageLocation();
    }),
  );
}

// Parcel details staff added in the dashboard (photo, fee, contents...)
function parcelDetailsHtml(s, safeId) {
  const isPhoto = isPhotoUrl(s.photoUrl);
  const fee = formatFee(s);
  const rows = [
    ["Receiver", s.receiver],
    ["Contents", s.description],
    ["Weight", s.weightKg ? `${s.weightKg} kg` : ""],
    ["Pieces", s.pieces],
  ].filter(([, v]) => v !== "" && v !== null && v !== undefined);

  if (!isPhoto && !fee && !rows.length) return "";

  const paid = s.paymentStatus === "Paid";
  return `
    <div class="parcel">
      ${isPhoto ? `<img class="parcel-photo" src="${escapeHtml(s.photoUrl)}" alt="Photo of parcel ${safeId}" />` : ""}
      ${
        fee
          ? `<div class="parcel-fee">
              <span>Shipping fee</span>
              <strong>${escapeHtml(fee)}</strong>
              <span class="pay-badge ${paid ? "is-paid" : "is-due"}">${paid ? "Paid" : "Payment due"}</span>
            </div>`
          : ""
      }
      ${
        rows.length
          ? `<dl class="parcel-list">${rows
              .map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`)
              .join("")}</dl>`
          : ""
      }
    </div>`;
}

let trackRequest = 0;

async function trackPackageLocation() {
  const input = document.getElementById("trackingNumberInput").value;
  const tracking = normalizeTracking(input);

  if (!tracking) {
    showResult('<p class="result-error">Please enter a tracking number.</p>');
    return;
  }

  clearRouteLayer();
  const req = ++trackRequest;
  showResult('<p class="result-loading">Looking up your shipment…</p>');

  let shipment;
  try {
    shipment = await getShipmentLocation(tracking);
  } catch (err) {
    if (req === trackRequest) showResult(`<p class="result-error">${escapeHtml(err.message)}</p>`);
    return;
  }
  if (req !== trackRequest) return; // a newer search started meanwhile
  if (!shipment) {
    showResult(
      `<p class="result-error">No shipment found for <strong>${escapeHtml(tracking)}</strong>. Check the number and try again.</p>`,
    );
    return;
  }

  const safeId = escapeHtml(tracking);
  const stops = routeStops(shipment);
  const origin = stops[0];
  if (map) drawRoute(stops, shipment, safeId);

  const history = (shipment.history || []).slice().reverse();
  const steps = STATUSES.indexOf(shipment.status);
  showResult(`
    <div class="result-head">
      <div>
        <span class="result-label">Tracking number</span>
        <strong class="result-id">${safeId}</strong>
      </div>
      <span class="status-badge ${statusClass(shipment.status)}">${escapeHtml(shipment.status)}</span>
    </div>
    <ol class="progress">
      ${STATUSES.map((s, i) => `<li class="${i <= steps ? "done" : ""}">${s}</li>`).join("")}
    </ol>
    <p class="result-meta">${
      stops.length > 1 ? `Shipped from <strong>${escapeHtml(origin.name)}</strong> · ` : ""
    }Current location: <strong>${escapeHtml(shipment.country)}</strong> · Updated ${escapeHtml(formatDate(shipment.lastUpdated))}</p>
    ${parcelDetailsHtml(shipment, safeId)}
    ${
      history.length
        ? `<ul class="timeline">${history
            .map(
              (h) =>
                `<li><span>${escapeHtml(formatDate(h.time))}</span>${escapeHtml(h.status)} — ${escapeHtml(h.country)}</li>`,
            )
            .join("")}</ul>`
        : ""
    }
  `);
}

/* ---------- Route trail: shipping point → current point ---------- */
let routeLayer;

function clearRouteLayer() {
  if (map && routeLayer) map.removeLayer(routeLayer);
  routeLayer = null;
}

// Ordered list of places the parcel has been, oldest first, without repeats in a row.
function routeStops(shipment) {
  const stops = [];
  for (const h of shipment.history || []) {
    const c = findCountry(h.country);
    if (!c) continue;
    const last = stops[stops.length - 1];
    if (last && last.name === c.name) continue;
    stops.push({ name: c.name, lat: c.lat, lng: c.lng });
  }
  const last = stops[stops.length - 1];
  if (!last || last.name !== shipment.country) {
    stops.push({ name: shipment.country, lat: shipment.lat, lng: shipment.lng });
  }
  return stops;
}

// Gently curved leg between two points, taking the short way round the globe.
function arcPoints(a, b, segments = 48) {
  let bLng = b.lng;
  if (bLng - a.lng > 180) bLng -= 360;
  if (a.lng - bLng > 180) bLng += 360;
  const dx = bLng - a.lng;
  const dy = b.lat - a.lat;
  const bend = 0.18;
  const cx = (a.lng + bLng) / 2 - dy * bend;
  const cy = (a.lat + b.lat) / 2 + dx * bend;
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const u = 1 - t;
    pts.push([u * u * a.lat + 2 * u * t * cy + t * t * b.lat, u * u * a.lng + 2 * u * t * cx + t * t * bLng]);
  }
  return pts;
}

function drawRoute(rawStops, shipment, safeId) {
  routeLayer = L.featureGroup().addTo(map);
  // Keep longitudes continuous so legs never jump across the map edge
  const stops = rawStops.map((s) => ({ ...s }));
  for (let i = 1; i < stops.length; i++) {
    while (stops[i].lng - stops[i - 1].lng > 180) stops[i].lng -= 360;
    while (stops[i - 1].lng - stops[i].lng > 180) stops[i].lng += 360;
  }
  const current = stops[stops.length - 1];

  if (stops.length > 1) {
    const path = [];
    for (let i = 0; i < stops.length - 1; i++) {
      const leg = arcPoints(stops[i], stops[i + 1]);
      path.push(...(i === 0 ? leg : leg.slice(1)));
    }
    L.polyline(path, { color: "#0e2235", weight: 7, opacity: 0.12, interactive: false }).addTo(routeLayer);
    L.polyline(path, {
      color: "#ad3606", weight: 3, dashArray: "8 8", className: "route-trail", interactive: false,
    }).addTo(routeLayer);

    stops.slice(0, -1).forEach((s, i) => {
      L.circleMarker([s.lat, s.lng], {
        radius: i === 0 ? 7 : 5,
        color: "#fff", weight: 2, fillColor: i === 0 ? "#0e2235" : "#ad3606", fillOpacity: 1,
      })
        .bindTooltip(i === 0 ? `Shipped from ${escapeHtml(s.name)}` : escapeHtml(s.name), {
          direction: "top", offset: [0, -6], permanent: i === 0, className: "route-label",
        })
        .addTo(routeLayer);
    });
  }

  currentMarker = L.marker([current.lat, current.lng], {
    icon: L.divIcon({ className: "pin", html: "<span></span>", iconSize: [26, 26], iconAnchor: [13, 26] }),
  })
    .addTo(routeLayer)
    .bindPopup(`<strong>📦 ${safeId}</strong><br>${escapeHtml(shipment.country)}<br>${escapeHtml(shipment.status)}`);

  if (stops.length > 1) {
    map.flyToBounds(routeLayer.getBounds(), { padding: [60, 60], maxZoom: 6, duration: 1.2 });
  } else {
    map.flyTo([current.lat, current.lng], 5, { duration: 1.2 });
  }
  map.once("moveend", () => currentMarker && currentMarker.openPopup());
}

function showResult(html) {
  const result = document.getElementById("trackResult");
  result.innerHTML = html;
  result.hidden = false;
}
