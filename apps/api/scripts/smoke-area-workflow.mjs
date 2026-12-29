#!/usr/bin/env node
/**
 * Workflow fixes from the audit: priority and vitals per visit, doctor claim,
 * no re-ordering on the second Finish, remove/move/reopen tests, amounts and
 * fixed rates, sample-taken-report-later, doctor's new results, desk "doctor
 * done", complete-without-bill rules, Bookings status guards, stale visits.
 */
import { B, adminSession, check, done, makeUser, session, sql, today } from "./smoke-lib.mjs";

const admin = await adminSession();
const presets = (await admin.call("GET", "/staff")).data.doctorPresets;
const desk = await makeUser(admin, { name: "WF Desk", username: "wf.desk", phone: "9700001001", role: "staff", staffType: "reception" });
const tech = await makeUser(admin, { name: "WF Tech", username: "wf.tech", phone: "9700001002", role: "staff", staffType: "technician" });
const docA = await makeUser(admin, { name: "Dr WF Alpha", username: "wf.doca", role: "doctor", permissions: presets.consultant });
const docB = await makeUser(admin, { name: "Dr WF Beta", username: "wf.docb", role: "doctor", permissions: presets.consultant });

const svc = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
const openDay = (await (await fetch(`${B}/public/services/consultation/days`)).json()).days.find((d) => d.open).date;
const plan = (await desk.call("GET", `/appointments/plan?date=${openDay}&service=${svc.id}`)).data;
const day = plan.plan.date;
const slot = plan.plan.sessions.flatMap((s) => s.slots).at(-1)?.start ?? "17:45";
let phoneN = 100;
const book = async (name) => (await desk.call("POST", "/appointments", { serviceId: svc.id, date: day, slot, patient: { name, phone: `97000${String(phoneN++).padStart(5, "0")}` }, source: "phone", overbook: true })).data.appointment;
const vitals = (a) => desk.call("POST", `/patients/${a.patient_id}/vitals`, { pulse: 72 });
const board = async (s = desk, q = "") => (await s.call("GET", `/board?date=${day}${q}`)).data.visits;
const visitOf = async (id, s = desk) => (await board(s)).find((v) => v.id === id);
const toDoctor = async (a) => {
  await desk.call("POST", `/visits/${a.id}/arrive`);
  await vitals(a);
  await desk.call("POST", `/visits/${a.id}/verify`);
  return desk.call("POST", `/visits/${a.id}/send-to-doctor`);
};
const tasksOf = async (id) => (await visitOf(id)).tasks;
let r;

// ─── A15: priority, vitals tied to this visit ─────────────────────────────
{
  const normal = await book("WF Normal");
  const urgent = await book("WF Urgent");
  await desk.call("POST", `/visits/${normal.id}/arrive`);
  await desk.call("POST", `/visits/${urgent.id}/arrive`);
  r = await desk.call("POST", `/visits/${urgent.id}/send-to-doctor`);
  check("A15 without priority a patient can't skip vitals", r.status === 409, r.data);
  r = await desk.call("POST", `/visits/${urgent.id}/priority`, { on: true });
  check("A15 desk marks a visit priority", r.status === 200 && r.data.priority === true, r.data);
  const list = await board();
  check("A15 priority visit sorts first on the board", list.findIndex((v) => v.id === urgent.id) < list.findIndex((v) => v.id === normal.id) && list[0].priority === 1, list.map((v) => [v.patient_name, v.priority]));
  r = await desk.call("POST", `/visits/${urgent.id}/send-to-doctor`);
  check("A15 priority patient goes in without vitals", r.status === 200, r.data);
  // Vitals recorded before this visit's arrival don't count.
  const early = await book("WF Early Vitals");
  await vitals(early);
  await desk.call("POST", `/visits/${early.id}/arrive`);
  r = await desk.call("POST", `/visits/${early.id}/verify`);
  check("A15 vitals from before arrival don't count", r.status === 409, r.data);
  await vitals(early);
  r = await desk.call("POST", `/visits/${early.id}/verify`);
  check("A15 vitals after arrival verify", r.status === 200, r.data);
  // Not used further: close them so they don't clutter later checks.
  await admin.call("POST", `/visits/${urgent.id}/complete`, { force: true });
  await admin.call("POST", `/visits/${early.id}/complete`, { force: true });
  await admin.call("POST", `/visits/${normal.id}/complete`, { force: true });
}

// ─── A8: claim a general-OPD patient ──────────────────────────────────────
const p4 = await book("WF Claim Patient");
await toDoctor(p4);
{
  r = await docA.call("POST", `/visits/${p4.id}/claim`);
  check("A8 doctor A takes the general patient", r.status === 200 && r.data.doctorId === docA.id, r.data);
  r = await docB.call("POST", `/visits/${p4.id}/claim`);
  check("A8 doctor B can't take a claimed patient", r.status === 409 && /Dr WF Alpha/.test(r.data.error), r.data);
  r = await docB.call("POST", `/visits/${p4.id}/finish`, { orders: [] });
  check("A8 doctor B can't finish doctor A's patient", r.status === 409 || r.status === 403, r.data);
  const mineB = await board(docB, "&mine=1");
  check("A8 claimed patient leaves doctor B's queue", !mineB.some((v) => v.id === p4.id), mineB.map((v) => v.patient_name));
  const mineA = await board(docA, "&mine=1");
  check("A8 claimed patient is in doctor A's queue", mineA.some((v) => v.id === p4.id && v.assigned_doctor_id === docA.id));
}

// ─── A1, A2, A10, A11, A12 on one visit ───────────────────────────────────
const [mriLs] = await sql("SELECT id, name, rate FROM lab_tests WHERE name = 'MRI LS Spine'");
const [cbc] = await sql("SELECT id, name FROM lab_tests WHERE id = 'tst_cbc'");
const mriItem = { testId: mriLs.id, name: mriLs.name };
r = await docA.call("POST", `/visits/${p4.id}/finish`, {
  orders: [{ department: "xray", instructions: "LS spine AP/Lat" }, { department: "mri", items: [mriItem] }, { department: "pathology", items: [{ testId: cbc.id, name: cbc.name }] }, { department: "pharmacy" }],
  returnToDoctor: true,
});
check("first finish orders X-ray, MRI, lab and pharmacy", r.status === 200 && r.data.next === "tests", r.data);
let t4 = await tasksOf(p4.id);
const xray = t4.find((t) => t.department === "xray");
const mri = t4.find((t) => t.department === "mri");
const lab = t4.find((t) => t.department === "pathology");
check("pharmacy waits for the tests", t4.find((t) => t.kind === "pharmacy")?.status === "waiting", t4.map((t) => [t.department, t.status]));

// A2: move and remove
r = await tech.call("POST", `/tasks/${lab.id}/move`, { department: "usg" });
check("A2 department staff can't move another department's test", r.status === 403, r.data);
r = await desk.call("POST", `/tasks/${lab.id}/move`, { department: "usg" });
check("A2 desk moves a test to another department", r.status === 200, r.data);
t4 = await tasksOf(p4.id);
check("A2 moved test is pending in the new department", t4.find((t) => t.id === lab.id)?.department === "usg" && t4.find((t) => t.id === lab.id)?.status === "pending", t4.find((t) => t.id === lab.id));
r = await desk.call("POST", `/tasks/${lab.id}/cancel`, {});
check("A2 removing a test needs a reason", r.status === 422, r.data);
r = await tech.call("POST", `/tasks/${lab.id}/cancel`, { reason: "Patient declined" });
check("A2 department staff removes a refused test", r.status === 200, r.data);
const [labRow] = await sql(`SELECT status, cancel_reason FROM tasks WHERE id = '${lab.id}'`);
check("A2 reason stored on the task", labRow.status === "cancelled" && labRow.cancel_reason === "Patient declined", labRow);
r = await desk.call("POST", `/tasks/${lab.id}/cancel`, { reason: "again" });
check("A2 can't remove twice", r.status === 409, r.data);

// A11: amounts
await tech.call("POST", `/tasks/${xray.id}/start`);
r = await tech.call("POST", `/tasks/${xray.id}/done`, { note: "ok" });
check("A11 test without items needs an amount", r.status === 422 && r.data.code === "amount_required", r.data);
r = await tech.call("POST", `/tasks/${xray.id}/done`, { amount: 300 });
check("A11 test done with amount", r.status === 200, r.data);
await tech.call("POST", `/tasks/${mri.id}/start`);
r = await tech.call("POST", `/tasks/${mri.id}/done`, { items: [{ ...mriItem, amount: mriLs.rate - 1500 }] });
check("A11 fixed rate enforced without a reason", r.status === 422 && r.data.code === "rate_override", r.data);
r = await tech.call("POST", `/tasks/${mri.id}/done`, { items: [{ ...mriItem, amount: mriLs.rate - 1500, overrideReason: "Staff family discount" }] });
check("A11 rate change with a reason accepted", r.status === 200, r.data);
const [aud] = await sql(`SELECT detail FROM audit_log WHERE action = 'task_done' AND entity_id = '${mri.id}'`);
const det = JSON.parse(aud?.detail ?? "{}");
check("A11 audit has per-test amount, rate and reason", det.items?.[0]?.rate === mriLs.rate && det.items[0].amount === mriLs.rate - 1500 && det.items[0].overrideReason === "Staff family discount", det);

let v4 = await visitOf(p4.id);
check("all tests finished → back to the doctor", v4.stage === "review", v4.stage);

// A12: new results for the visit's doctor
let res = (await docA.call("GET", "/doctor/results")).data.results;
check("A12 doctor sees new results of their visit", res.some((x) => x.id === xray.id) && res.some((x) => x.id === mri.id), res);
check("A12 another doctor doesn't", !((await docB.call("GET", "/doctor/results")).data.results ?? []).some((x) => x.appointment_id === p4.id));
const live = (await docA.call("GET", "/live")).data;
check("A12 live poll carries the new-results count", live.newResults >= 2, live.newResults);
await docA.call("POST", `/tasks/${xray.id}/seen`);
res = (await docA.call("GET", "/doctor/results")).data.results;
check("A12 seen result leaves the list", !res.some((x) => x.id === xray.id) && res.some((x) => x.id === mri.id), res.map((x) => x.id));

// A1: second finish doesn't re-order
await desk.call("POST", `/visits/${p4.id}/send-to-doctor`);
r = await docA.call("POST", `/visits/${p4.id}/finish`, {
  orders: [{ department: "xray", instructions: "LS spine AP/Lat" }, { department: "mri", items: [mriItem, { testId: "tst_mri_contrast_add_on", name: "MRI Contrast (add-on)" }] }, { department: "pharmacy" }],
  returnToDoctor: false,
});
t4 = await tasksOf(p4.id);
const mris = t4.filter((t) => t.department === "mri");
check("A1 second finish: no second X-ray or pharmacy", r.status === 200 && t4.filter((t) => t.department === "xray").length === 1 && t4.filter((t) => t.kind === "pharmacy").length === 1, t4.map((t) => [t.department, t.status]));
check("A1 second finish: only the new MRI test is ordered", mris.length === 2 && JSON.parse(mris.find((t) => t.id !== mri.id).items).map((i) => i.testId).join() === "tst_mri_contrast_add_on", mris.map((t) => t.items));
const contrast = mris.find((t) => t.id !== mri.id);
await tech.call("POST", `/tasks/${contrast.id}/start`);
await tech.call("POST", `/tasks/${contrast.id}/done`, { items: JSON.parse(contrast.items).map((i) => ({ ...i, amount: 2000 })) });
v4 = await visitOf(p4.id);
check("A1 after the new test the patient goes to the pharmacy", v4.stage === "pharmacy", v4.stage);

// A10: reopen a wrong done
r = await desk.call("POST", `/tasks/${xray.id}/reopen`, {});
check("A10 reopen needs a reason", r.status === 422, r.data);
r = await tech.call("POST", `/tasks/${xray.id}/reopen`, { reason: "wrong view" });
check("A10 technician can't reopen", r.status === 403, r.data);
r = await desk.call("POST", `/tasks/${xray.id}/reopen`, { reason: "Wrong view, redo" });
check("A10 desk reopens a done test; patient back in tests", r.status === 200 && r.data.stage === "tests", r.data);
await tech.call("POST", `/tasks/${xray.id}/done`, { amount: 300 });
check("A10 redone test moves the patient on again", (await visitOf(p4.id)).stage === "pharmacy");

// A7: complete without a bill when work was charged
r = await desk.call("POST", `/visits/${p4.id}/complete`, { force: true, reason: "patient left" });
check("A7 reception can't close charged work without a bill", r.status === 403 && r.data.code === "unbilled", r.data);
r = await admin.call("POST", `/visits/${p4.id}/complete`, { force: true });
check("A7 admin must give a reason", r.status === 422 && r.data.code === "reason_required", r.data);
r = await admin.call("POST", `/visits/${p4.id}/complete`, { force: true, reason: "Charity case, approved by Dr Panwar" });
check("A7 admin closes with a reason", r.status === 200, r.data);
const [aud7] = await sql(`SELECT detail FROM audit_log WHERE action = 'complete_visit' AND entity_id = '${p4.id}'`);
check("A7 reason kept in the audit log", JSON.parse(aud7.detail).reason === "Charity case, approved by Dr Panwar", aud7);
r = await desk.call("POST", `/tasks/${xray.id}/reopen`, { reason: "too late" });
check("A10 can't reopen on a completed visit", r.status === 409, r.data);

// ─── A4: sample taken, report later ───────────────────────────────────────
const p5 = await book("WF Report Later");
await toDoctor(p5);
await docA.call("POST", `/visits/${p5.id}/claim`);
await docA.call("POST", `/visits/${p5.id}/finish`, { orders: [{ department: "usg", instructions: "USG whole abdomen" }] });
const usg = (await tasksOf(p5.id)).find((t) => t.department === "usg");
await tech.call("POST", `/tasks/${usg.id}/start`);
r = await tech.call("POST", `/tasks/${usg.id}/done`, { awaitingReport: true });
check("A4 report-later still needs the amount", r.status === 422, r.data);
const due = new Date(Date.now() + 2 * 86_400_000 + 5.5 * 3600_000).toISOString().slice(0, 10);
r = await tech.call("POST", `/tasks/${usg.id}/done`, { awaitingReport: true, reportDue: due, amount: 800 });
check("A4 sample taken, report later", r.status === 200, r.data);
let v5 = await visitOf(p5.id);
check("A4 awaiting report counts as finished: patient at checkout", v5.stage === "checkout" && v5.tasks.find((t) => t.id === usg.id)?.status === "awaiting_report", [v5.stage, v5.tasks.map((t) => t.status)]);
const mine = (await tech.call("GET", "/tasks/mine")).data;
check("A4 'reports pending' list for the department", mine.reports?.some((t) => t.id === usg.id && t.report_due === due), mine.reports);
check("A12 awaiting-report result shows for the doctor", ((await docA.call("GET", "/doctor/results")).data.results ?? []).some((x) => x.id === usg.id && x.status === "awaiting_report"));
r = await tech.call("POST", `/tasks/${usg.id}/report-ready`, {});
check("A4 report ready → done", r.status === 200, r.data);
const [usgRow] = await sql(`SELECT status, amount, result_seen_at FROM tasks WHERE id = '${usg.id}'`);
check("A4 task done with the amount kept", usgRow.status === "done" && usgRow.amount === 800 && usgRow.result_seen_at === null, usgRow);
r = await tech.call("POST", `/tasks/${usg.id}/report-ready`, {});
check("A4 report ready only once", r.status === 409, r.data);

// ─── A6: Bookings page can't close a visit in the clinic ──────────────────
{
  // Arrived (status), an X-ray already done from the desk, no bill.
  const p6a = await book("WF Bookings Guard");
  await desk.call("POST", `/visits/${p6a.id}/arrive`);
  await desk.call("POST", `/visits/${p6a.id}/route`, { department: "xray", instructions: "Chest PA" });
  const xr = (await tasksOf(p6a.id)).find((t) => t.department === "xray");
  await tech.call("POST", `/tasks/${xr.id}/start`);
  await tech.call("POST", `/tasks/${xr.id}/done`, { amount: 250 });
  r = await desk.call("PATCH", `/appointments/${p6a.id}/status`, { status: "completed" });
  check("A6 can't complete from Bookings while in the clinic", r.status === 409 && r.data.code === "use_desk", r.data);
  r = await desk.call("PATCH", `/appointments/${p6a.id}/status`, { status: "cancelled" });
  check("A6 can't cancel a visit with work done", r.status === 409 && r.data.code === "has_work", r.data);
}
const listed = (await desk.call("GET", `/appointments?date=${day}`)).data.appointments.find((a) => a.id === p5.id);
check("A6 bookings list says the visit is locked and in the clinic", listed?.locked === 1 && listed.stage === "checkout", listed);
{
  const p6 = await book("WF Cancel Arrived");
  await desk.call("POST", `/visits/${p6.id}/arrive`);
  await desk.call("POST", `/visits/${p6.id}/allocate`, { userId: tech.id });
  r = await desk.call("PATCH", `/appointments/${p6.id}/status`, { status: "cancelled", reason: "left" });
  check("A6 cancel an arrived visit with no work", r.status === 200, r.data);
  const [vt] = await sql(`SELECT status FROM tasks WHERE appointment_id = '${p6.id}' AND kind = 'vitals'`);
  check("A6 its open tasks are cancelled", vt?.status === "cancelled", vt);
}

// ─── A9: desk moves on when the doctor forgot Finish ──────────────────────
{
  const p7 = await book("WF Forgot Finish");
  await toDoctor(p7);
  await docB.call("POST", `/visits/${p7.id}/claim`);
  await docB.call("PUT", `/visits/${p7.id}/prescription`, { diagnosis: "Migraine", medicines: [{ name: "Tab. Naproxen 250 mg", dose: "1-0-1" }] });
  r = await desk.call("POST", `/visits/${p7.id}/doctor-done`);
  check("A9 not while the prescription is unsigned", r.status === 409 && r.data.code === "rx_unsigned", r.data);
  await docB.call("POST", `/visits/${p7.id}/prescription/sign`, { whatsapp: "off" });
  r = await tech.call("POST", `/visits/${p7.id}/doctor-done`);
  check("A9 only the desk can do it", r.status === 403);
  r = await desk.call("POST", `/visits/${p7.id}/doctor-done`);
  check("A9 doctor done → pharmacy (signed prescription has medicines)", r.status === 200 && r.data.next === "pharmacy", r.data);
  const t7 = await tasksOf(p7.id);
  check("A9 pharmacy task opened", t7.some((t) => t.kind === "pharmacy" && t.status === "pending"), t7);

  // A16: no second open referral to the same doctor
  r = await desk.call("POST", `/visits/${p7.id}/route`, { doctorId: docA.id });
  check("A16 route to another doctor", r.status === 200, r.data);
  r = await desk.call("POST", `/visits/${p7.id}/route`, { doctorId: docA.id });
  check("A16 no second open referral to the same doctor", r.status === 409, r.data);
}

// ─── A5: open visits from earlier days ────────────────────────────────────
{
  const p8 = await book("WF Yesterday");
  await desk.call("POST", `/visits/${p8.id}/arrive`);
  const y = new Date(Date.parse(`${today()}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await sql(`UPDATE appointments SET date = '${y}' WHERE id = '${p8.id}'`);
  const stale = (await desk.call("GET", "/board/stale")).data.visits;
  check("A5 earlier day's open visit is listed", stale.some((v) => v.id === p8.id && v.date === y), stale.map((v) => [v.patient_name, v.date]));
  check("A5 closed visits are not", !stale.some((v) => v.id === p4.id));
}

done("workflow");
