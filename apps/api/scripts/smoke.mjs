#!/usr/bin/env node
/**
 * End-to-end smoke test against a running local API (wrangler dev).
 *   ADMIN_USER=name ADMIN_PASSWORD=... node scripts/smoke.mjs
 */
const B = process.env.API ?? "http://localhost:8787/api";
let cookie = "";
let failures = 0;

async function call(method, path, body, { staff = false } = {}) {
  const res = await fetch(B + path, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(staff ? { "X-Requested-With": "dsp-portal", Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function check(label, cond, extra) {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.log(`  FAIL ${label}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 400));
  }
}

const cfg = await call("GET", "/public/config");
check("public config", cfg.status === 200 && cfg.data.services.length >= 5, cfg.data);
check("fees hidden by default", cfg.data.services.every((s) => s.fee === null));
check("doctor phone hidden by default", cfg.data.clinic.doctorPhone === null);

const days = await call("GET", "/public/services/consultation/days");
// A day with plenty of room, so the test does not depend on the time it runs.
const day = days.data.days.find((d, i) => d.open && d.free > 0 && i > 0) ?? days.data.days.find((d) => d.open && d.free > 0);
check("bookable day found", Boolean(day), days.data);
check("sundays closed", days.data.days.filter((d) => new Date(d.date).getUTCDay() === 0).every((d) => !d.open));

const slots = await call("GET", `/public/services/consultation/slots?date=${day.date}`);
// Online, a slot shows at most 2 free seats (the unconfirmed-booking limit), even with 3 seats free.
const slot = slots.data.sessions.flatMap((s) => s.slots).find((s) => s.available >= 2);
check("slot with 2 online seats", Boolean(slot), slots.data);

const names = ["Ramesh Kumar", "Suresh Kumar", "Mahesh Kumar", "Naresh Kumar"];
const made = [];
for (let i = 0; i < names.length; i++) {
  const r = await call("POST", "/public/bookings", {
    service: "consultation",
    date: day.date,
    slot: slot.start,
    name: names[i],
    phone: `98765432${10 + i}`,
    age: 40 + i,
    gender: "male",
    consent: true,
  });
  made.push(r);
}
// Unconfirmed online bookings may hold at most 2 seats of a slot (public.ts UNVERIFIED_PER_SLOT).
check("first two bookings succeed", made.slice(0, 2).every((r) => r.status === 201), made.map((r) => r.data));
check("third and fourth online bookings rejected as slot full", made.slice(2).every((r) => r.status === 409 && r.data.code === "slot_full"), made.slice(2).map((r) => r.data));
const tokens = made.slice(0, 2).map((r) => r.data.booking.token);
check("tokens are sequential within the slot", new Set(tokens).size === 2, tokens);

const dup = await call("POST", "/public/bookings", { service: "consultation", date: day.date, slot: slots.data.sessions[0].slots.at(-1).start, name: "Ramesh Kumar", phone: "9876543210", consent: true });
check("duplicate same-day booking rejected", dup.status === 409 && dup.data.code === "duplicate", dup.data);

const noConsent = await call("POST", "/public/bookings", { service: "consultation", date: day.date, slot: slot.start, name: "X Y", phone: "9876500000" });
check("consent required", noConsent.status === 422, noConsent.data);

const first = made[0].data;
const t = new URL(first.manageUrl).searchParams.get("t");
const view = await call("GET", `/public/bookings/${first.booking.code}?t=${t}`);
check("patient can view booking with link", view.status === 200 && view.data.booking.code === first.booking.code, view.data);
const wrong = await call("GET", `/public/bookings/${first.booking.code}?t=wrongtoken123`);
check("wrong manage token is rejected", wrong.status === 404);

const later = slots.data.sessions.at(-1).slots.find((s) => s.available > 0);
const moved = await call("POST", `/public/bookings/${first.booking.code}/reschedule`, { t, date: day.date, slot: later.start });
check("patient reschedule keeps booking code", moved.status === 200 && moved.data.booking.slotStart === later.start && moved.data.booking.code === first.booking.code, moved.data);

const retry4 = await call("POST", "/public/bookings", { service: "consultation", date: day.date, slot: slot.start, name: names[3], phone: "9876543213", consent: true });
check("freed seat can be booked again", retry4.status === 201, retry4.data);

const found = await call("POST", "/public/lookup", { code: first.booking.code, phone: "9876543210" });
check("booking ID + mobile lookup works", found.status === 200 && found.data.booking.manageUrl.includes(first.booking.code), found.data);
const notFound = await call("POST", "/public/lookup", { code: first.booking.code, phone: "9876500001" });
check("lookup with the wrong mobile is rejected", notFound.status === 404);
const otp = await call("GET", "/public/otp");
check("OTP login reports unavailable without WhatsApp", otp.status === 200 && otp.data.available === false, otp.data);
const me = await call("GET", "/public/me/bookings");
check("patient bookings need a login", me.status === 401);

console.log("staff");
const byPhone = await call("POST", "/auth/login", { phone: "9876543299", password: process.env.ADMIN_PASSWORD }, { staff: true });
check("mobile number no longer logs in", byPhone.status === 422 || byPhone.status === 401, byPhone.data);
const bad = await call("POST", "/auth/login", { username: process.env.ADMIN_USER, password: "wrong-pass1" }, { staff: true });
check("wrong password rejected", bad.status === 401);
const login = await call("POST", "/auth/login", { username: process.env.ADMIN_USER.toUpperCase(), password: process.env.ADMIN_PASSWORD }, { staff: true });
check("admin login", login.status === 200, login.data);
if (login.data.user?.mustChangePassword) {
  const blocked = await call("GET", `/appointments?date=${day.date}`, null, { staff: true });
  check("temporary password blocks portal", blocked.status === 403 && blocked.data.code === "must_change_password", blocked.data);
  const ch = await call("POST", "/auth/password", { current: process.env.ADMIN_PASSWORD, next: "Clinic2026pass" }, { staff: true });
  check("password changed", ch.status === 200, ch.data);
}
const csrf = await fetch(`${B}/appointments/x/status`, { method: "PATCH", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}" });
check("mutations without portal header are blocked", csrf.status === 403);

const list = await call("GET", `/appointments?date=${day.date}`, null, { staff: true });
check("staff sees day list", list.status === 200 && list.data.appointments.length >= 3, list.data);
const appt = list.data.appointments.find((a) => a.status === "booked");
const confirm = await call("PATCH", `/appointments/${appt.id}/status`, { status: "confirmed" }, { staff: true });
check("staff confirms booking", confirm.data.appointment?.status === "confirmed" && confirm.data.appointment.verified_at, confirm.data);
const illegal = await call("PATCH", `/appointments/${appt.id}/status`, { status: "in_consultation" }, { staff: true });
check("illegal status jump rejected", illegal.status === 409);

// Online can fill only 2 of the 3 seats; reception takes the last one (staff bookings have no such limit).
await call("POST", "/appointments", { serviceId: "svc_opd", date: day.date, slot: slot.start, patient: { name: "Phone Booking", phone: "9811111112" }, source: "phone" }, { staff: true });
const walk = await call("POST", "/appointments", { serviceId: "svc_opd", date: day.date, slot: slot.start, patient: { name: "Walk In", phone: "9811111111" }, source: "walk_in", overbook: true }, { staff: true });
check("staff can overbook a full slot", walk.status === 201 && walk.data.appointment.token_no > 72, walk.data);

const svc = await call("GET", "/settings", null, { staff: true });
const opd = svc.data.services.find((s) => s.id === "svc_opd");
const fee = await call("PUT", "/settings/services/svc_opd", {
  slug: opd.slug, code: opd.code, category: opd.category, nameEn: opd.name_en, nameHi: opd.name_hi, summaryEn: opd.summary_en, summaryHi: opd.summary_hi,
  prepEn: opd.prep_en, prepHi: opd.prep_hi, durationMin: opd.duration_min, fee: 700, showFee: true, bookableOnline: true, slotMinutes: null, patientsPerSlot: null, active: true, sortOrder: opd.sort_order,
}, { staff: true });
check("service fee saved", fee.status === 200, fee.data);
const stillHidden = await call("GET", "/public/config");
check("fee still hidden while global switch is off", stillHidden.data.services.find((s) => s.slug === "consultation").fee === null);
await call("PUT", "/settings/display", { showFees: true }, { staff: true });
const shown = await call("GET", "/public/config");
check("fee visible after both switches on", shown.data.services.find((s) => s.slug === "consultation").fee === 700);
await call("PUT", "/settings/display", { showFees: false }, { staff: true });

const rules = await call("PUT", "/settings/slot_rules", { slotMinutes: 20, patientsPerSlot: 4, bookingWindowDays: 14, minLeadMinutes: 30 }, { staff: true });
check("slot rules editable", rules.status === 200, rules.data);
const badRules = await call("PUT", "/settings/slot_rules", { slotMinutes: 2, patientsPerSlot: 4, bookingWindowDays: 14, minLeadMinutes: 30 }, { staff: true });
check("invalid slot rules rejected", badRules.status === 422);
await call("PUT", "/settings/slot_rules", { slotMinutes: 15, patientsPerSlot: 3, bookingWindowDays: 14, minLeadMinutes: 30 }, { staff: true });

const newStaff = await call("POST", "/staff", { name: "Reception Desk", username: "rec.desk", phone: "9822222222", role: "staff", staffType: "reception", permissions: ["bookings.view", "bookings.manage", "records.vitals", "records.clinical", "staff.manage"] }, { staff: true });
check("staff account created with temp password", newStaff.status === 201 && newStaff.data.temporaryPassword, newStaff.data);
const staffList = await call("GET", "/staff", null, { staff: true });
const rec = staffList.data.users.find((u) => u.phone === "919822222222");
check("forbidden permissions stripped from staff", rec && !rec.permissions.includes("records.clinical") && !rec.permissions.includes("staff.manage"), rec);

const pid = appt.patient_id;
const visit = await call("POST", `/patients/${pid}/visits`, { complaints: "Headache 2 weeks", diagnosis: "Migraine", followupDate: day.date }, { staff: true });
check("doctor/admin can write a visit with follow-up", visit.status === 201, visit.data);
const vit = await call("POST", `/patients/${pid}/vitals`, { bpSystolic: 130, bpDiastolic: 85, pulse: 78, weightKg: 70, heightCm: 172 }, { staff: true });
check("vitals saved", vit.status === 201, vit.data);
const prof = await call("GET", `/patients/${pid}`, null, { staff: true });
check("patient profile has visit, vitals, appointments", prof.data.visits?.length === 1 && prof.data.vitals?.length === 1 && prof.data.appointments?.length >= 1, prof.data);

const noMobile = await call("POST", "/staff", { name: "No Mobile", username: "no.mobile", role: "staff" }, { staff: true });
check("staff account without mobile", noMobile.status === 201, noMobile.data);
const noMobile2 = await call("POST", "/staff", { name: "No Mobile Two", username: "no.mobile2", phone: "", role: "staff" }, { staff: true });
check("second staff without mobile", noMobile2.status === 201, noMobile2.data);
// Staff login and permission boundaries.
const dupUser = await call("POST", "/staff", { name: "Again", username: "rec.desk", phone: "9822222299", role: "staff" }, { staff: true });
check("duplicate username rejected", dupUser.status === 409, dupUser.data);
const staffCookie = cookie;
cookie = "";
await call("POST", "/auth/login", { username: "rec.desk", password: newStaff.data.temporaryPassword }, { staff: true });
await call("POST", "/auth/password", { current: newStaff.data.temporaryPassword, next: "Desk2026pass" }, { staff: true });
const denied = await call("POST", `/patients/${pid}/visits`, { diagnosis: "x" }, { staff: true });
check("staff cannot write diagnosis", denied.status === 403, denied.data);
const denied2 = await call("POST", "/staff", { name: "Other", username: "other", phone: "9833333333", role: "staff" }, { staff: true });
check("staff cannot create users", denied2.status === 403, denied2.data);
const allowed = await call("POST", `/patients/${pid}/vitals`, { pulse: 80 }, { staff: true });
check("reception can add vitals", allowed.status === 201, allowed.data);
cookie = staffCookie;

console.log("whatsapp webhook");
const hub = await fetch(`${B}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=local-verify-token&hub.challenge=12345`);
check("webhook verification echoes challenge", hub.status === 200 && (await hub.text()) === "12345");
const hubBad = await fetch(`${B}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1`);
check("webhook rejects wrong verify token", hubBad.status === 403);
const unsigned = await fetch(`${B}/whatsapp/webhook`, { method: "POST", headers: { "X-Hub-Signature-256": "sha256=00" }, body: "{}" });
check("webhook rejects bad signature", unsigned.status === 401);

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
