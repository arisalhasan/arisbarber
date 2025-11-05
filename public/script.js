// ====== DOM Shortcuts ======


// === Opaque bookingIndex id helpers ===
const INDEX_SALT = 'change-this-to-a-random-string';

function addDays(date, days){
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

async function bookingIndexId(date, phoneDigits){
  const txt = `${date}#${phoneDigits}:${INDEX_SALT}`;
  const enc = new TextEncoder().encode(txt);
  const buf = await crypto.subtle.digest('SHA-256', enc);
  const hex = Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('');
  return `${date}_${hex.slice(0,24)}`; // opaque id (no phone in it)
}



const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const dateInput = $("#date");
const timeSelect = $("#time");
const barberSelect = $("#barber");
const form = $("#form");
const messageEl = $("#message");

// ====== Settings ======
const CLOSED_DAYS = [0, 4]; // Sunday(0), Thursday(4)
const OPEN_HOUR = 9;        // Shop opens 09:00
const CLOSE_HOUR = 19;      // Last appointment ends 19:00
const SLOT_MINUTES = 30;
const BOOKING_BUFFER_MINUTES = 10; // buffer between now and earliest bookable slot

// ====== Helpers ======
function normalizePhone(p) {
  return (p || "").replace(/\D/g, ""); // keep digits only
}
window.addEventListener('load', () => {
  document.body.classList.add('loaded');
});

function formatDateLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function isClosed(dateStr) {
  const d = new Date(dateStr + "T00:00");
  return CLOSED_DAYS.includes(d.getDay());
}

function setDateBounds() {
  const today = new Date();
  const maxDate = new Date(today);
  maxDate.setMonth(maxDate.getMonth() + 1); // 1 month ahead
  dateInput.min = formatDateLocal(today);
  dateInput.max = formatDateLocal(maxDate);
}

// Generate slots like 09:00, 09:30, ... 18:30
function generateAllSlots() {
  const slots = [];
  for (let h = OPEN_HOUR; h < CLOSE_HOUR; h++) {
    slots.push(`${String(h).padStart(2, "0")}:00`);
    slots.push(`${String(h).padStart(2, "0")}:30`);
  }
  return slots;
}
const ALL_SLOTS = generateAllSlots();

function showMessage(text, type = "info") {
  messageEl.textContent = text;
  messageEl.style.color =
    type === "error" ? "rgb(255,120,120)" :
    type === "success" ? "rgb(50,220,150)" :
    "#ccc";
}

function clearMessage() {
  messageEl.textContent = "";
}

// ====== Confetti + Toast for successful booking ======
function confettiBurst() {
  const c = document.createElement("canvas");
  c.style.position = "fixed";
  c.style.inset = "0";
  c.style.pointerEvents = "none";
  c.width = window.innerWidth;
  c.height = window.innerHeight;
  document.body.appendChild(c);
  const ctx = c.getContext("2d");

  const pieces = 120;
  const arr = [];
  for (let i = 0; i < pieces; i++) {
    arr.push({
      x: Math.random() * c.width,
      y: -10 - Math.random() * 60,
      r: 2 + Math.random() * 3,
      vx: -1 + Math.random() * 2,
      vy: 2 + Math.random() * 3,
      a: 0.7 + Math.random() * 0.3,
    });
  }
  let t = 0;
  function tick() {
    ctx.clearRect(0, 0, c.width, c.height);
    arr.forEach(p => {
      p.x += p.vx;
      p.y += p.vy;
      ctx.globalAlpha = p.a;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = ["#e2552f","#b33e22","#f2ece6","#20c997"][Math.floor(Math.random()*4)];
      ctx.fill();
    });
    t++;
    if (t < 120) requestAnimationFrame(tick);
    else c.remove();
  }
  tick();
}

function toast(msg) {
  const el = document.createElement("div");
  el.textContent = msg;
  el.style.position = "fixed";
  el.style.right = "20px";
  el.style.bottom = "20px";
  el.style.background = "#111114";
  el.style.border = "1px solid rgba(255,255,255,.15)";
  el.style.color = "#f2ece6";
  el.style.padding = "12px 14px";
  el.style.borderRadius = "12px";
  el.style.boxShadow = "0 10px 30px rgba(0,0,0,.4)";
  el.style.opacity = "0";
  el.style.transform = "translateY(6px)";
  el.style.transition = ".25s ease";
  document.body.appendChild(el);
  requestAnimationFrame(() => {
    el.style.opacity = "1";
    el.style.transform = "translateY(0)";
  });
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(6px)";
    setTimeout(() => el.remove(), 250);
  }, 2400);
}

// ====== Time Filtering ======
function filterPastTimes(dateStr, slots) {
  const todayStr = formatDateLocal(new Date());
  if (dateStr !== todayStr) return slots; // Only filter for today

  const now = new Date();
  const bufferMs = BOOKING_BUFFER_MINUTES * 60 * 1000;
  const cutoff = new Date(now.getTime() + bufferMs);

  return slots.filter(slot => {
    const [h, m] = slot.split(":").map(Number);
    const slotTime = new Date();
    slotTime.setHours(h, m, 0, 0);
    return slotTime >= cutoff;
  });
}

// ====== Load Available Slots (from takenSlots) ======
async function loadAvailableTimeSlots() {
  const date = dateInput.value;
  const barber = barberSelect.value;

  timeSelect.innerHTML = '<option value="">Select Time</option>';
  timeSelect.disabled = true;

  if (!date || !barber) return;

  if (isClosed(date)) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Closed — choose another day";
    timeSelect.appendChild(opt);
    return;
  }

  try {
    // PUBLIC availability: read from takenSlots, not bookings
    // NOTE: Firestore may prompt for a composite index on (date Asc, barber Asc).
    const snapshot = await db
      .collection("takenSlots")
      .where("date", "==", date)
      .where("barber", "==", barber)
      .get();

    const taken = snapshot.docs.map(doc => (doc.data().time || "").trim());

    // Remove taken + past slots
    const filteredSlots = filterPastTimes(date, ALL_SLOTS);
    const available = filteredSlots.filter(slot => !taken.includes(slot));

    if (available.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No available times";
      timeSelect.appendChild(opt);
      return;
    }

    available.forEach(time => {
      const option = document.createElement("option");
      option.value = time;
      option.textContent = time;
      timeSelect.appendChild(option);
    });
    timeSelect.disabled = false;
  } catch (err) {
    console.error("Error loading available slots:", err);
    showMessage("Could not load times — check connection.", "error");
  }
}

// ====== Date Initialization ======
function setDefaultDateToNextOpenDay() {
  const today = new Date();
  for (let i = 0; i < 14; i++) {
    const tryDate = new Date(today);
    tryDate.setDate(today.getDate() + i);
    const v = formatDateLocal(tryDate);
    if (!isClosed(v)) {
      dateInput.value = v;
      break;
    }
  }
}

// ====== Events ======
function wireEvents() {
  dateInput.addEventListener("input", () => {
    clearMessage();
    if (!dateInput.value) return;

    const selected = new Date(dateInput.value + "T00:00");
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (selected < today) {
      showMessage("You cannot book for a past date.", "error");
      dateInput.value = "";
      timeSelect.innerHTML = '<option value="">Select Time</option>';
      timeSelect.disabled = true;
      return;
    }

    if (isClosed(dateInput.value)) {
      showMessage("We are closed on Thursdays and Sundays. Please choose another date.", "error");
      dateInput.value = "";
      timeSelect.innerHTML = '<option value="">Select Time</option>';
      timeSelect.disabled = true;
      return;
    }

    loadAvailableTimeSlots();
  });

  barberSelect.addEventListener("change", () => {
    clearMessage();
    if (dateInput.value) loadAvailableTimeSlots();
  });

  // Barber cards "Choose" button
  $$(".choose").forEach(btn => {
    btn.addEventListener("click", () => {
      const chosen = btn.getAttribute("data-barber");
      if (chosen) {
        barberSelect.value = chosen;
        if (dateInput.value) loadAvailableTimeSlots();
      }
    });
  });

  function playScissorFX(originEl){
    if (!originEl) return;
    const r = originEl.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;

    const fx = document.createElement("div");
    fx.className = "scissor-fx";
    fx.style.left = x + "px";
    fx.style.top  = y + "px";
    fx.innerHTML = `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="6" cy="6" r="3"></circle>
        <circle cx="6" cy="18" r="3"></circle>
        <path d="M20 4L8.12 15.88"></path>
        <path d="M14.47 14.48L20 20"></path>
      </svg>`;
    document.body.appendChild(fx);
    fx.addEventListener("animationend", () => fx.remove());
  }

  // Form submit with duplicate-day & slot lock via CREATE ops (no reads from protected collections)
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearMessage();

    // Robust booking flow with slot pre-check and clear error handling
    try {
      const phoneDigits = (document.getElementById('phone').value || '').replace(/\D/g,'');
      const date   = document.getElementById('date').value;  // YYYY-MM-DD
      const time   = document.getElementById('time').value;  // HH:mm
      const barber = document.getElementById('barber').value;

      // Pre-check: is slot already taken? (allowed by rules: read on takenSlots)
      const slotId = `${date}_${barber}_${time}`;
      const slotRef = db.collection('takenSlots').doc(slotId);
      const slotSnap = await slotRef.get();
      if (slotSnap.exists) {
        showMessage('That time was just taken. Please choose another.', 'error');
        await loadAvailableTimeSlots();
        return;
      }

      const idxId = await bookingIndexId(date, phoneDigits);

      await db.runTransaction(async (tx) => {
        const bookingRef = db.collection('bookings').doc();

        tx.set(bookingRef, {
          name:  document.getElementById('name').value.trim(),
          phone: phoneDigits,
          service: document.getElementById('service').value,
          barber, date, time,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          ttlAt: firebase.firestore.Timestamp.fromDate(addDays(new Date(), 180))
        });

        tx.set(slotRef, {
          date, barber, time,
          createdAt: firebase.firestore.FieldValue.serverTimestamp()
        });

        tx.set(db.collection('bookingIndex').doc(idxId), {
          date,
          key: idxId,
          createdAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      });

      confettiBurst();
      toast('Booked! See you soon.');
      form.reset();
      await loadAvailableTimeSlots();
      return; // prevent legacy code below from running
    } catch (err) {
      if (err && err.code === 'permission-denied') {
        showMessage('That slot is no longer available or you already have a booking that day.', 'error');
        await loadAvailableTimeSlots();
      } else {
        console.error('Booking failed:', err);
        showMessage('Could not send request. Please try again or email us.', 'error');
      }
      return; // prevent legacy code below from running
    }

    const phoneDigits = (document.getElementById('phone').value || '').replace(/\D/g,'');
const date   = document.getElementById('date').value;  // YYYY-MM-DD
const time   = document.getElementById('time').value;  // HH:mm
const barber = document.getElementById('barber').value;

const idxId = await bookingIndexId(date, phoneDigits);

await db.runTransaction(async (tx) => {
  const bookingRef = db.collection('bookings').doc();

  tx.set(bookingRef, {
    name:  document.getElementById('name').value.trim(),
    phone: phoneDigits,
    service: document.getElementById('service').value,
    barber, date, time,
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    // optional: auto-delete after ~6 months if you enable TTL on `ttlAt`
    ttlAt: firebase.firestore.Timestamp.fromDate(addDays(new Date(), 180))
  });

  tx.set(db.collection('takenSlots').doc(`${date}_${barber}_${time}`), {
    date, barber, time,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });

  // NEW: opaque index (no phone in id or fields)
  tx.set(db.collection('bookingIndex').doc(idxId), {
    date,
    key: idxId,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
});


  });
}

// ====== Init ======
(function init() {
  setDateBounds();
  setDefaultDateToNextOpenDay();
  wireEvents();
  if (barberSelect.value && dateInput.value) loadAvailableTimeSlots();
})();
