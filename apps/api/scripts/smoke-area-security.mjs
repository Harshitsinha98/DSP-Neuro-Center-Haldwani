#!/usr/bin/env node
/**
 * Security fixes from the audit (area D): restricted doctors everywhere,
 * atomic OTP and rate limits, password resets, read audit, online booking
 * abuse limits and consent, public reschedule rules, patient link expiry,
 * sliding sessions, daily clean-up and login lockout, upload checks, settings.
 * Not testable locally: Turnstile (skipped without TURNSTILE_SECRET), the
 * WhatsApp bot (needs Meta's signature), RAZORPAY_MOCK on https.
 */
import { createHash, randomBytes } from "node:crypto";
import { B, check, done, sql } from "./smoke-lib.mjs";

const ROOT = B.replace(/\/api$/, "");
const sha = (s) => createHash("sha256").update(s).digest("hex");
let ipN = 1;
/** A fake client address per caller, so these checks don't use up the shared "local" login/booking limits. */
const nextIp = () => `10.61.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;

/** Like smoke-lib session(), with its own client IP and access to response headers. */
function client(ip = nextIp()) {
  let cookie = "";
  const call = async (method, path, body, opts = {}) => {
    if (opts === true) opts = { form: true }; // smoke-lib style: call(method, path, formData, true)
    const res = await fetch(B + path, {
      method,
      headers: { "X-Requested-With": "dsp-portal", "CF-Connecting-IP": opts.ip ?? ip, Cookie: opts.cookie ?? cookie, ...(body && !opts.form ? { "Content-Type": "application/json" } : {}) },
      body: body ? (opts.form ? body : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set && !opts.cookie) cookie = set.split(";")[0];
    return { status: res.status, data: await res.json().catch(() => ({})), setCookie: set };
  };
  return {
    call,
    ip,
    cookie: () => cookie,
    async login(username, password, next = "Clinic2026pass") {
      const r = await call("POST", "/auth/login", { username, password });
      if (r.data.user?.mustChangePassword) await call("POST", "/auth/password", { current: password, next });
      return r;
    },
  };
}
// Not adminSession(): every smoke login from "local" counts towards one per-IP login limit (30 per 15 min).
const admin = client();
await admin.login(process.env.ADMIN_USER ?? "smokeadmin", "Clinic2026pass");
async function makeUser(body) {
  const r = await admin.call("POST", "/staff", body);
  if (r.status !== 201) throw new Error(`create ${body.username}: ${r.status} ${JSON.stringify(r.data)}`);
  const s = client();
  await s.login(body.username, r.data.temporaryPassword);
  return Object.assign(s, { id: r.data.id, temp: r.data.temporaryPassword });
}
const pub = async (path, body, ip = nextIp(), extra = {}) => {
  const res = await fetch(B + path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip, ...extra }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const cron = () => fetch(`${ROOT}/cdn-cgi/handler/scheduled`).then((r) => r.status);
let r;

const presets = (await admin.call("GET", "/staff")).data.doctorPresets;
const desk = await makeUser({ name: "Sec Desk", username: "sec.desk", role: "staff", staffType: "reception" });
const fullDoc = await makeUser({ name: "Dr Sec Full", username: "sec.fulldoc", role: "doctor", permissions: presets.consultant });
// Limited to assigned patients, contact and billing hidden; has desk rights, to check the board never pools.
const limDoc = await makeUser({
  name: "Dr Sec Limited", username: "sec.limdoc", role: "doctor",
  permissions: ["bookings.view", "bookings.manage", "frontdesk.manage", "patients.view", "records.clinical", "records.vitals", "reports.view"],
  doctor: { specialityEn: "Ortho", recordAccess: { scope: "assigned", hide: ["contact", "billing"] } },
});

const svc = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
const openDay = (await (await fetch(`${B}/public/services/consultation/days`)).json()).days.find((d) => d.open).date;
const plan = (await desk.call("GET", `/appointments/plan?date=${openDay}&service=${svc.id}`)).data;
const day = plan.plan.date;
const lastSlot = plan.plan.sessions.flatMap((s) => s.slots).at(-1)?.start ?? "17:45";
let phoneN = 100;
const phone = () => `96999${String(phoneN++).padStart(5, "0")}`;
const book = async (name) => (await desk.call("POST", "/appointments", { serviceId: svc.id, date: day, slot: lastSlot, patient: { name, phone: phone() }, source: "phone", overbook: true })).data.appointment;
const toDoctor = async (a) => {
  await desk.call("POST", `/visits/${a.id}/arrive`);
  await desk.call("POST", `/visits/${a.id}/priority`, { on: true });
  return desk.call("POST", `/visits/${a.id}/send-to-doctor`);
};

// ─── D1: restricted doctors ───────────────────────────────────────────────
console.log("D1 restricted doctors");
{
  const mine = await book("Sec Assigned Patient");
  const other = await book("Sec Other Patient");
  await desk.call("POST", `/visits/${mine.id}/arrive`);
  r = await desk.call("POST", `/visits/${mine.id}/route`, { doctorId: limDoc.id, instructions: "Please see" });
  check("D1 desk refers a patient to the limited doctor", r.status === 200, r.data);

  const list = (await limDoc.call("GET", `/appointments?date=${day}`)).data.appointments ?? [];
  check("D1 bookings list: limited doctor sees only their patients", list.some((a) => a.id === mine.id) && !list.some((a) => a.id === other.id), list.map((a) => a.patient_name));
  check("D1 bookings list: no phones when contact is hidden", list.length > 0 && list.every((a) => a.patient_phone === null), list.map((a) => a.patient_phone));
  const unv = (await limDoc.call("GET", "/appointments/unverified")).data.appointments ?? [];
  check("D1 unverified list filtered for the limited doctor", unv.every((a) => a.patient_phone === null) && !unv.some((a) => a.id === other.id), unv.length);
  const ch = (await limDoc.call("GET", `/appointments/changes?since=${new Date(Date.now() - 3600_000).toISOString()}`)).data.appointments ?? [];
  check("D1 changes feed filtered for the limited doctor", !ch.some((a) => a.id === other.id) && ch.every((a) => a.patient_phone === null), ch.map((a) => a.patient_name));
  const fullList = (await fullDoc.call("GET", `/appointments?date=${day}`)).data.appointments ?? [];
  check("D1 full doctor still sees every booking with phones", fullList.some((a) => a.id === other.id && a.patient_phone), fullList.length);

  const brd = (await limDoc.call("GET", `/board?date=${day}`)).data.visits ?? [];
  check("D1 board (with desk rights) only has the limited doctor's patients", brd.some((v) => v.id === mine.id) && !brd.some((v) => v.id === other.id) && brd.every((v) => v.patient_phone === null), brd.map((v) => v.patient_name));
  const stale = await limDoc.call("GET", "/board/stale");
  check("D1 stale board filtered", stale.status === 200 && (stale.data.visits ?? []).every((v) => v.patient_phone === null), stale.data);

  // Someone else's bill, Lotus invoice and prescription share (from the earlier smoke runs).
  const [bill] = await sql("SELECT id FROM bills LIMIT 1");
  const [lab] = await sql("SELECT id FROM lab_invoices LIMIT 1");
  const [rx] = await sql("SELECT appointment_id FROM prescriptions WHERE status = 'final' LIMIT 1");
  r = await limDoc.call("GET", `/bills/${bill.id}`);
  check("D1 limited doctor can't open another patient's bill", r.status === 403, r.data);
  r = await limDoc.call("GET", `/lab-invoices/${lab.id}`);
  check("D1 limited doctor can't open another patient's Lotus invoice", r.status === 403, r.data);
  r = await limDoc.call("GET", `/lab-invoices/${lab.id}/share`);
  check("D1 ... nor share it", r.status === 403, r.data);
  r = await limDoc.call("GET", `/visits/${rx.appointment_id}/prescriptions/share`);
  check("D1 limited doctor can't share another patient's prescription", r.status === 403, r.data);
  r = await fullDoc.call("GET", `/bills/${bill.id}`);
  check("D1 full doctor opens the bill", r.status === 200, r.data);
  r = await fullDoc.call("GET", `/lab-invoices/${lab.id}`);
  check("D1 full doctor opens the Lotus invoice", r.status === 200, r.data);
  r = await limDoc.call("GET", "/reports/summary");
  check("D1 reports closed to a restricted doctor", r.status === 403, r.data);
  r = await limDoc.call("GET", "/reports/collections");
  check("D1 ... including the collections report", r.status === 403, r.data);
  r = await limDoc.call("GET", `/patients/${other.patient_id}`);
  check("D1 patient file still closed", r.status === 403);

  // General-OPD patient with the doctor: the limited doctor can't take or finish them, the full doctor can.
  const opd = await book("Sec OPD Patient");
  r = await toDoctor(opd);
  check("D1 setup: OPD patient with the doctor", r.status === 200, r.data);
  r = await limDoc.call("POST", `/visits/${opd.id}/claim`);
  check("D1 limited doctor can't claim a patient not sent to them", r.status === 403, r.data);
  r = await limDoc.call("POST", `/visits/${opd.id}/finish`, { orders: [] });
  check("D1 limited doctor can't finish a patient not sent to them", r.status === 403, r.data);
  r = await limDoc.call("GET", `/visits/${opd.id}/prescriptions/status`);
  check("D1 limited doctor can't read another visit's prescription status", r.status === 403, r.data);
  r = await fullDoc.call("POST", `/visits/${opd.id}/claim`);
  check("D1 full doctor claims the patient", r.status === 200 && r.data.doctorId === fullDoc.id, r.data);
  r = await fullDoc.call("POST", `/visits/${opd.id}/finish`, { orders: [] });
  check("D1 full doctor finishes", r.status === 200, r.data);

  // Signing someone else's prescription: only its own doctor or the admin.
  const [anyRx] = await sql(`SELECT id, appointment_id FROM prescriptions WHERE doctor_id != '${fullDoc.id}' LIMIT 1`);
  r = await fullDoc.call("POST", `/visits/${anyRx.appointment_id}/prescription/sign?rx=${anyRx.id}`, { whatsapp: "off" });
  check("D1 a doctor can't sign another doctor's prescription", r.status === 403 && r.data.code === "not_your_rx", r.data);

  // Tasks on someone else's patient.
  const [task] = await sql(`SELECT id FROM tasks WHERE patient_id = '${other.patient_id}' LIMIT 1`);
  const t2 = task ?? (await sql("SELECT t.id FROM tasks t WHERE t.kind = 'test' LIMIT 1"))[0];
  r = await limDoc.call("POST", `/tasks/${t2.id}/start`);
  check("D1 limited doctor can't act on another patient's task", r.status === 403, r.data);
}

// ─── D2: OTP and rate limits are atomic ───────────────────────────────────
console.log("D2 OTP / rate limits");
{
  const p = "919699900001";
  const setCode = (code) =>
    sql(`INSERT INTO otp_codes (phone, code_hash, expires_at, attempts, created_at) VALUES ('${p}', '${sha(`${p}:${code}`)}', '${new Date(Date.now() + 600_000).toISOString()}', 0, '${new Date().toISOString()}')
         ON CONFLICT(phone) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`);
  await setCode("482913");
  const guesses = await Promise.all(Array.from({ length: 12 }, (_, i) => pub("/public/otp/verify", { phone: "9699900001", code: String(100000 + i) })));
  const wrong = guesses.filter((g) => g.status === 401).length;
  const blocked = guesses.filter((g) => g.status === 429).length;
  check("D2 12 parallel wrong OTP guesses: only 5 are checked", wrong === 5 && blocked === 7, guesses.map((g) => g.status));
  r = await pub("/public/otp/verify", { phone: "9699900001", code: "482913" });
  check("D2 right code after 5 wrong ones is refused", r.status === 429, r);
  await setCode("482913");
  const both = await Promise.all([1, 2, 3].map(() => pub("/public/otp/verify", { phone: "9699900001", code: "482913" })));
  check("D2 one code logs in once, even in parallel", both.filter((x) => x.status === 200).length === 1, both.map((x) => x.status));

  const ip = nextIp();
  const looks = await Promise.all(Array.from({ length: 26 }, () => pub("/public/lookup", { code: "ZZZZZZ", phone: "9699900002" }, ip)));
  check("D2 rate limit holds under parallel requests (20 per hour)", looks.filter((x) => x.status !== 429).length === 20, looks.map((x) => x.status));
}

// ─── D3: password resets ──────────────────────────────────────────────────
console.log("D3 password reset");
{
  const mgr = await makeUser({ name: "Dr Sec Manager", username: "sec.mgr", role: "doctor", permissions: ["bookings.view", "patients.view", "records.clinical", "staff.manage", "bookings.manage", "patients.manage", "records.vitals", "records.upload", "frontdesk.manage"] });
  const rec = await admin.call("POST", "/staff", { name: "Sec Reception Two", username: "sec.rec2", role: "staff", staffType: "reception" });
  const ph = await admin.call("POST", "/staff", { name: "Sec Pharmacist", username: "sec.pharm", role: "staff", staffType: "pharmacy" });
  const TEMP = /^Neuro-[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}$/;
  check("D3 new temporary password is long and readable (60 bits)", TEMP.test(rec.data.temporaryPassword), rec.data.temporaryPassword);
  r = await mgr.call("POST", `/staff/${rec.data.id}/reset-password`);
  check("D3 doctor with staff rights resets a receptionist (fewer rights)", r.status === 200 && TEMP.test(r.data.temporaryPassword), r.data);
  r = await mgr.call("POST", `/staff/${ph.data.id}/reset-password`);
  check("D3 ... but not a pharmacist with rights they don't have", r.status === 403, r.data);
  r = await mgr.call("POST", `/staff/${fullDoc.id}/reset-password`);
  check("D3 ... nor another doctor", r.status === 403, r.data);
  r = await admin.call("POST", `/staff/${ph.data.id}/reset-password`);
  check("D3 admin resets anyone", r.status === 200 && TEMP.test(r.data.temporaryPassword), r.data);
}

// ─── D4: read audit ───────────────────────────────────────────────────────
console.log("D4 read audit");
let auditPatient;
{
  const a = await book("Sec Audit Patient");
  auditPatient = a;
  r = await admin.call("GET", `/patients/${a.patient_id}`);
  const fd = new FormData();
  fd.append("file", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])], "r.pdf", { type: "application/pdf" }));
  fd.append("category", "lab");
  const up = await admin.call("POST", `/patients/${a.patient_id}/attachments`, fd, true);
  const dl = await desk.call("GET", `/patients/${a.patient_id}`);
  const [rx] = await sql("SELECT id FROM prescriptions WHERE status = 'final' LIMIT 1");
  await admin.call("GET", `/prescriptions/${rx.id}`);
  const [lab] = await sql("SELECT id FROM lab_invoices LIMIT 1");
  await admin.call("GET", `/lab-invoices/${lab.id}`);
  // The file itself is not JSON: fetch it with the desk's cookie.
  const file = await fetch(`${B}/patients/${a.patient_id}/attachments/${up.data.id}/file`, { headers: { Cookie: desk.cookie(), "CF-Connecting-IP": desk.ip } });
  check("D4 setup: file downloads", file.status === 200 && dl.status === 200, file.status);
  const rows = await sql(`SELECT action, entity, entity_id FROM audit_log WHERE action IN ('view','download') AND at > '${new Date(Date.now() - 600_000).toISOString()}'`);
  check("D4 opening a patient file is logged", rows.some((x) => x.action === "view" && x.entity === "patient" && x.entity_id === a.patient_id), rows);
  check("D4 downloading a file is logged", rows.some((x) => x.action === "download" && x.entity === "attachment" && x.entity_id === up.data.id), rows);
  check("D4 opening a prescription is logged", rows.some((x) => x.entity === "prescription" && x.entity_id === rx.id), rows);
  check("D4 opening a Lotus invoice is logged", rows.some((x) => x.entity === "lab_invoice" && x.entity_id === lab.id), rows);
  await desk.call("GET", "/patients?q=Sec");
  const listRows = await sql(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'view' AND entity_id IS NULL AND at > '${new Date(Date.now() - 600_000).toISOString()}'`);
  check("D4 search is not logged", listRows[0].n === 0, listRows);
  const log = (await admin.call("GET", "/reports/audit")).data.entries ?? [];
  check("D4 audit viewer shows readable names", log.some((e) => e.label === "opened patient file") && log.every((e) => typeof e.label === "string"), log.slice(0, 5));
}

// ─── D5: online booking limits and consent ────────────────────────────────
console.log("D5 online booking");
const days = (await (await fetch(`${B}/public/services/consultation/days`)).json()).days.filter((d) => d.open && d.free > 0);
const lateDay = days.at(-1).date;
const lateSlots = (await pub(`/public/services/consultation/slots?date=${lateDay}`)).data.sessions.flatMap((s) => s.slots);
const capSlot = lateSlots.find((s) => s.available >= 2);
const bookOnline = (name, ph, extra = {}) => pub("/public/bookings", { service: "consultation", date: lateDay, slot: capSlot.start, name, phone: ph, consent: true, ...extra });
let onlineA, onlineB, fourth;
{
  check("D5 setup: an empty online slot", Boolean(capSlot) && capSlot.available === 2, capSlot);
  onlineA = await bookOnline("Sec Online One", "9699900011", { whatsappOptIn: true });
  onlineB = await bookOnline("Sec Online Two", "9699900012");
  check("D5 two unconfirmed online bookings fit in a slot (no Turnstile secret locally)", onlineA.status === 201 && onlineB.status === 201, [onlineA.data, onlineB.data]);
  const third = await bookOnline("Sec Online Three", "9699900013");
  check("D5 a third unconfirmed online booking in the slot is refused", third.status === 409 && third.data.code === "slot_full", third.data);
  const view = (await pub(`/public/services/consultation/slots?date=${lateDay}`)).data.sessions.flatMap((s) => s.slots).find((s) => s.start === capSlot.start);
  check("D5 the website shows that slot as full for online booking", view.available === 0, view);
  const other = lateSlots.find((s) => s.start !== capSlot.start && s.available > 0);
  const again = await pub("/public/bookings", { service: "consultation", date: lateDay, slot: other.start, name: "Sec Online Sibling", phone: "9699900012", consent: true });
  check("D5 one unconfirmed online booking per number per day", again.status === 409 && again.data.code === "unverified_pending", again.data);
  const [pa] = await sql("SELECT whatsapp_opt_in FROM patients WHERE phone = '919699900011'");
  const [pb] = await sql("SELECT whatsapp_opt_in FROM patients WHERE phone = '919699900012'");
  check("D5 WhatsApp consent is its own tick (on only when sent)", pa.whatsapp_opt_in === 1 && pb.whatsapp_opt_in === 0, { pa, pb });
  check("D5 booking without WhatsApp consent is not auto-confirmed", onlineB.data.autoConfirm === false && onlineB.data.booking.verified === false, onlineB.data);
  // Reception confirms by phone: the seat no longer counts as unconfirmed.
  const [rowA] = await sql(`SELECT id FROM appointments WHERE code = '${onlineA.data.booking.code}'`);
  r = await desk.call("PATCH", `/appointments/${rowA.id}/status`, { status: "confirmed" });
  check("D5 staff can confirm a booking without WhatsApp", r.status === 200 && r.data.appointment.verified_at, r.data);
  fourth = await bookOnline("Sec Online Four", "9699900014", { whatsappOptIn: true });
  check("D5 after staff confirm, the slot takes another online booking", fourth.status === 201, fourth.data);

  // Auto-cancel after 4 h: Four (WhatsApp consent, never confirmed) goes. A (confirmed) stays, and B stays too:
  // without WhatsApp consent the website told B the booking stands, so reception calls instead.
  const old = new Date(Date.now() - 5 * 3600_000).toISOString();
  await sql(`UPDATE appointments SET created_at = '${old}' WHERE code IN ('${onlineA.data.booking.code}', '${onlineB.data.booking.code}', '${fourth.data.booking.code}')`);
  check("D5 setup: cron triggered", (await cron()) === 200);
  await new Promise((res) => setTimeout(res, 1500));
  const rows = await sql(`SELECT code, status, cancelled_reason FROM appointments WHERE code IN ('${onlineA.data.booking.code}', '${onlineB.data.booking.code}', '${fourth.data.booking.code}')`);
  const by = Object.fromEntries(rows.map((x) => [x.code, x]));
  check("D5 unconfirmed WhatsApp booking cancelled after 4 hours (Not confirmed)", by[fourth.data.booking.code]?.status === "cancelled" && by[fourth.data.booking.code]?.cancelled_reason === "Not confirmed", rows);
  check("D5 confirmed booking kept; booking without WhatsApp consent kept for reception to call", by[onlineA.data.booking.code]?.status === "confirmed" && by[onlineB.data.booking.code]?.status === "booked", rows);
  const sent = await sql(`SELECT COUNT(*) AS n FROM notifications n JOIN appointments a ON a.id = n.appointment_id WHERE a.code = '${fourth.data.booking.code}' AND n.kind = 'booking_cancelled'`);
  check("D5 no WhatsApp for the auto-cancel", sent[0].n === 0, sent);
}

// D6 uses booking B: still open, because bookings without WhatsApp consent are not auto-cancelled.
// ─── D6: public reschedule follows the booking rules ─────────────────────
console.log("D6 public reschedule");
{
  const code = onlineB.data.booking.code;
  const t = new URL(onlineB.data.manageUrl).searchParams.get("t");
  const far = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10);
  r = await pub(`/public/bookings/${code}/reschedule`, { t, date: far, slot: capSlot.start });
  check("D6 reschedule outside the booking window refused", r.status === 422, r.data);
  // Doctor's leave on another open day.
  const leaveDay = days.find((d) => d.date !== lateDay && d.date !== day)?.date ?? days[0].date;
  // The OPD's doctor: the service's own, else the primary doctor.
  const [doc] = await sql("SELECT COALESCE((SELECT doctor_id FROM services WHERE slug = 'consultation'), (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1)) AS user_id");
  await sql(`INSERT OR IGNORE INTO doctor_leave (doctor_id, date, reason, created_at) VALUES ('${doc.user_id}', '${leaveDay}', 'smoke', '${new Date().toISOString()}')`);
  r = await pub(`/public/bookings/${code}/reschedule`, { t, date: leaveDay, slot: capSlot.start });
  check("D6 reschedule onto the doctor's leave day refused", r.status === 409, r.data);
  await sql(`DELETE FROM doctor_leave WHERE doctor_id = '${doc.user_id}' AND date = '${leaveDay}' AND reason = 'smoke'`);
  await sql(`UPDATE services SET bookable_online = 0 WHERE slug = 'consultation'`);
  r = await pub(`/public/bookings/${code}/reschedule`, { t, date: lateDay, slot: lateSlots.find((s) => s.start !== capSlot.start && s.available > 0).start });
  check("D6 reschedule refused when the service is not bookable online", r.status === 422, r.data);
  await sql(`UPDATE services SET bookable_online = 1 WHERE slug = 'consultation'`);
}

// ─── D8: patient links expire after 180 days ─────────────────────────────
console.log("D8 link expiry");
{
  const old = new Date(Date.now() - 200 * 86_400_000).toISOString();
  const [rx] = await sql("SELECT r.id, r.share_token, r.appointment_id, p.phone FROM prescriptions r JOIN patients p ON p.id = r.patient_id WHERE r.status = 'final' LIMIT 1");
  r = await pub(`/public/prescriptions/${rx.id}?t=${rx.share_token}`);
  check("D8 fresh prescription link works", r.status === 200, r.data);
  await sql(`UPDATE prescriptions SET signed_at = '${old}', shared_at = NULL WHERE id = '${rx.id}'`);
  r = await pub(`/public/prescriptions/${rx.id}?t=${rx.share_token}`);
  check("D8 prescription link older than 180 days: 410 expired", r.status === 410 && r.data.error === "expired", r);
  r = await pub(`/public/prescriptions/${rx.id}?t=wrong-token-123456`);
  check("D8 wrong token is still 404", r.status === 404);
  // Logged in to My bookings on the same number: still opens.
  const token = randomBytes(32).toString("base64url");
  await sql(`INSERT INTO patient_sessions (id, phone, expires_at, created_at) VALUES ('${sha(token)}', '${rx.phone}', '${new Date(Date.now() + 86_400_000).toISOString()}', '${new Date().toISOString()}')`);
  r = await pub(`/public/prescriptions/${rx.id}?t=${rx.share_token}`, undefined, nextIp(), { Cookie: `dsp_patient=${token}` });
  check("D8 My bookings session still opens an old prescription", r.status === 200, r.data);
  r = await desk.call("GET", `/visits/${rx.appointment_id}/prescriptions/share`);
  r = await pub(`/public/prescriptions/${rx.id}?t=${rx.share_token}`);
  check("D8 staff sharing again renews the link", r.status === 200, r.data);

  const [sale] = await sql("SELECT id, share_token FROM pharmacy_sales LIMIT 1");
  await sql(`UPDATE pharmacy_sales SET created_at = '${old}', shared_at = NULL WHERE id = '${sale.id}'`);
  r = await pub(`/public/pharmacy/bills/${sale.id}?t=${sale.share_token}`);
  check("D8 old pharmacy bill link: 410 expired", r.status === 410 && r.data.error === "expired", r);
  const [lab] = await sql("SELECT id, share_token FROM lab_invoices LIMIT 1");
  await sql(`UPDATE lab_invoices SET created_at = '${old}', shared_at = NULL WHERE id = '${lab.id}'`);
  r = await pub(`/public/lab-bills/${lab.id}?t=${lab.share_token}`);
  check("D8 old Lotus bill link: 410 expired", r.status === 410 && r.data.error === "expired", r);
  await admin.call("GET", `/lab-invoices/${lab.id}/share`);
  r = await pub(`/public/lab-bills/${lab.id}?t=${lab.share_token}`);
  check("D8 re-shared Lotus bill link works again", r.status === 200 && r.data.invoice?.shared_at === undefined, r.data);
}

// ─── D9: sliding staff sessions ───────────────────────────────────────────
console.log("D9 sessions");
{
  const u = await makeUser({ name: "Sec Session", username: "sec.sess", role: "staff", staffType: "technician" });
  r = await u.call("GET", "/auth/me");
  const exp = new Date(r.data.expiresAt).getTime();
  check("D9 /auth/me returns expiresAt (3 days)", Math.abs(exp - (Date.now() + 3 * 86_400_000)) < 120_000, r.data.expiresAt);
  await sql(`UPDATE sessions SET last_seen_at = '${new Date(Date.now() - 2 * 3600_000).toISOString()}', expires_at = '${new Date(Date.now() + 3600_000).toISOString()}' WHERE user_id = '${u.id}'`);
  r = await u.call("GET", "/auth/me");
  const exp2 = new Date(r.data.expiresAt).getTime();
  check("D9 using the session extends it to 3 days (cookie renewed)", Math.abs(exp2 - (Date.now() + 3 * 86_400_000)) < 120_000 && /dsp_session=/.test(r.setCookie ?? ""), { e: r.data.expiresAt, c: r.setCookie });
  await sql(`UPDATE sessions SET created_at = '${new Date(Date.now() - 29.99 * 86_400_000).toISOString()}', last_seen_at = '${new Date(Date.now() - 2 * 3600_000).toISOString()}' WHERE user_id = '${u.id}'`);
  r = await u.call("GET", "/auth/me");
  check("D9 never past 30 days from login", new Date(r.data.expiresAt).getTime() <= Date.now() + 0.02 * 86_400_000, r.data.expiresAt);
  await sql(`UPDATE sessions SET created_at = '${new Date(Date.now() - 31 * 86_400_000).toISOString()}', expires_at = '${new Date(Date.now() + 86_400_000).toISOString()}' WHERE user_id = '${u.id}'`);
  r = await u.call("GET", "/auth/me");
  check("D9 a session older than 30 days is ended", r.status === 401, r.data);
}

// ─── D10: daily clean-up, login lockout per username + network ───────────
console.log("D10 retention / lockout");
{
  const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const [u] = await sql("SELECT id FROM users WHERE username = 'sec.desk'");
  await sql(`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('sec-expired-session', '${u.id}', '${old}', '${old}')`);
  await sql(`INSERT INTO patient_sessions (id, phone, expires_at, created_at) VALUES ('sec-expired-psession', '919699900099', '${old}', '${old}')`);
  await sql(`INSERT OR REPLACE INTO otp_codes (phone, code_hash, expires_at, attempts, created_at) VALUES ('919699900098', 'x', '${old}', 0, '${old}')`);
  await sql(`INSERT OR REPLACE INTO login_attempts (key, count, window_start) VALUES ('sec:old', 3, '${old}')`);
  await sql("DELETE FROM settings WHERE key = 'retention_last_run'");
  await cron();
  await new Promise((res) => setTimeout(res, 1500));
  const left = await sql(`SELECT (SELECT COUNT(*) FROM sessions WHERE id = 'sec-expired-session') + (SELECT COUNT(*) FROM patient_sessions WHERE id = 'sec-expired-psession') + (SELECT COUNT(*) FROM otp_codes WHERE phone = '919699900098') + (SELECT COUNT(*) FROM login_attempts WHERE key = 'sec:old') AS n`);
  check("D10 daily clean-up removes expired sessions, old codes and counters", left[0].n === 0, left);
  const live = await desk.call("GET", "/auth/me");
  check("D10 live sessions are kept", live.status === 200);

  const attacker = client();
  const tries = [];
  for (let i = 0; i < 7; i++) tries.push((await attacker.call("POST", "/auth/login", { username: "sec.desk", password: `wrong-pass-${i}` })).status);
  check("D10 too many wrong passwords from one network: locked", tries.at(-1) === 429 && tries.slice(0, 6).every((s) => s === 401), tries);
  const real = client();
  r = await real.call("POST", "/auth/login", { username: "sec.desk", password: "Clinic2026pass" });
  check("D10 the same username still logs in from another network", r.status === 200, r.data);
}

// ─── D11: uploads ─────────────────────────────────────────────────────────
console.log("D11 uploads");
{
  const up = (bytes, type, extra = {}) => {
    const fd = new FormData();
    fd.append("file", new File([new Uint8Array(bytes)], "x", { type }));
    fd.append("category", "lab");
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    return admin.call("POST", `/patients/${auditPatient.patient_id}/attachments`, fd, true);
  };
  r = await up([0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x21], "application/pdf");
  check("D11 a fake PDF (wrong first bytes) is rejected", r.status === 422, r.data);
  r = await up([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0], "application/pdf");
  const [row] = r.data.id ? await sql(`SELECT content_type FROM attachments WHERE id = '${r.data.id}'`) : [{}];
  check("D11 the stored type comes from the file, not the browser", r.status === 201 && row.content_type === "image/png", { r: r.data, row });
  const [otherVisit] = await sql(`SELECT id FROM visits WHERE patient_id != '${auditPatient.patient_id}' LIMIT 1`);
  r = await up([0x25, 0x50, 0x44, 0x46, 0x2d], "application/pdf", { visitId: otherVisit.id });
  check("D11 a file can't be attached to another patient's visit", r.status === 422, r.data);
  r = await admin.call("POST", `/patients/${auditPatient.patient_id}/vitals`, { visitId: otherVisit.id, pulse: 70 });
  check("D11 vitals can't point at another patient's visit", r.status === 422, r.data);
  r = await limDoc.call("POST", `/patients/${auditPatient.patient_id}/vitals`, { pulse: 70 });
  check("D11 a limited doctor can't write to a patient not sent to them", r.status === 403, r.data);
}

// ─── D13: settings ────────────────────────────────────────────────────────
console.log("D13 settings");
{
  r = await fullDoc.call("PUT", "/settings/payments", { upiId: "x@okaxis", upiName: "X Y" });
  check("D13 payment settings are admin only (doctor with settings rights refused)", r.status === 403, r.data);
  r = await fullDoc.call("GET", "/settings/razorpay");
  check("D13 Razorpay keys are admin only", r.status === 403, r.data);
  const s = (await admin.call("GET", "/settings")).data.services.find((x) => x.slug === "consultation");
  const body = { slug: s.slug, code: s.code, category: s.category, nameEn: s.name_en, nameHi: s.name_hi, summaryEn: s.summary_en, summaryHi: s.summary_hi, prepEn: s.prep_en, prepHi: s.prep_hi, durationMin: s.duration_min, showFee: s.show_fee === 1, bookableOnline: s.bookable_online === 1, slotMinutes: s.slot_minutes, patientsPerSlot: s.patients_per_slot, active: s.active === 1, sortOrder: s.sort_order, doctorId: s.doctor_id };
  r = await admin.call("PUT", `/settings/services/${s.id}`, { ...body, fee: (s.fee ?? 0) + 1 });
  await admin.call("PUT", `/settings/services/${s.id}`, { ...body, fee: s.fee });
  const fee = await sql(`SELECT detail FROM audit_log WHERE action = 'fee_change' AND entity_id = '${s.id}' ORDER BY id DESC LIMIT 2`);
  check("D13 service fee changes are audited with old and new fee", r.status === 200 && fee.length === 2 && JSON.parse(fee[1].detail).to === (s.fee ?? 0) + 1, fee);
}

// The smoke scripts all log in from the same address, and together they pass the per-IP login
// limit (30 per 15 minutes). Reset the login counters so the next area file starts clean.
await sql("DELETE FROM login_attempts WHERE key LIKE 'login:%'");

done("security");
