#!/usr/bin/env node
/**
 * End-to-end check of the in-clinic workflow with four people logged in at once:
 * reception → technician (vitals) → reception verify → doctor → X-ray + pharmacy → checkout.
 * Expects a fresh DB with the admin from smoke.sh (password already changed to Clinic2026pass).
 */
const B = process.env.API ?? "http://localhost:8787/api";
let failures = 0;
const check = (label, cond, extra) => {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.log(`  FAIL ${label}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 500));
  }
};

function session() {
  let cookie = "";
  const call = async (method, path, body, isForm = false) => {
    const res = await fetch(B + path, {
      method,
      headers: { "X-Requested-With": "dsp-portal", Cookie: cookie, ...(body && !isForm ? { "Content-Type": "application/json" } : {}) },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  return {
    call,
    async login(username, password, next = "Clinic2026pass") {
      const r = await call("POST", "/auth/login", { username, password });
      if (r.data.user?.mustChangePassword) await call("POST", "/auth/password", { current: password, next });
      return r;
    },
  };
}

const admin = session();
await admin.login(process.env.ADMIN_USER, "Clinic2026pass");

// Team: a reception desk, a technician and a pharmacist.
const mk = async (name, phone, staffType) => (await admin.call("POST", "/staff", { name, username: name.toLowerCase().replace(/\s+/g, "."), phone, role: "staff", staffType })).data.temporaryPassword;
const recPass = await mk("Desk One", "9800000001", "reception");
const techPass = await mk("Tech One", "9800000002", "technician");
const pharmPass = await mk("Pharma One", "9800000003", "pharmacy");
const desk = session();
const tech = session();
const pharm = session();
await desk.login("desk.one", recPass);
await tech.login("tech.one", techPass);
await pharm.login("pharma.one", pharmPass);
const team = (await desk.call("GET", "/team")).data.team;
const techUser = team.find((u) => u.name === "Tech One");
check("team list shows departments", techUser?.departments.includes("triage") && techUser.departments.includes("xray"), techUser);

// ─── Online OPD fee via Razorpay (mock mode) ─────────────────────────────
{
  const { createHmac } = await import("node:crypto");
  const settings = (await admin.call("GET", "/settings")).data;
  const opd = settings.services.find((x) => x.slug === "consultation");
  await admin.call("PUT", `/settings/services/${opd.id}`, { slug: opd.slug, code: opd.code, category: opd.category, nameEn: opd.name_en, nameHi: opd.name_hi, summaryEn: opd.summary_en, summaryHi: opd.summary_hi, prepEn: opd.prep_en, prepHi: opd.prep_hi, durationMin: opd.duration_min, fee: 700, showFee: false, bookableOnline: true, slotMinutes: null, patientsPerSlot: null, active: true, sortOrder: opd.sort_order });
  await admin.call("PUT", "/settings/display", { showFees: false, onlinePayment: true });
  const cfg = await (await fetch(`${B}/public/config`)).json();
  check("config exposes Razorpay key when enabled", cfg.onlinePayment?.keyId === "rzp_test_mock", cfg.onlinePayment);
  const d = (await (await fetch(`${B}/public/services/consultation/days`)).json()).days.find((x) => x.open && x.free > 0);
  const sl = (await (await fetch(`${B}/public/services/consultation/slots?date=${d.date}`)).json()).sessions.flatMap((x) => x.slots).find((x) => x.available > 0);
  const bk = await (await fetch(`${B}/public/bookings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ service: "consultation", date: d.date, slot: sl.start, name: "Pay Patient", phone: "9822233344", consent: true }) })).json();
  check("booking shows OPD fee due online", bk.booking?.payment?.due === 700, bk.booking?.payment);
  const t = new URL(bk.manageUrl).searchParams.get("t");
  const post = (path, body, headers = {}) => fetch(`${B}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const order = await (await post(`/public/bookings/${bk.booking.code}/pay`, { t })).json();
  check("Razorpay order created", /^order_mock_/.test(order.orderId) && order.amount === 70000, order);
  let v = await post(`/public/bookings/${bk.booking.code}/pay/verify`, { t, orderId: order.orderId, paymentId: "pay_mock_1", signature: "0".repeat(64) });
  check("bad payment signature rejected", v.status === 400);
  const sig = createHmac("sha256", "mock_key_secret").update(`${order.orderId}|pay_mock_1`).digest("hex");
  v = await (await post(`/public/bookings/${bk.booking.code}/pay/verify`, { t, orderId: order.orderId, paymentId: "pay_mock_1", signature: sig })).json();
  check("payment verified, booking confirmed", v.booking?.payment?.paid === 700 && v.booking.status === "confirmed", v.booking);
  const again = await post(`/public/bookings/${bk.booking.code}/pay`, { t });
  check("cannot pay twice", again.status === 409);
  const hook = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_mock_1", order_id: order.orderId, method: "upi" } } } });
  const bad = await fetch(`${B}/razorpay/webhook`, { method: "POST", body: hook, headers: { "X-Razorpay-Signature": "x" } });
  check("Razorpay webhook checks signature", bad.status === 401);
  const good = await fetch(`${B}/razorpay/webhook`, { method: "POST", body: hook, headers: { "X-Razorpay-Signature": createHmac("sha256", "mock_webhook_secret").update(hook).digest("hex") } });
  check("Razorpay webhook accepted (idempotent)", good.status === 200);
  await post(`/public/bookings/${bk.booking.code}/cancel`, { t });
  const coll = (await admin.call("GET", `/reports/collections?date=${d.date}`)).data;
  const pay = coll.payments?.find((x) => x.payment_id === "pay_mock_1");
  check("cancelled paid booking is marked refund due", pay?.status === "refund_due", coll.payments);
  const rf = await admin.call("POST", `/payments/${pay.id}/refund`, {});
  check("admin can refund", rf.status === 200 && /^rfnd_mock_/.test(rf.data.refundId), rf.data);
}

// Walk-in patient today.
const svc = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
const openDay = (await (await fetch(`${B}/public/services/consultation/days`)).json()).days.find((d) => d.open).date;
const plan = (await desk.call("GET", `/appointments/plan?date=${openDay}&service=${svc.id}`)).data;
const today = plan.plan.date;
const slot = plan.plan.sessions.flatMap((s) => s.slots).at(-1)?.start ?? "17:45";
let r = await desk.call("POST", "/appointments", { serviceId: svc.id, date: today, slot, patient: { name: "Flow Patient", phone: "9811122233", age: 50, gender: "male" }, source: "phone", overbook: true });
check("reception books patient", r.status === 201, r.data);
const apptId = r.data.appointment?.id;
const patientId = r.data.appointment?.patient_id;

r = await desk.call("POST", `/visits/${apptId}/send-to-doctor`);
check("cannot send to doctor before vitals", r.status === 409, r.data);
r = await desk.call("POST", `/visits/${apptId}/arrive`);
check("mark arrived", r.status === 200, r.data);
r = await desk.call("POST", `/visits/${apptId}/allocate`, { userId: techUser.id });
check("allocate vitals to technician", r.status === 200, r.data);

let mine = (await tech.call("GET", "/tasks/mine")).data;
const vitalsTask = mine.tasks?.find((t) => t.kind === "vitals" && t.appointment_id === apptId);
check("technician sees the vitals task", Boolean(vitalsTask), mine);
r = await tech.call("POST", `/tasks/${vitalsTask.id}/done`, {});
check("cannot finish vitals without recording them", r.status === 409, r.data);
await tech.call("POST", `/patients/${patientId}/vitals`, { bpSystolic: 128, bpDiastolic: 84, pulse: 76, weightKg: 70, heightCm: 170 });
const fd = new FormData();
fd.append("file", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], "old-mri.pdf", { type: "application/pdf" }));
fd.append("category", "mri_ct");
fd.append("taskId", vitalsTask.id);
r = await tech.call("POST", `/patients/${patientId}/attachments`, fd, true);
check("technician uploads old report", r.status === 201, r.data);
r = await tech.call("POST", `/tasks/${vitalsTask.id}/done`, { note: "BP slightly high" });
check("technician marks vitals done", r.status === 200, r.data);

let board = (await desk.call("GET", `/board?date=${today}`)).data.visits.find((v) => v.id === apptId);
check("board shows stage vitals_done", board?.stage === "vitals_done", board?.stage);
r = await desk.call("POST", `/visits/${apptId}/verify`);
check("reception verifies", r.status === 200, r.data);
r = await desk.call("POST", `/visits/${apptId}/send-to-doctor`);
check("send to doctor unlocked after verify", r.status === 200, r.data);

// Live queue for a second patient booked later today, and the TV screen.
const q2 = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: today, slot, patient: { name: "Queue Two", phone: "9811122244" }, source: "phone", overbook: true })).data.appointment;
const pub = (await (await fetch(`${B}/public/bookings/${q2.code}/queue?t=bad-token-12345`)).json());
check("queue needs the private link", pub.error !== undefined, pub);
{
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--persist-to", process.env.SMOKE_STATE ?? ".wrangler/state", "--json", "--command", `SELECT manage_token FROM appointments WHERE id = '${q2.id}'`], { encoding: "utf8" });
  const tok = JSON.parse(out)[0].results[0].manage_token;
  const qq = (await (await fetch(`${B}/public/bookings/${q2.code}/queue?t=${tok}`)).json()).queue;
  if (qq?.today) check("patient sees queue position and time", qq.state === "waiting" && qq.ahead >= 0 && /^\d\d:\d\d$/.test(qq.expectedAt) && qq.nowServing.length === 1, qq);
  else check("queue says not today for future bookings", qq?.today === false, qq);
}
const tvNo = await fetch(`${B}/public/tv?k=nope`);
check("TV needs a key", tvNo.status === 403);
const tvKey = (await admin.call("POST", "/settings/tv")).data.key;
const tv = await (await fetch(`${B}/public/tv?k=${tvKey}`)).json();
check("TV shows token with doctor, no names", tv.now?.length === 1 && /^OPD-/.test(tv.now[0].token) && !JSON.stringify(tv).includes("Flow Patient"), tv);

// Doctor calls the assistant.
r = await admin.call("POST", "/buzz", { preset: "come", appointmentId: apptId });
check("doctor buzzes reception", r.status === 200, r.data);
check("doctor does not hear own buzz", ((await admin.call("GET", "/live")).data.buzzes ?? []).length === 0);
let live = (await desk.call("GET", "/live")).data;
check("reception sees the buzz", live.buzzes?.length === 1, live);
check("technician does not get reception buzz", ((await tech.call("GET", "/live")).data.buzzes ?? []).length === 0);
await desk.call("POST", `/buzz/${live.buzzes[0].id}/ack`);
check("buzz cleared after acknowledge", ((await desk.call("GET", "/live")).data.buzzes ?? []).length === 0);
const st = (await admin.call("GET", "/buzz/status")).data.last;
check("doctor sees who answered", st?.acked_name === "Desk One", st);

r = await desk.call("POST", `/buzz`, { preset: "come" });
check("staff cannot buzz", r.status === 403);

// ─── Digital prescription ─────────────────────────────────────────────────
let rxDraft = (await admin.call("GET", `/visits/${apptId}/prescription`)).data;
check("prescription pad pre-fills vitals and letterhead", rxDraft.rx?.status === "new" && rxDraft.rx.data.vitals?.BP === "128/84" && rxDraft.rx.pad?.regNo, rxDraft.rx);
r = await desk.call("PUT", `/visits/${apptId}/prescription`, { medicines: [] });
check("staff cannot write prescriptions", r.status === 403);
const rxBody = {
  complaints: "Low back pain radiating to left leg, 3 weeks",
  diagnosis: "Lumbar radiculopathy L5",
  vitals: rxDraft.rx.data.vitals,
  medicines: [
    { name: "Tab. Pregabalin 75 mg", dose: "0-0-1", timing: "After food", duration: "15 days", instructions: "" },
    { name: "Tab. Methylcobalamin 1500 mcg", dose: "1-0-0", timing: "After food", duration: "1 month", instructions: "" },
  ],
  investigations: [{ name: "X-ray LS spine AP/Lat", department: "xray" }, { name: "MRI LS spine (outside)", department: null }],
  advice: "Avoid forward bending. Hot fomentation.",
  followupDate: null,
  pharmacy: true,
};
r = await admin.call("PUT", `/visits/${apptId}/prescription`, rxBody);
check("doctor saves prescription draft", r.status === 200 && r.data.status === "draft", r.data);
r = await admin.call("POST", `/visits/${apptId}/prescription/sign`, { sendWhatsApp: true, printAtReception: true });
check("doctor signs prescription", r.status === 200 && /^RX\/\d\d-\d\d\/0001$/.test(r.data.number), r.data);
const rxId = r.data.id;
check("WhatsApp send reports why it was skipped", typeof r.data.whatsapp === "string", r.data);
live = (await desk.call("GET", "/live")).data;
check("reception gets a print job", live.prints?.some((p) => p.prescription_id === rxId), live.prints);
await desk.call("POST", `/print-jobs/${live.prints[0].id}/done`);
check("print job cleared", ((await desk.call("GET", "/live")).data.prints ?? []).length === 0);
const rxView = (await desk.call("GET", `/prescriptions/${rxId}`)).data.rx;
check("staff can view signed prescription", rxView?.data.medicines.length === 2 && rxView.number, rxView);
const sugg = (await admin.call("GET", "/prescriptions/medicines?q=prega")).data.medicines;
check("medicine suggestions from past prescriptions", sugg?.[0]?.name === "Tab. Pregabalin 75 mg" && sugg[0].dose === "0-0-1", sugg);
{
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--persist-to", process.env.SMOKE_STATE ?? ".wrangler/state", "--json", "--command", `SELECT share_token FROM prescriptions WHERE id = '${rxId}'`], { encoding: "utf8" });
  const tok = JSON.parse(out)[0].results[0].share_token;
  const pub = await (await fetch(`${B}/public/prescriptions/${rxId}?t=${tok}`)).json();
  check("patient link shows prescription without phone", pub.rx?.number && pub.rx.patient.phone === undefined && pub.rx.data.medicines.length === 2, pub);
  const pubBad = await fetch(`${B}/public/prescriptions/${rxId}?t=wrong-token-123456`);
  check("wrong prescription link rejected", pubBad.status === 404);
}
const prof0 = (await admin.call("GET", `/patients/${patientId}`)).data;
check("visit record carries prescription text", prof0.visits.some((v) => v.prescription?.includes("Pregabalin")) && prof0.prescriptions?.length === 1, prof0.visits);

r = await admin.call("POST", `/visits/${apptId}/finish`, {
  orders: [{ department: "xray", instructions: "LS spine AP/Lat" }, { department: "pharmacy" }],
  noteForReception: "Follow-up after 2 weeks with X-ray",
  followupDate: null,
  returnToDoctor: true,
});
check("doctor sends patient to X-ray and pharmacy", r.status === 200 && r.data.next === "tests", r.data);

mine = (await pharm.call("GET", "/tasks/mine")).data;
check("pharmacy waits until tests are done", !mine.tasks.some((t) => t.appointment_id === apptId), mine.tasks);
mine = (await tech.call("GET", "/tasks/mine")).data;
const xray = mine.tasks.find((t) => t.department === "xray" && t.appointment_id === apptId);
check("technician sees X-ray task", Boolean(xray) && xray.instructions === "LS spine AP/Lat", mine.tasks);
r = await pharm.call("POST", `/tasks/${xray.id}/start`);
check("pharmacist cannot take X-ray task", r.status === 403, r.data);
await tech.call("POST", `/tasks/${xray.id}/start`);
r = await tech.call("POST", `/tasks/${xray.id}/done`, { note: "Report handed to patient", amount: 450 });
check("X-ray done", r.status === 200, r.data);

board = (await desk.call("GET", `/board?date=${today}`)).data.visits.find((v) => v.id === apptId);
check("patient goes back to doctor after tests", board?.stage === "review", board?.stage);
check("doctor's note reaches reception", board.tasks.some((t) => t.kind === "note" && t.status === "pending"), board.tasks);
await desk.call("POST", `/visits/${apptId}/send-to-doctor`);
r = await admin.call("POST", `/visits/${apptId}/finish`, { orders: [], returnToDoctor: false });
check("doctor finishes review", r.status === 200 && r.data.next === "pharmacy", r.data);

mine = (await pharm.call("GET", "/tasks/mine")).data;
const pharmTask = mine.tasks.find((t) => t.appointment_id === apptId && t.kind === "pharmacy");
check("pharmacy task opens", pharmTask?.status === "pending", mine.tasks);
check("pharmacy task links the digital prescription", pharmTask?.rx_id === rxId, pharmTask);
r = await pharm.call("POST", `/tasks/${pharmTask.id}/done`, {});
check("pharmacy needs bill amount", r.status === 422, r.data);
r = await pharm.call("POST", `/tasks/${pharmTask.id}/done`, { amount: 640 });
check("pharmacy done with amount", r.status === 200, r.data);

board = (await desk.call("GET", `/board?date=${today}`)).data.visits.find((v) => v.id === apptId);
check("patient at checkout", board?.stage === "checkout", board?.stage);
const draft = (await desk.call("GET", `/visits/${apptId}/bill-draft`)).data;
check("bill draft has consultation, X-ray and pharmacy", draft.items?.length === 3 && draft.items.some((i) => i.amount === 450) && draft.items.some((i) => i.amount === 640), draft);
const items = draft.items.map((i, n) => (n === 0 ? { ...i, amount: 700 } : i));
// Lines from the visit are locked: changing one needs a reason; a discount needs a reason; UPI needs its UTR.
const billExtras = { adjustments: [{ key: draft.items[0].key, newAmount: 700, reason: "Extended consultation" }], discountReason: "Staff family", payRef: "UTR412345678901" };
r = await desk.call("POST", `/visits/${apptId}/bill`, { items, discount: 90, cash: 1000, upi: 600, ...billExtras });
check("payments must add up to the total", r.status === 422, r.data);
r = await desk.call("POST", `/visits/${apptId}/bill`, { items, discount: 90, cash: 1000, upi: 700, ...billExtras });
check("bill created and visit completed", r.status === 201 && /^DSP\/\d\d-\d\d\/0001$/.test(r.data.number), r.data);
const billId = r.data.id;
r = await desk.call("POST", `/visits/${apptId}/bill`, { items, cash: 1790 });
check("second bill for the same visit rejected", r.status === 409);
const coll = (await admin.call("GET", `/reports/collections?date=${new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)}`)).data;
check("collections report totals", coll.totals?.total === 1700 && coll.totals.cash === 1000 && coll.totals.upi === 700 && coll.totals.discount === 90, coll.totals);
const bill = (await desk.call("GET", `/bills/${billId}`)).data.bill;
check("receipt loads", bill?.total === 1700 && bill.items.length === 3, bill);
const prof = (await admin.call("GET", `/patients/${patientId}`)).data;
check("record has vitals, report, tasks and bill", prof.vitals.length === 1 && prof.attachments.length === 1 && prof.tasks.some((t) => t.amount === 640) && prof.appointments[0].status === "completed", { v: prof.vitals.length, a: prof.attachments.length, t: prof.tasks });

check("X-ray charge saved", prof.tasks.some((t) => t.department === "xray" && t.amount === 450), prof.tasks);
const docTasks = (await admin.call("GET", "/tasks/mine")).data;
check("department tasks do not go to doctor/admin", docTasks.tasks.length === 0, docTasks);
const rep = (await admin.call("GET", "/reports/summary")).data;
check("reports include department charges", rep.charges?.some((c) => c.department === "pharmacy" && c.total === 640), rep.charges);

let physio;
// ─── Second doctor: referral, own prescription, fee, record access, WhatsApp timing ──
{
  const { execFileSync } = await import("node:child_process");
  const sql = (q) => JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--persist-to", process.env.SMOKE_STATE ?? ".wrangler/state", "--json", "--command", q], { encoding: "utf8" }))[0].results;
  const mkDoc = await admin.call("POST", "/staff", {
    name: "Dr Physio Sharma", username: "dr.physio", role: "doctor",
    doctor: { specialityEn: "Physiotherapy", degreesEn: "BPT, MPT", regNo: "UKPC 123", feeMode: "extra", fee: 300, recordAccess: { scope: "assigned", hide: ["billing", "contact"] } },
  });
  check("admin creates a second doctor", mkDoc.status === 201, mkDoc.data);
  physio = session();
  await physio.login("dr.physio", mkDoc.data.temporaryPassword);
  const physioId = mkDoc.data.id;
  const me = (await physio.call("GET", "/auth/me")).data.user;
  check("visiting doctor gets limited rights", me.permissions.includes("records.clinical") && !me.permissions.includes("settings.manage") && !me.permissions.includes("staff.manage"), me.permissions);
  r = await physio.call("PUT", "/settings/display", { showFees: true });
  check("visiting doctor cannot open settings", r.status === 403);
  const docs = (await desk.call("GET", "/doctors")).data.doctors;
  check("doctor list has both doctors", docs.length >= 2 && docs[0].isPrimary && docs.some((d) => d.id === physioId && d.fee === 300), docs);

  // New patient through to the primary doctor.
  const p3 = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: today, slot, patient: { name: "Refer Patient", phone: "9811122255", age: 40 }, source: "phone", overbook: true })).data.appointment;
  sql(`UPDATE patients SET whatsapp_opt_in = 1 WHERE id = '${p3.patient_id}'`);
  await desk.call("POST", `/visits/${p3.id}/arrive`);
  await admin.call("POST", `/patients/${p3.patient_id}/vitals`, { pulse: 72 });
  await desk.call("POST", `/visits/${p3.id}/verify`);
  await desk.call("POST", `/visits/${p3.id}/send-to-doctor`);
  r = await physio.call("GET", `/patients/${p3.patient_id}`);
  check("restricted doctor cannot open a patient not sent to them", r.status === 403, r.data);
  let pb = (await physio.call("GET", `/board?date=${today}`)).data.visits;
  check("visiting doctor's board is empty before referral", pb.length === 0, pb.map((v) => v.patient_name));

  await admin.call("PUT", `/visits/${p3.id}/prescription`, { diagnosis: "Lumbar spondylosis", medicines: [{ name: "Tab. Etoricoxib 90 mg", dose: "1-0-0", timing: "After food", duration: "7 days" }] });
  r = await admin.call("POST", `/visits/${p3.id}/prescription/sign`, { whatsapp: "auto" });
  check("primary doctor signs; WhatsApp waits while patient is in the cabin", r.status === 200 && r.data.whatsapp === "waiting", r.data);
  r = await admin.call("POST", `/visits/${p3.id}/finish`, { orders: [{ department: "pharmacy" }], consults: [{ doctorId: physioId, note: "IFT + core exercises" }] });
  check("primary doctor refers to physio", r.status === 200 && r.data.next === "tests" && r.data.whatsapp === null, r.data);

  pb = (await physio.call("GET", `/board?date=${today}`)).data.visits;
  const ref = pb.find((v) => v.id === p3.id)?.tasks.find((t) => t.kind === "consult");
  check("referral reaches the physio doctor's queue", ref && ref.assigned_to === physioId && ref.instructions === "IFT + core exercises", pb);
  const pt = (await pharm.call("GET", "/tasks/mine")).data.tasks.find((t) => t.appointment_id === p3.id);
  check("pharmacy waits until the referral is done", !pt, pt);
  const prof3 = (await physio.call("GET", `/patients/${p3.patient_id}`)).data;
  check("hidden sections are hidden (contact, billing)", prof3.patient.phone === null && prof3.bills.length === 0 && prof3.hidden.includes("contact"), prof3.patient);
  check("referred doctor sees the referring doctor's prescription", prof3.prescriptions.length === 1, prof3.prescriptions);
  r = await physio.call("POST", `/consults/${ref.id}/start`);
  check("physio calls the patient in (reception buzzed)", r.status === 200, r.data);
  const live = (await desk.call("GET", "/live")).data;
  check("reception gets 'send patient to Dr Physio' buzz", live.buzzes.some((b) => b.message.includes("Dr Physio Sharma")), live.buzzes);
  const pad = (await physio.call("GET", `/visits/${p3.id}/prescription`)).data;
  check("physio gets their own pad with their letterhead", pad.rx.status === "new" && pad.rx.pad.doctorNameEn === "Dr Physio Sharma" && pad.rx.pad.regNo === "UKPC 123" && pad.sameVisit.length === 1, pad.rx.pad);
  await physio.call("PUT", `/visits/${p3.id}/prescription`, { advice: "IFT 10 sessions, core strengthening", medicines: [] });
  r = await physio.call("POST", `/visits/${p3.id}/prescription/sign`, { whatsapp: "auto" });
  check("physio signs own prescription (separate number)", r.status === 200 && /^RX\/\d\d-\d\d\/0003$/.test(r.data.number), r.data);
  r = await physio.call("POST", `/consults/${ref.id}/finish`, {});
  check("physio finishes; fee 300 added; WhatsApp goes once all doctors are done", r.status === 200 && r.data.fee === 300 && r.data.next === "pharmacy" && r.data.whatsapp, r.data);
  const n = sql(`SELECT status, last_error FROM notifications WHERE kind = 'prescription_ready' AND appointment_id = '${p3.id}'`);
  check("one WhatsApp row for the visit", n.length === 1, n);
  const sent = sql(`SELECT COUNT(*) AS n FROM prescriptions WHERE appointment_id = '${p3.id}' AND wa_sent_version = version`)[0].n;
  check("both prescriptions marked as sent", sent === 2, sent);
  const pt2 = (await pharm.call("GET", "/tasks/mine")).data.tasks.find((t) => t.appointment_id === p3.id);
  check("pharmacy sees both prescriptions", pt2 && pt2.rx_ids.split(",").length === 2, pt2);
  await pharm.call("POST", `/tasks/${pt2.id}/start`);
  await pharm.call("POST", `/tasks/${pt2.id}/done`, { amount: 120 });
  const d3 = (await desk.call("GET", `/visits/${p3.id}/bill-draft`)).data;
  check("bill has OPD + Dr Physio fee + medicines", d3.items.some((i) => i.label.includes("Dr Physio Sharma") && i.amount === 300) && d3.items.some((i) => i.amount === 120), d3.items);

  // Editing after sending sends the updated link again.
  await physio.call("PUT", `/visits/${p3.id}/prescription`, { advice: "IFT 12 sessions", medicines: [] });
  const st = (await desk.call("GET", `/board?date=${today}`)).data.visits.find((v) => v.id === p3.id);
  check("desk sees the unsigned edit", st.rx_drafts === 1, st);
  r = await physio.call("POST", `/visits/${p3.id}/prescription/sign`, { whatsapp: "auto" });
  check("re-signed after sending goes out again", r.status === 200 && r.data.whatsapp && r.data.whatsapp !== "waiting" && r.data.number.endsWith("0003"), r.data);
  const share = (await desk.call("GET", `/visits/${p3.id}/prescriptions/share`)).data;
  check("manual WhatsApp share link for reception", share.waUrl?.startsWith("https://wa.me/91"), share);
  const tok = sql(`SELECT id, share_token FROM prescriptions WHERE appointment_id = '${p3.id}' ORDER BY signed_at DESC LIMIT 1`)[0];
  const pub = await (await fetch(`${B}/public/prescriptions/${tok.id}?t=${tok.share_token}`)).json();
  check("patient link shows both doctors' prescriptions", pub.others?.length === 1, pub.others?.length);
  // Physio is restricted to assigned patients: the first flow patient stays hidden.
  r = await physio.call("GET", `/patients/${patientId}`);
  check("other patients stay hidden from the restricted doctor", r.status === 403);
}

// ─── Pharmacy: stock in, bill from prescription (FEFO, GST), return, reports ──
{
  const ph = pharm;
  const nextYear = `${Number(today.slice(0, 4)) + 1}-${today.slice(5, 7)}`;
  const twoYears = `${Number(today.slice(0, 4)) + 2}-${today.slice(5, 7)}`;
  r = await ph.call("POST", "/pharmacy/suppliers", { name: "Kumaon Pharma Distributors", gstin: "05ABCDE1234F1Z5", phone: "9811100000" });
  check("pharmacist adds a supplier", r.status === 201, r.data);
  const supId = r.data.id;
  r = await ph.call("POST", "/pharmacy/items", { name: "Pregaba 75", generic: "Pregabalin 75 mg", strength: "75 mg", form: "capsule", packSize: 10, hsn: "30049099", gstRate: 12, schedule: "H1", reorderLevel: 20 });
  check("medicine added to the list", r.status === 201, r.data);
  const pregaba = r.data.id;
  const etor = (await ph.call("POST", "/pharmacy/items", { name: "Etoshine 90", generic: "Etoricoxib 90 mg", strength: "90 mg", form: "tablet", packSize: 10, gstRate: 12, reorderLevel: 10 })).data.id;
  r = await ph.call("POST", "/pharmacy/items", { name: "Pregaba 75", strength: "75 mg" });
  check("duplicate medicine rejected", r.status === 409);
  r = await ph.call("POST", "/pharmacy/purchases", {
    supplierId: supId, invoiceNo: "KPD/1001", invoiceDate: today,
    lines: [
      { itemId: pregaba, batch: "PG-LATE", expiry: twoYears, packs: 2, ratePack: 80, mrpPack: 150, gstRate: 12 },
      { itemId: pregaba, batch: "PG-SOON", expiry: nextYear, packs: 1, freePacks: 1, ratePack: 80, mrpPack: 150, gstRate: 12 },
      { itemId: etor, batch: "ET1", expiry: nextYear, packs: 1, ratePack: 60, mrpPack: 110, gstRate: 12 },
    ],
  });
  check("purchase entry adds stock", r.status === 201 && r.data.total === 336, r.data);
  r = await ph.call("POST", "/pharmacy/purchases", { supplierId: supId, invoiceNo: "KPD/1001", invoiceDate: today, lines: [{ itemId: etor, batch: "X", expiry: nextYear, packs: 1, ratePack: 1, mrpPack: 2, gstRate: 12 }] });
  check("same supplier invoice can't be entered twice", r.status === 409);
  const items = (await ph.call("GET", "/pharmacy/items")).data.items;
  check("stock in units (packs + free goods)", items.find((i) => i.id === pregaba)?.stock === 40 && items.find((i) => i.id === etor)?.stock === 10, items);
  const docSearch = (await admin.call("GET", "/pharmacy/items/search?q=pregab")).data.items;
  check("doctor's search finds medicine by salt with stock", docSearch[0]?.id === pregaba && docSearch[0].stock === 40, docSearch);

  // A visit whose prescription uses the stock list.
  const p4 = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: today, slot, patient: { name: "Pharmacy Patient", phone: "9811122266", age: 45 }, source: "phone", overbook: true })).data.appointment;
  await desk.call("POST", `/visits/${p4.id}/arrive`);
  await admin.call("POST", `/patients/${p4.patient_id}/vitals`, { pulse: 70 });
  await desk.call("POST", `/visits/${p4.id}/verify`);
  await desk.call("POST", `/visits/${p4.id}/send-to-doctor`);
  await admin.call("PUT", `/visits/${p4.id}/prescription`, { diagnosis: "Neuropathic pain", medicines: [
    { name: "Pregaba 75 75 mg", dose: "0-0-1", timing: "After food", duration: "15 days", itemId: pregaba },
    { name: "Tab. Etoricoxib 90 mg", dose: "1-0-0", timing: "After food", duration: "5 days" },
    { name: "Syp. Not In Stock", dose: "", timing: "", duration: "" },
  ] });
  await admin.call("POST", `/visits/${p4.id}/prescription/sign`, { whatsapp: "off" });
  await admin.call("POST", `/visits/${p4.id}/finish`, { orders: [{ department: "pharmacy" }] });
  const pd = (await ph.call("GET", `/pharmacy/visits/${p4.id}/draft`)).data;
  const lp = pd.lines.find((l) => l.item?.id === pregaba);
  const le = pd.lines.find((l) => l.item?.id === etor);
  check("bill draft from prescription: quantities worked out", lp?.qty === 15 && le?.qty === 5 && pd.lines.some((l) => !l.item), pd.lines.map((l) => [l.medicine.name, l.item?.name, l.qty]));
  r = await ph.call("POST", "/pharmacy/sales", { appointmentId: p4.id, taskId: pd.task.id, customerName: pd.patient.name, prescriptionIds: pd.prescriptions.map((x) => x.id), doctorName: pd.doctorName, payMode: "checkout", lines: [{ itemId: pregaba, qty: 15 }, { itemId: etor, qty: 5, discountPct: 10 }] });
  check("GST bill created", r.status === 201 && /^PH\/\d\d-\d\d\/0001$/.test(r.data.number) && r.data.total === 275, r.data);
  const saleId = r.data.id;
  const sale = (await ph.call("GET", `/pharmacy/sales/${saleId}`)).data;
  const pregLines = sale.lines.filter((l) => l.item_id === pregaba);
  check("first-expiring batch used first (FEFO)", pregLines.length === 1 && pregLines[0].batch === "PG-SOON" && pregLines[0].qty === 15, pregLines.map((l) => [l.batch, l.qty]));
  const tax = sale.lines.reduce((s2, l) => s2 + l.cgst + l.sgst, 0);
  // The seeded store has no GSTIN, so it bills as unregistered: no tax split (GST maths is in smoke-area-pharmacy).
  check("GST inside MRP: taxable + CGST + SGST = amount (no GSTIN → no tax)", Math.abs(sale.sale.taxable + sale.sale.cgst + sale.sale.sgst - sale.lines.reduce((s2, l) => s2 + l.amount, 0)) < 0.02 && sale.sale.tax_mode === "unregistered" && tax === 0, sale.sale);
  const stockAfter = (await ph.call("GET", "/pharmacy/items")).data.items.find((i) => i.id === pregaba).stock;
  check("stock goes down after the sale", stockAfter === 25, stockAfter);
  const bd = (await desk.call("GET", `/visits/${p4.id}/bill-draft`)).data;
  check("medicines bill goes to checkout with bill number", bd.items.some((i) => i.amount === 275 && i.label.includes("PH/")), bd.items);
  const v4 = (await desk.call("GET", `/board?date=${today}`)).data.visits.find((v) => v.id === p4.id);
  check("visit moves to checkout after pharmacy bill", v4.stage === "checkout", v4.stage);

  r = await ph.call("POST", `/pharmacy/sales/${saleId}/return`, { lines: [{ lineId: sale.lines.find((l) => l.item_id === etor).id, qty: 2 }], reason: "Patient has some at home" });
  check("return makes a credit note and lowers the visit charge", r.status === 201 && /^CN\//.test(r.data.number) && r.data.refund === "bill", r.data);
  const bd2 = (await desk.call("GET", `/visits/${p4.id}/bill-draft`)).data;
  check("checkout amount reduced after return", bd2.items.some((i) => i.amount === 275 - Math.round(r.data.total)), bd2.items);
  const etStock = (await ph.call("GET", "/pharmacy/items")).data.items.find((i) => i.id === etor).stock;
  check("returned stock is back", etStock === 7, etStock);

  r = await ph.call("POST", "/pharmacy/sales", { customerName: "Walk-in Customer", customerPhone: "9800012345", payMode: "cash", lines: [{ itemId: etor, qty: 50 }] });
  check("can't sell more than stock", r.status === 409, r.data);
  r = await ph.call("POST", "/pharmacy/sales", { customerName: "Walk-in Customer", customerPhone: "9800012345", payMode: "cash", lines: [{ itemId: pregaba, qty: 10 }] });
  check("H1 medicine needs doctor's name", r.status === 422, r.data);
  r = await ph.call("POST", "/pharmacy/sales", { customerName: "Walk-in Customer", customerPhone: "9800012345", doctorName: "Dr Outside", payMode: "cash", lines: [{ itemId: pregaba, qty: 10 }] });
  check("counter sale paid in cash", r.status === 201 && r.data.total === 150, r.data);
  const share = (await ph.call("GET", `/pharmacy/sales/${r.data.id}/share`)).data;
  check("bill can be sent on WhatsApp", share.waUrl?.startsWith("https://wa.me/919800012345"), share);
  const tokRow = JSON.parse((await import("node:child_process")).execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--persist-to", process.env.SMOKE_STATE ?? ".wrangler/state", "--json", "--command", `SELECT share_token FROM pharmacy_sales WHERE id = '${r.data.id}'`], { encoding: "utf8" }))[0].results[0];
  const pubBill = await (await fetch(`${B}/public/pharmacy/bills/${r.data.id}?t=${tokRow.share_token}`)).json();
  check("patient's bill link works; sale split across batches when one runs out", pubBill.sale?.number && pubBill.lines.length === 2 && pubBill.lines.some((l) => l.batch === "PG-SOON" && l.qty === 5) && pubBill.sale.share_token === undefined, pubBill.lines);

  const reorder = (await ph.call("GET", "/pharmacy/reports/reorder")).data.items;
  check("order list shows Pregaba (15 left, reorder at 20)", reorder.some((i) => i.id === pregaba && i.packs >= 1), reorder);
  r = await ph.call("POST", "/pharmacy/orders", { supplierId: supId, lines: reorder.map((i) => ({ itemId: i.id, name: i.name, packs: i.packs })) });
  check("purchase order from the order list", r.status === 201 && /^PO\//.test(r.data.number), r.data);
  const poShare = (await ph.call("GET", `/pharmacy/orders/${r.data.id}/share`)).data;
  check("purchase order can go to the supplier on WhatsApp", poShare.text.includes("Pregaba 75") && poShare.waUrl.includes("wa.me/919811100000"), poShare);
  const exp = (await ph.call("GET", "/pharmacy/reports/expiry?days=400")).data.batches;
  check("near-expiry report lists the batches", exp.some((b) => b.batch === "ET1"), exp);
  const gst = (await ph.call("GET", "/pharmacy/reports/gst")).data;
  check("GST report HSN-wise with credit note deducted", gst.rows.some((x) => x.hsn === "30049099") && gst.totals.taxable > 0 && gst.rows.some((x) => x.cnTaxable > 0), gst.rows);
  const h1 = (await ph.call("GET", "/pharmacy/reports/h1")).data.rows;
  check("Schedule H1 register", h1.length >= 2 && h1.every((x) => x.doctor_name), h1);
  const salesRep = (await ph.call("GET", "/pharmacy/reports/sales")).data;
  check("sales report", salesRep.totals.gross === 425 && salesRep.totals.returns > 0, salesRep.totals);
  r = await desk.call("GET", "/pharmacy/items");
  check("reception can't open pharmacy stock", r.status === 403);
}

// ─── Suggestions and saved prescription sets ──────────────────────────────
{
  const meds = (await admin.call("GET", "/prescriptions/medicines?q=prega")).data.medicines;
  check("medicine suggestions: own history first, then stock with quantity", meds[0]?.source === "mine" && meds.some((m) => m.source === "stock" && m.stock > 0), meds.map((m) => [m.name, m.source, m.stock]));
  const common = (await admin.call("GET", "/prescriptions/medicines?q=levetir")).data.medicines;
  check("starter list when nothing written before", common.some((m) => m.source === "common" && m.name.includes("Levetiracetam") && m.dose === ""), common);
  const ph1 = (await admin.call("GET", "/prescriptions/phrases?field=diagnosis&q=neur")).data;
  check("diagnosis suggestions from own past prescriptions", ph1.phrases.some((p) => p.source === "mine" && p.text === "Neuropathic pain"), ph1);
  const ph2 = (await admin.call("GET", "/prescriptions/phrases?field=examination&q=SLR")).data.phrases;
  check("examination starter phrases", ph2.some((p) => p.text.startsWith("SLR positive")), ph2);
  r = await admin.call("POST", "/prescriptions/templates", { name: "Neuropathic pain", data: { diagnosis: "Neuropathic pain", complaints: "should not be kept", medicines: [{ name: "Tab. Pregabalin 75 mg", dose: "0-0-1", timing: "After food", duration: "1 month" }], advice: "Foot care" } });
  check("save prescription set", r.status === 201, r.data);
  const ph3 = (await admin.call("GET", "/prescriptions/phrases?field=diagnosis&q=neuro")).data;
  check("set offered when typing the diagnosis", ph3.templates.some((t) => t.name === "Neuropathic pain"), ph3.templates);
  const used = (await admin.call("POST", `/prescriptions/templates/${r.data.id}/use`)).data;
  check("set keeps treatment, not the patient's notes", used.data.medicines.length === 1 && used.data.complaints === "", used.data);
  r = await physio.call("GET", "/prescriptions/templates");
  check("sets are per doctor", r.status === 200 && r.data.templates.length === 0, r.data);
}

// ─── Razorpay keys from the admin panel; bookings survive a missing counter ──
{
  const { execFileSync } = await import("node:child_process");
  let rz = (await admin.call("GET", "/settings/razorpay")).data;
  check("payment keys read (from worker secrets in tests)", rz.source === "env" && rz.hasSecret, rz);
  r = await admin.call("PUT", "/settings/razorpay", { keyId: "bad", keySecret: "x" });
  check("wrong Key ID format rejected", r.status === 422, r.data);
  r = await admin.call("PUT", "/settings/razorpay", { keyId: "rzp_test_Abc123XyZ456", keySecret: "mock_key_secret", webhookSecret: "mock_webhook_secret" });
  check("admin saves test keys", r.status === 200 && r.data.mode === "test", r.data);
  rz = (await admin.call("GET", "/settings/razorpay")).data;
  check("keys now come from settings, secret never returned", rz.source === "settings" && rz.keyId === "rzp_test_Abc123XyZ456" && rz.keySecret === undefined && rz.hasWebhookSecret, rz);
  const cfg = await (await fetch(`${B}/public/config`)).json();
  check("website gets the saved Key ID", !cfg.onlinePayment || cfg.onlinePayment.keyId === "rzp_test_Abc123XyZ456", cfg.onlinePayment);
  r = await physio.call("GET", "/settings/razorpay");
  check("only the admin sees payment keys", r.status === 403);
  execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--command", "DELETE FROM counters WHERE name = 'patient_uid'"], { encoding: "utf8" });
  const days = (await (await fetch(`${B}/public/services/consultation/days`)).json()).days.filter((d) => d.open && d.free > 0);
  const d = days[1] ?? days[0];
  const sl = (await (await fetch(`${B}/public/services/consultation/slots?date=${d.date}`)).json()).sessions.flatMap((x) => x.slots).filter((x) => x.available > 0).at(-1);
  const bk = await fetch(`${B}/public/bookings`, { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.9.9.9" }, body: JSON.stringify({ service: "consultation", date: d.date, slot: sl.start, name: "Counter Gone", phone: "9822299911", consent: true }) });
  check("booking works even if the patient number counter was cleared", bk.status === 201, await bk.text());
}

// ─── General OPD reaches every doctor with full rights, not only the primary ──
{
  const presets = (await admin.call("GET", "/staff")).data.doctorPresets;
  const mk = await admin.call("POST", "/staff", { name: "Dr Second Account", username: "dr.second", role: "doctor", permissions: presets.consultant });
  const second = session();
  await second.login("dr.second", mk.data.temporaryPassword);
  const pv = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: today, slot, patient: { name: "Pool Patient", phone: "9811122277" }, source: "phone", overbook: true })).data.appointment;
  await desk.call("POST", `/visits/${pv.id}/arrive`);
  await admin.call("POST", `/patients/${pv.patient_id}/vitals`, { pulse: 70 });
  await desk.call("POST", `/visits/${pv.id}/verify`);
  await desk.call("POST", `/visits/${pv.id}/send-to-doctor`);
  const mineB = (await second.call("GET", `/board?date=${today}&mine=1`)).data.visits;
  const v = mineB.find((x) => x.id === pv.id);
  check("a second full-rights doctor sees the general OPD patient sent in", v?.stage === "with_doctor" && v.assigned_doctor_id === null, mineB.map((x) => x.patient_name));
  const visitingB = (await physio.call("GET", `/board?date=${today}`)).data.visits;
  check("a visiting doctor does not get general OPD patients", !visitingB.some((x) => x.id === pv.id));
  await second.call("PUT", `/visits/${pv.id}/prescription`, { diagnosis: "Test", medicines: [{ name: "Tab. Test 1 mg" }] });
  r = await second.call("POST", `/visits/${pv.id}/prescription/sign`, { whatsapp: "off" });
  check("second doctor signs", r.status === 200, r.data);
  r = await second.call("POST", `/visits/${pv.id}/finish`, { orders: [] });
  check("second doctor finishes; visit is now theirs", r.status === 200, r.data);
  const after = (await desk.call("GET", `/board?date=${today}`)).data.visits.find((x) => x.id === pv.id);
  check("finished visit is recorded under the doctor who saw the patient", after.assigned_doctor_id === mk.data.id, after.assigned_doctor_id);
}

// ─── The IT admin is not a doctor; the clinic's main doctor is its own account ──
{
  const meA = (await admin.call("GET", "/auth/me")).data.user;
  check("admin account is not a doctor (no queue, no letterhead)", meA.role === "admin" && meA.isDoctor === false, meA);
  const docs = (await desk.call("GET", "/doctors")).data.doctors;
  check("clinic's main doctor is the separate doctor account", docs[0]?.isPrimary && docs[0].name === "Smoke Clinic Doctor" && !docs.some((d) => d.name === "Smoke Admin"), docs);
  const second = (await admin.call("GET", "/staff")).data.users.find((u) => u.username === "dr.second");
  r = await admin.call("PATCH", `/staff/${second.id}`, { doctor: { ...second.doctor, isPrimary: true } });
  const docs2 = (await desk.call("GET", "/doctors")).data.doctors;
  check("admin can make another doctor the main doctor", r.status === 200 && docs2.filter((d) => d.isPrimary).length === 1 && docs2[0].id === second.id, docs2);
}

// ─── Doctors and the admin can correct any prescription later ─────────────
{
  const { execFileSync } = await import("node:child_process");
  const row = JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--persist-to", process.env.SMOKE_STATE ?? ".wrangler/state", "--json", "--command", "SELECT r.id, r.appointment_id, r.number, u.username FROM prescriptions r JOIN users u ON u.id = r.doctor_id WHERE u.username = 'dr.physio' AND r.status = 'final' LIMIT 1"], { encoding: "utf8" }))[0].results[0];
  const q = `?rx=${row.id}`;
  r = await desk.call("GET", `/visits/${row.appointment_id}/prescription${q}`);
  check("staff cannot open another doctor's prescription for editing", r.status === 403);
  const cur = (await admin.call("GET", `/visits/${row.appointment_id}/prescription${q}`)).data;
  check("admin opens the physio's prescription", cur.rx?.id === row.id, cur.rx?.id);
  r = await admin.call("PUT", `/visits/${row.appointment_id}/prescription${q}`, { ...cur.rx.data, advice: "IFT 12 sessions (corrected)" });
  check("admin edits another doctor's prescription", r.status === 200 && r.data.id === row.id, r.data);
  r = await admin.call("POST", `/visits/${row.appointment_id}/prescription/sign${q}`, { whatsapp: "off" });
  check("re-signed with the same number", r.status === 200 && r.data.number === row.number, r.data);
  const doc = (await admin.call("GET", `/prescriptions/${row.id}`)).data.rx;
  check("prescription keeps its doctor and shows who amended it", doc.doctorName === "Dr Physio Sharma" && doc.editedByName === "Smoke Admin" && doc.data.advice.includes("corrected"), { d: doc.doctorName, e: doc.editedByName });
  const sec = (await admin.call("GET", "/staff")).data.users.find((u) => u.username === "dr.second");
  await admin.call("PATCH", `/staff/${sec.id}`, { doctor: { ...sec.doctor, recordAccess: { scope: "all", hide: ["history"] } } });
  const s2 = session();
  const rp = (await admin.call("POST", `/staff/${sec.id}/reset-password`)).data.temporaryPassword;
  await s2.login("dr.second", rp);
  r = await s2.call("PUT", `/visits/${row.appointment_id}/prescription${q}`, { advice: "x" });
  check("a doctor who can't see others' prescriptions can't edit them", r.status === 403, r.data);
}

// ─── New prescription from the patient file (admin writes for a doctor) ───
{
  const docs = (await desk.call("GET", "/doctors")).data.doctors;
  const main = docs.find((d) => d.isPrimary);
  const pw = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: today, slot, patient: { name: "File Rx Patient", phone: "9811122288" }, source: "walk_in", overbook: true })).data.appointment;
  const pad = (await admin.call("GET", `/visits/${pw.id}/prescription?as=${main.id}`)).data;
  check("admin's new pad uses the chosen doctor's letterhead", pad.rx.status === "new" && pad.rx.doctorName === main.name, pad.rx.doctorName);
  r = await admin.call("PUT", `/visits/${pw.id}/prescription?as=${main.id}`, { diagnosis: "Written from file", medicines: [{ name: "Tab. Test 2 mg" }] });
  check("admin creates the prescription in the doctor's name", r.status === 200, r.data);
  r = await admin.call("POST", `/visits/${pw.id}/prescription/sign?as=${main.id}`, { whatsapp: "off" });
  const doc = (await admin.call("GET", `/prescriptions/${r.data.id}`)).data.rx;
  check("signed: doctor's name on it, admin recorded as writer", doc.doctorName === main.name && doc.editedByName === "Smoke Admin", { d: doc.doctorName, e: doc.editedByName });
  r = await physio.call("PUT", `/visits/${pw.id}/prescription?as=${main.id}`, { advice: "x" });
  check("a doctor can't write in another doctor's name", r.status === 403, r.data);
  r = await physio.call("PUT", `/visits/${pw.id}/prescription`, { advice: "Physio own note" });
  check("a doctor limited to their own patients can't write for a patient not sent to them", r.status === 403, r.data);
}

// ─── Test list, per-test amounts, Lotus Diagnostic bill, QR payments ──────
{
  const { execFileSync } = await import("node:child_process");
  const sql = (q) => JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--persist-to", process.env.SMOKE_STATE ?? ".wrangler/state", "--json", "--command", q], { encoding: "utf8" }))[0].results;
  let t = (await admin.call("GET", "/tests/search?q=knee xray")).data.tests;
  check("test search: words in any order", t[0]?.name === "X-ray Both Knee AP/Lat", t.map((x) => x.name));
  t = (await admin.call("GET", "/tests/search?q=mri ls")).data.tests;
  const mriLs = t.find((x) => x.name === "MRI LS Spine");
  check("MRI comes with its rate", mriLs?.rate === 6500 && mriLs.department === "mri", mriLs);
  const cats = (await admin.call("GET", "/tests/search?category=ct")).data.tests;
  check("CT list by category, SI joints both kinds", cats.some((x) => x.name === "NCCT SI Joints") && cats.some((x) => x.name === "CECT SI Joints"), cats.length);
  const ecg = (await admin.call("GET", "/tests/search?q=ecg")).data.tests[0];
  check("ECG goes to the Lotus lab", ecg?.department === "pathology", ecg);
  const wrist = (await admin.call("GET", "/tests/search?q=wrist")).data.tests.find((x) => x.category === "xray");
  const cbc = (await admin.call("GET", "/tests/search?q=cbc")).data.tests[0];
  const b12 = (await admin.call("GET", "/tests/search?q=b12")).data.tests[0];

  // Payments: clinic UPI ID and Razorpay QR switched on.
  r = await admin.call("PUT", "/settings/payments", { upiId: "dspneuro@okhdfcbank", upiName: "DSP Neuro Center", razorpayQr: true });
  check("payment settings saved", r.status === 200, r.data);
  r = await admin.call("PUT", "/settings/payments", { upiId: "not a upi", upiName: "X", razorpayQr: false });
  check("bad UPI ID rejected", r.status === 422);

  const pv = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: today, slot, patient: { name: "Lotus Patient", phone: "9811122299", age: 35 }, source: "phone", overbook: true })).data.appointment;
  await desk.call("POST", `/visits/${pv.id}/arrive`);
  await admin.call("POST", `/patients/${pv.patient_id}/vitals`, { pulse: 72, weightKg: 70, heightCm: 175 });
  await desk.call("POST", `/visits/${pv.id}/verify`);
  await desk.call("POST", `/visits/${pv.id}/send-to-doctor`);
  const pad = (await admin.call("GET", `/visits/${pv.id}/prescription`)).data;
  check("BMI on the pad from height and weight", pad.rx.data.vitals.BMI === "22.9" && pad.rx.data.vitals.Ht === "175 cm", pad.rx.data.vitals);
  const inv = [
    { name: mriLs.name, department: "mri", testId: mriLs.id },
    { name: wrist.name, department: "xray", testId: wrist.id, side: "Rt" },
    { name: cbc.name, department: "pathology", testId: cbc.id },
    { name: b12.name, department: "pathology", testId: b12.id },
  ];
  await admin.call("PUT", `/visits/${pv.id}/prescription`, { diagnosis: "Lumbar radiculopathy", history: "Known case of hypertension", medicationHistory: "On antihypertensives", allergies: "No known drug allergy", personalHistory: "Non-smoker, no alcohol", investigations: inv, medicines: [{ name: "Tab. Pregabalin 75 mg", dose: "0-0-1" }] });
  await admin.call("POST", `/visits/${pv.id}/prescription/sign`, { whatsapp: "off" });
  const byDept = (d) => inv.filter((i) => i.department === d).map((i) => ({ testId: i.testId, name: i.name, side: i.side }));
  r = await admin.call("POST", `/visits/${pv.id}/finish`, { orders: ["mri", "xray", "pathology"].map((d) => ({ department: d, items: byDept(d) })) });
  check("doctor sends tests to MRI, X-ray and lab", r.status === 200 && r.data.next === "tests", r.data);
  const techTasks = (await tech.call("GET", "/tasks/mine")).data.tasks.filter((x) => x.appointment_id === pv.id);
  check("technician gets the MRI and X-ray tasks (new departments)", techTasks.some((x) => x.department === "mri") && techTasks.some((x) => x.department === "xray"), techTasks.map((x) => x.department));
  const mriTask = techTasks.find((x) => x.department === "mri");
  const mriItems = JSON.parse(mriTask.items);
  check("MRI task item has the rate filled in", mriItems[0].amount === 6500, mriItems);
  await tech.call("POST", `/tasks/${mriTask.id}/start`);
  r = await tech.call("POST", `/tasks/${mriTask.id}/done`, { items: [...mriItems, { testId: "tst_mri_contrast_add_on", name: "MRI Contrast (add-on)", amount: 2000 }] });
  check("technician adds contrast; task amount = sum", r.status === 200, r.data);
  const xr = techTasks.find((x) => x.department === "xray");
  await tech.call("POST", `/tasks/${xr.id}/start`);
  r = await tech.call("POST", `/tasks/${xr.id}/done`, { items: JSON.parse(xr.items) });
  check("amount required for every test", r.status === 422, r.data);
  r = await tech.call("POST", `/tasks/${xr.id}/done`, { items: JSON.parse(xr.items).map((i) => ({ ...i, amount: 350 })) });
  check("X-ray done with amount", r.status === 200, r.data);
  const sug = (await admin.call("GET", "/tests/search?q=wrist")).data.tests.find((x) => x.id === wrist.id);
  check("amount remembered as the next suggestion", sug.suggested === 350 && sug.rate === null, sug);
  const labTask = (await desk.call("GET", `/board?date=${today}`)).data.visits.find((v) => v.id === pv.id).tasks.find((x) => x.department === "pathology");
  sql(`UPDATE users SET departments = '["pathology"]' WHERE username = 'tech.one'`);
  await tech.call("POST", `/tasks/${labTask.id}/start`);
  r = await tech.call("POST", `/tasks/${labTask.id}/done`, { items: JSON.parse(labTask.items).map((i, n) => ({ ...i, amount: n ? 900 : 300 })) });
  check("lab done", r.status === 200, r.data);
  // Physiotherapy done on the same visit is the clinic's, not Lotus Diagnostic's.
  sql(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, status, amount, created_by, created_at, updated_at, done_at) VALUES ('tsk_smoke_physio', '${pv.id}', '${pv.patient_id}', 'test', 'physio', 'Physiotherapy', 'done', 300, (SELECT id FROM users LIMIT 1), '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`);
  const draft = (await desk.call("GET", `/visits/${pv.id}/bill-draft`)).data;
  check("physiotherapy stays on the clinic bill, not Lotus", draft.items.some((i) => i.label === "Physiotherapy" && i.source === "procedure"), draft.items.filter((i) => i.source !== "test"));
  check("bill has one line per test with side", draft.items.some((i) => i.label === "X-ray Wrist AP/Lat (Rt)" && i.amount === 350 && i.source === "test") && draft.items.filter((i) => i.source === "test").length === 5, draft.items);
  const total = draft.items.reduce((s2, i) => s2 + i.amount, 0);

  // Reception: own UPI QR for the whole bill.
  r = await desk.call("POST", "/collect", { purpose: "visit", refId: pv.id, amount: total, method: "upi_own", note: "Bill Lotus Patient" });
  check("UPI QR with the exact amount", r.status === 201 && r.data.upiUrl.startsWith("upi://pay?pa=dspneuro%40okhdfcbank") && r.data.upiUrl.includes(`am=${total}.00`), r.data);
  const col = r.data.id;
  r = await desk.call("POST", `/visits/${pv.id}/bill`, { items: draft.items, upi: total, collectId: col });
  check("bill can't use an unconfirmed QR", r.status === 409, r.data);
  r = await desk.call("POST", `/collect/${col}/confirm`, { utr: "452187" });
  check("reception confirms UPI received", r.status === 200, r.data);
  r = await desk.call("POST", `/visits/${pv.id}/bill`, { items: draft.items, upi: total, collectId: col });
  check("bill saved with the QR payment and a Lotus Diagnostic invoice", r.status === 201 && /^LD\/\d\d-\d\d\/\d{4}$/.test(r.data.labNumber ?? ""), r.data);
  const li = (await desk.call("GET", `/lab-invoices/${r.data.labInvoiceId}`)).data;
  check("Lotus invoice lists only the tests, GST 0% (bill of supply)", li.invoice.lines.length === 5 && li.invoice.total === 10050 && li.invoice.cgst === 0 && li.store.name === "Lotus Diagnostic", li.invoice);
  const bl = (await desk.call("GET", `/bills/${r.data.id}`)).data;
  check("visit bill notes the UPI QR and links the Lotus invoice", bl.bill.pay_ref.startsWith("UPI QR") && bl.labInvoice?.number === r.data.labNumber, bl.bill.pay_ref);
  const sh = (await desk.call("GET", `/lab-invoices/${r.data.labInvoiceId}/share`)).data;
  const tok = sql(`SELECT share_token FROM lab_invoices WHERE id = '${r.data.labInvoiceId}'`)[0].share_token;
  const pub = await (await fetch(`${B}/public/lab-bills/${r.data.labInvoiceId}?t=${tok}`)).json();
  check("Lotus invoice on WhatsApp link", sh.waUrl.includes("wa.me/91") && pub.invoice?.number === r.data.labNumber && pub.invoice.patient_phone === undefined, pub.invoice?.number);
  const rep = (await admin.call("GET", "/reports/lab")).data;
  check("Lotus Diagnostic report", rep.totals.total >= 10050, rep.totals);

  // Pharmacy: Razorpay QR (mock confirms at once).
  const quote = (await pharm.call("POST", "/pharmacy/sales/quote", { customerName: "QR Customer", payMode: "upi", lines: [{ itemId: (await pharm.call("GET", "/pharmacy/items")).data.items.find((i) => i.name === "Etoshine 90").id, qty: 2 }] })).data;
  r = await pharm.call("POST", "/collect", { purpose: "pharmacy", amount: quote.total, method: "razorpay_qr", note: "Pharmacy" });
  check("Razorpay QR made for the pharmacy bill", r.status === 201 && r.data.imageUrl, r.data);
  const pc = r.data.id;
  r = await desk.call("GET", `/collect/${pc}`);
  check("reception can't see pharmacy payments", r.status === 403);
  r = await pharm.call("GET", `/collect/${pc}`);
  check("Razorpay QR shows as paid", r.data.status === "paid" && r.data.paymentId, r.data);
  const etor = (await pharm.call("GET", "/pharmacy/items")).data.items.find((i) => i.name === "Etoshine 90").id;
  r = await pharm.call("POST", "/pharmacy/sales", { customerName: "QR Customer", payMode: "upi", collectId: pc, lines: [{ itemId: etor, qty: 3 }] });
  check("QR amount must match the bill", r.status === 409, r.data);
  r = await pharm.call("POST", "/pharmacy/sales", { customerName: "QR Customer", payMode: "upi", collectId: pc, lines: [{ itemId: etor, qty: 2 }] });
  check("pharmacy bill saved with Razorpay QR", r.status === 201, r.data);
  r = await pharm.call("POST", "/pharmacy/sales", { customerName: "QR Customer", payMode: "upi", collectId: pc, lines: [{ itemId: etor, qty: 2 }] });
  check("a QR payment can't be used twice", r.status === 409, r.data);
}

console.log(failures ? `\n${failures} workflow check(s) failed` : "\nAll workflow checks passed");
process.exit(failures ? 1 : 0);
