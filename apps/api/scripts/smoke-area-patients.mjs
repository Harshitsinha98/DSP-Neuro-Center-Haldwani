#!/usr/bin/env node
/**
 * Patients area: send a file for tests, share reports on WhatsApp, archived
 * files, duplicate patients and merge, doctor leave, clinic holiday with
 * bookings, and a doctor seeing a walk-in straight away.
 * Every day-level change (closure, leave) is removed again at the end of its block.
 */
import { B, adminSession, check, done, makeUser, sql, today } from "./smoke-lib.mjs";

const admin = await adminSession();
const desk = await makeUser(admin, { name: "Patients Desk", username: "patients.desk", role: "staff", staffType: "reception" });
const tech = await makeUser(admin, { name: "Patients Tech", username: "patients.tech", role: "staff", staffType: "technician" });
const doc = await makeUser(admin, { name: "Dr Patients Area", username: "patients.doc", role: "doctor", doctor: { specialityEn: "Neurology" } });
const D = today();
const pub = (path) => fetch(`${B}${path}`).then((r) => r.json());
const newPatient = async (name, phone, extra = {}) => {
  const r = await desk.call("POST", "/patients", { name, phone, ...extra });
  if (r.status !== 201) throw new Error(`patient ${name}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.id;
};
const upload = async (s, patientId, bytes = [0x25, 0x50, 0x44, 0x46, 0x2d]) => {
  const fd = new FormData();
  fd.append("file", new File([new Uint8Array(bytes)], "report.pdf", { type: "application/pdf" }));
  fd.append("category", "lab");
  return s.call("POST", `/patients/${patientId}/attachments`, fd, true);
};
// Earlier smoke files already booked online from this machine.
const clearBookingLimits = () => sql("DELETE FROM login_attempts WHERE key LIKE 'book:%'");

const tests = (await desk.call("GET", "/tests")).data.tests ?? [];
const xray = tests.find((t) => t.department === "xray" && t.sided) ?? tests.find((t) => t.department === "xray");
const blood = tests.find((t) => t.department === "pathology");
check("test list has X-ray and lab tests", Boolean(xray && blood), tests.length);

// ─── P1. Send for tests ────────────────────────────────────────────────────
{
  const p1 = await newPatient("Tests Only Patient", "9871100001");
  const body = {
    items: [
      { testId: xray.id, name: xray.name, side: "Rt", department: "xray" },
      { testId: blood.id, name: blood.name, department: "xray" /* corrected from the test list */ },
      { name: "Vitamin D3", department: "pathology" },
    ],
    referredBy: "Dr Outside Sharma",
    priority: true,
  };
  let r = await tech.call("POST", `/patients/${p1}/send-for-tests`, body);
  check("technician cannot send a patient for tests", r.status === 403, r.data);
  r = await desk.call("POST", `/patients/${p1}/send-for-tests`, { items: [{ name: "Medicines", department: "pharmacy" }] });
  check("only lab and imaging departments", r.status === 422, r.data);
  r = await desk.call("POST", `/patients/${p1}/send-for-tests`, { items: [{ testId: "lt_nope", name: "Nope", department: "xray" }] });
  check("unknown test id refused", r.status === 422, r.data);
  r = await desk.call("POST", `/patients/${p1}/send-for-tests`, body);
  check("reception sends a patient with no visit: new tests-only visit", r.status === 201 && r.data.created === true && /^LAB-/.test(r.data.token), r.data);
  const deps = (r.data.tasks ?? []).map((t) => t.department).sort();
  check("tasks grouped by department (department taken from the test list)", deps.join(",") === "pathology,xray" && r.data.tasks.find((t) => t.department === "pathology")?.items.length === 2, r.data.tasks);
  const [a] = await sql(`SELECT service_id, status, stage, source, referred_by, priority FROM appointments WHERE id = '${r.data.appointmentId}'`);
  check("visit is arrived, in tests, referred and priority", a.service_id === "svc_tests" && a.status === "arrived" && a.stage === "tests" && a.source === "walk_in" && a.referred_by === "Dr Outside Sharma" && a.priority === 1, a);
  const [rate] = await sql(`SELECT items FROM tasks WHERE appointment_id = '${r.data.appointmentId}' AND department = 'xray'`);
  check("X-ray item keeps the side", JSON.parse(rate.items)[0].side === "Rt", rate);
  const mine = (await tech.call("GET", "/tasks/mine")).data.tasks ?? [];
  check("technician's task list has the X-ray", mine.some((t) => t.appointment_id === r.data.appointmentId && t.department === "xray"), mine.length);
  const again = await desk.call("POST", `/patients/${p1}/send-for-tests`, body);
  check("sending the same tests again adds nothing", again.status === 200 && again.data.created === false && again.data.appointmentId === r.data.appointmentId && again.data.tasks.length === 0 && again.data.skipped.length === 3, again.data);
  const more = await doc.call("POST", `/patients/${p1}/send-for-tests`, { items: [{ name: "Serum B12", department: "pathology" }] });
  check("doctor adds a test to the same visit", more.status === 200 && more.data.created === false && more.data.tasks.length === 1, more.data);

  // Existing visit with the doctor: tasks added, patient stays with the doctor.
  const p2 = await newPatient("Cabin Patient", "9871100002");
  const w = await doc.call("POST", `/patients/${p2}/walk-in-to-doctor`, {});
  r = await desk.call("POST", `/patients/${p2}/send-for-tests`, { items: [{ testId: xray.id, name: xray.name, side: "Lt", department: "xray" }] });
  const [b] = await sql(`SELECT stage FROM appointments WHERE id = '${w.data.appointmentId}'`);
  check("visit with the doctor: tests added, stage unchanged", r.status === 200 && r.data.appointmentId === w.data.appointmentId && b.stage === "with_doctor", { r: r.data, b });

  // Existing arrived OPD visit (only when the clinic is open today).
  const opd = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
  const plan = (await desk.call("GET", `/appointments/plan?date=${D}&service=${opd.id}`)).data.plan;
  const slot = plan?.sessions?.flatMap((s) => s.slots).at(-1)?.start;
  if (plan?.open && slot) {
    const p3 = await newPatient("Arrived Patient", "9871100003");
    const bk = await desk.call("POST", "/appointments", { serviceId: opd.id, date: D, slot, patientId: p3, source: "walk_in", overbook: true });
    r = await desk.call("POST", `/patients/${p3}/send-for-tests`, { items: [{ name: "CBC", department: "pathology" }] });
    const [c] = await sql(`SELECT stage, return_to_doctor FROM appointments WHERE id = '${bk.data.appointment?.id}'`);
    check("arrived OPD visit goes to tests and comes back to the doctor", r.data.appointmentId === bk.data.appointment?.id && c?.stage === "tests" && c?.return_to_doctor === 1, { r: r.data, c });
  } else console.log("  skip arrived-visit check: clinic closed today");

  // Clinic holiday today: tests still allowed for staff.
  await admin.call("POST", "/settings/closures", { date: D, reason: "Smoke holiday" });
  const p4 = await newPatient("Holiday Patient", "9871100004");
  r = await desk.call("POST", `/patients/${p4}/send-for-tests`, { items: [{ name: "Lipid profile", department: "pathology" }] });
  check("send for tests works on a clinic holiday", r.status === 201 && r.data.created, r.data);
  await admin.call("DELETE", `/settings/closures/${D}`);
}

// ─── P2 / P3. Share a report; archived files ───────────────────────────────
{
  const p = await newPatient("Share Patient", "9871100005");
  const up = await upload(desk, p);
  const att = up.data.id;
  let r = await desk.call("POST", `/attachments/${att}/share`, {});
  check("share gives a link and a WhatsApp link", r.status === 200 && /\/api\/public\/files\//.test(r.data.url) && r.data.waUrl.startsWith("https://wa.me/919871100005"), r.data);
  const again = await desk.call("POST", `/attachments/${att}/share`, {});
  check("sharing twice gives the same link", again.data.url === r.data.url, again.data);
  const path = r.data.url.slice(r.data.url.indexOf("/api/") + 4);
  let f = await fetch(B + path);
  check("shared link opens the file", f.status === 200 && f.headers.get("content-type") === "application/pdf" && /no-store/.test(f.headers.get("cache-control") ?? ""), f.status);
  f = await fetch(B + path.replace(/t=.*/, "t=" + "x".repeat(24)));
  check("wrong token: 404", f.status === 404);
  await sql(`UPDATE attachments SET shared_at = '2020-01-01T00:00:00.000Z' WHERE id = '${att}'`);
  f = await fetch(B + path);
  check("link older than 180 days: 410 with a readable page", f.status === 410 && (f.headers.get("content-type") ?? "").startsWith("text/html"));
  await desk.call("POST", `/attachments/${att}/share`, {});
  f = await fetch(B + path);
  check("sharing again renews the link", f.status === 200);

  r = await desk.call("PATCH", `/patients/${p}/attachments/${att}`, { archived: true });
  check("reception archives the file", r.status === 200, r.data);
  f = await fetch(B + path);
  check("archived file: shared link 404", f.status === 404);
  r = await desk.call("GET", `/patients/${p}/attachments/${att}/file`);
  check("archived file: reception cannot download", r.status === 404);
  const adminFile = await admin.call("GET", `/patients/${p}/attachments/${att}/file`);
  check("archived file: admin can still download", adminFile.status === 200, adminFile.status);
  let rec = (await admin.call("GET", `/patients/${p}`)).data;
  check("archived file hidden by default", !rec.attachments.some((x) => x.id === att));
  rec = (await admin.call("GET", `/patients/${p}?archived=1`)).data;
  check("admin sees archived files with Show archived", rec.attachments.some((x) => x.id === att && x.archived === 1), rec.attachments);
  rec = (await desk.call("GET", `/patients/${p}?archived=1`)).data;
  check("reception does not get archived files", !rec.attachments.some((x) => x.id === att));
  r = await desk.call("PATCH", `/patients/${p}/attachments/${att}`, { archived: false });
  check("reception cannot restore", r.status === 403);
  r = await admin.call("PATCH", `/patients/${p}/attachments/${att}`, { archived: false });
  check("admin restores the file", r.status === 200);
  r = await desk.call("POST", `/attachments/${att}/share`, {});
  f = await fetch(B + path);
  check("restored file opens again", f.status === 200);
}

// ─── P4. Duplicate patients ────────────────────────────────────────────────
{
  const id = await newPatient("Ravi Kumar", "9871100006", { age: 40, gender: "male" });
  let r = await desk.call("POST", "/patients", { name: "  ravi KUMAR ", phone: "9871100006" });
  check("same phone and name (any case) cannot be registered twice", r.status === 409 && r.data.code === "duplicate", r.data);
  await clearBookingLimits();
  const days = (await pub("/public/services/consultation/days")).days.filter((d) => d.open && d.free > 0);
  const day = days[0];
  const slot = (await pub(`/public/services/consultation/slots?date=${day.date}`)).sessions.flatMap((s) => s.slots).find((s) => s.available > 0);
  const res = await fetch(`${B}/public/bookings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ service: "consultation", date: day.date, slot: slot.start, name: " RAVI kumar", phone: "9871100006", age: 25, gender: "female", consent: true }) });
  const bk = await res.json();
  const [row] = await sql(`SELECT a.patient_id, p.age, p.gender FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.code = '${bk.booking?.code}'`);
  check("online booking finds the patient ignoring case and spaces", row?.patient_id === id, { bk, row });
  check("online booking does not overwrite age and gender", row?.age === 40 && row?.gender === "male", row);
  const blank = await newPatient("Meena Joshi", "9871100007");
  await clearBookingLimits();
  await fetch(`${B}/public/bookings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ service: "consultation", date: day.date, slot: slot.start, name: "meena joshi", phone: "9871100007", age: 33, gender: "female", consent: true }) });
  const [m] = await sql(`SELECT age, gender FROM patients WHERE id = '${blank}'`);
  check("online booking fills a blank age and gender", m.age === 33 && m.gender === "female", m);
  const bp = (await desk.call("GET", "/patients/by-phone?phone=98711 00006")).data.patients ?? [];
  check("by-phone lists the patient on that number", bp.length === 1 && bp[0].id === id && Array.isArray(bp[0].today), bp);
}

// ─── P5. Merge duplicates ──────────────────────────────────────────────────
{
  const keep = await newPatient("Sita Devi", "9871100008", { age: 60 });
  const dup = await newPatient("Seeta Devi", "9871100008", { address: "Kathgodam" });
  await desk.call("POST", `/patients/${dup}/vitals`, { pulse: 80 });
  await upload(desk, dup);
  await desk.call("POST", `/patients/${dup}/send-for-tests`, { items: [{ name: "HbA1c", department: "pathology" }] });
  let r = await desk.call("POST", `/patients/${dup}/merge`, { intoId: keep });
  check("only the admin can merge", r.status === 403);
  r = await admin.call("POST", `/patients/${dup}/merge`, { intoId: dup });
  check("cannot merge into itself", r.status === 422);
  r = await admin.call("POST", `/patients/${dup}/merge`, { intoId: keep });
  check("admin merges the duplicate", r.status === 200 && r.data.moved?.appointments === 1 && r.data.moved?.vitals === 1 && r.data.moved?.attachments === 1 && r.data.moved?.tasks === 1, r.data);
  const left = await sql(`SELECT (SELECT COUNT(*) FROM appointments WHERE patient_id = '${dup}') + (SELECT COUNT(*) FROM vitals WHERE patient_id = '${dup}') + (SELECT COUNT(*) FROM attachments WHERE patient_id = '${dup}') + (SELECT COUNT(*) FROM tasks WHERE patient_id = '${dup}') AS n`);
  check("no rows left on the old record", left[0].n === 0, left);
  const [old] = await sql(`SELECT merged_into, archived FROM patients WHERE id = '${dup}'`);
  const [kept] = await sql(`SELECT age, address FROM patients WHERE id = '${keep}'`);
  check("old record marked merged and archived; kept record gets the missing address", old.merged_into === keep && old.archived === 1 && kept.age === 60 && kept.address === "Kathgodam", { old, kept });
  const g = (await desk.call("GET", `/patients/${dup}`)).data;
  check("opening the old record points to the kept one", g.mergedInto?.id === keep, g);
  const s = (await desk.call("GET", "/patients?q=Seeta")).data.patients;
  check("merged record hidden from search", !s.some((p) => p.id === dup), s);
  r = await admin.call("POST", `/patients/${dup}/merge`, { intoId: keep });
  check("cannot merge twice", r.status === 409);
}

// ─── P6. Doctor leave ──────────────────────────────────────────────────────
{
  const doctors = (await desk.call("GET", "/doctors")).data.doctors;
  const primary = doctors.find((d) => d.isPrimary);
  const days = (await pub("/public/services/consultation/days")).days.filter((d) => d.open && d.free > 0);
  const L = days.at(-1).date; // the last open day of the window, so other checks are not affected
  let r = await doc.call("POST", `/doctors/${primary.id}/leave`, { dates: [L] });
  check("a doctor cannot set another doctor's leave", r.status === 403);
  r = await doc.call("POST", `/doctors/${doc.id}/leave`, { dates: [L], reason: "Conference" });
  check("a doctor sets their own leave", r.status === 200, r.data);
  await doc.call("DELETE", `/doctors/${doc.id}/leave/${L}`);
  r = await admin.call("POST", `/doctors/${primary.id}/leave`, { dates: [L], reason: "Family function" });
  check("admin sets the primary doctor's leave", r.status === 200, r.data);
  const pd = (await pub("/public/services/consultation/days")).days.find((d) => d.date === L);
  check("online date picker shows the leave day closed", pd && !pd.open, pd);
  const ps = await pub(`/public/services/consultation/slots?date=${L}`);
  check("online slots closed on the leave day", ps.open === false, ps);
  await clearBookingLimits();
  const ob = await fetch(`${B}/public/bookings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ service: "consultation", date: L, slot: "10:00", name: "Leave Day Patient", phone: "9871100009", consent: true }) });
  check("online booking refused on the leave day", ob.status === 409, await ob.json());
  const opd = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
  const plan = (await desk.call("GET", `/appointments/plan?date=${L}&service=${opd.id}`)).data.plan;
  check("staff plan shows slots with a leave warning", plan.open && plan.doctorLeave?.doctorId === primary.id, plan.doctorLeave);
  const slot = plan.sessions.flatMap((s) => s.slots)[0].start;
  r = await desk.call("POST", "/appointments", { serviceId: opd.id, date: L, slot, patient: { name: "Leave Staff Booking", phone: "9871100010" }, source: "phone" });
  check("staff booking on a leave day warns first", r.status === 409 && r.data.code === "doctor_leave", r.data);
  r = await desk.call("POST", "/appointments", { serviceId: opd.id, date: L, slot, patient: { name: "Leave Staff Booking", phone: "9871100010" }, source: "phone", overbook: true, whatsappOptIn: true });
  check("staff may book anyway", r.status === 201, r.data);
  const lv = (await desk.call("GET", `/doctors/${primary.id}/leave`)).data.leave.find((x) => x.date === L);
  check("leave list counts the bookings on that day", lv?.bookings === 1, lv);
  const cx = await admin.call("POST", `/doctors/${primary.id}/leave/${L}/cancel-bookings`, {});
  check("cancel the leave day's bookings", cx.status === 200 && cx.data.cancelled === 1 && cx.data.whatsapp === 1, cx.data);
  const [st] = await sql(`SELECT status, cancelled_reason FROM appointments WHERE id = '${r.data.appointment.id}'`);
  check("booking cancelled with reason", st.status === "cancelled" && st.cancelled_reason === "Doctor on leave", st);
  const [n] = await sql(`SELECT COUNT(*) AS n FROM notifications WHERE appointment_id = '${r.data.appointment.id}' AND kind = 'booking_cancelled'`);
  check("cancellation WhatsApp queued", n.n === 1, n);
  r = await admin.call("DELETE", `/doctors/${primary.id}/leave/${L}`);
  check("leave removed", r.status === 200);
}

// ─── P7. Clinic holiday with bookings ──────────────────────────────────────
{
  const opd = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
  const days = (await pub("/public/services/consultation/days")).days.filter((d) => d.open && d.free > 0);
  const H = days.at(-2)?.date ?? days.at(-1).date;
  const plan = (await desk.call("GET", `/appointments/plan?date=${H}&service=${opd.id}`)).data.plan;
  const slot = plan.sessions.flatMap((s) => s.slots)[1].start;
  const b1 = (await desk.call("POST", "/appointments", { serviceId: opd.id, date: H, slot, patient: { name: "Holiday One", phone: "9871100011" }, source: "phone", whatsappOptIn: true, overbook: true })).data.appointment;
  const b2 = (await desk.call("POST", "/appointments", { serviceId: opd.id, date: H, slot, patient: { name: "Holiday Two", phone: "9871100012" }, source: "phone", overbook: true })).data.appointment;
  let r = await admin.call("POST", "/settings/closures", { date: H, reason: "Smoke closure" });
  check("closing a day reports its bookings", r.data.affectedBookings >= 2, r.data);
  r = await desk.call("POST", `/settings/closures/${H}/cancel-bookings`, {});
  check("reception cannot cancel a whole day", r.status === 403);
  r = await admin.call("POST", `/settings/closures/${H}/cancel-bookings`, {});
  check("cancel all bookings on the closed day", r.status === 200 && r.data.cancelled >= 2 && r.data.whatsapp >= 1, r.data);
  const rows = await sql(`SELECT status, cancelled_reason FROM appointments WHERE id IN ('${b1.id}', '${b2.id}')`);
  check("both cancelled with reason Clinic closed", rows.every((x) => x.status === "cancelled" && x.cancelled_reason === "Clinic closed"), rows);
  const [rem] = await sql(`SELECT COUNT(*) AS n FROM notifications WHERE appointment_id = '${b1.id}' AND kind != 'booking_cancelled' AND status = 'pending'`);
  check("their reminders stopped", rem.n === 0, rem);
  r = await admin.call("POST", `/settings/closures/${H}/cancel-bookings`, {});
  check("cancelling again changes nothing", r.data.cancelled === 0, r.data);
  await admin.call("DELETE", `/settings/closures/${H}`);
}

// ─── P8. Doctor writes a new prescription for a walk-in ────────────────────
{
  const p = await newPatient("Walk In Doctor", "9871100013");
  let r = await desk.call("POST", `/patients/${p}/walk-in-to-doctor`, {});
  check("reception cannot use walk-in-to-doctor", r.status === 403);
  r = await doc.call("POST", `/patients/${p}/walk-in-to-doctor`, {});
  check("doctor takes a walk-in straight in", r.status === 201 && r.data.created, r.data);
  const [a] = await sql(`SELECT status, stage, doctor_id FROM appointments WHERE id = '${r.data.appointmentId}'`);
  check("visit is with this doctor", a.status === "in_consultation" && a.stage === "with_doctor" && a.doctor_id === doc.id, a);
  const again = await doc.call("POST", `/patients/${p}/walk-in-to-doctor`, {});
  check("second tap opens the same visit", again.data.appointmentId === r.data.appointmentId && again.data.created === false, again.data);
  const fin = await doc.call("POST", `/visits/${r.data.appointmentId}/finish`, { orders: [] });
  check("doctor can finish the visit", fin.status === 200, fin.data);
  const docs = (await admin.call("GET", "/doctors")).data.doctors;
  const as = await admin.call("POST", `/patients/${p}/walk-in-to-doctor?as=${docs.find((d) => d.isPrimary).id}`, {});
  check("admin can open a walk-in for a chosen doctor", as.status === 201 || as.status === 200, as.data);
}

done("patients");
