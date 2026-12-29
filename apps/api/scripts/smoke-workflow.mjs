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
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--json", "--command", `SELECT manage_token FROM appointments WHERE id = '${q2.id}'`], { encoding: "utf8" });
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
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--json", "--command", `SELECT share_token FROM prescriptions WHERE id = '${rxId}'`], { encoding: "utf8" });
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
r = await desk.call("POST", `/visits/${apptId}/bill`, { items, discount: 90, cash: 1000, upi: 600 });
check("payments must add up to the total", r.status === 422, r.data);
r = await desk.call("POST", `/visits/${apptId}/bill`, { items, discount: 90, cash: 1000, upi: 700 });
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

console.log(failures ? `\n${failures} workflow check(s) failed` : "\nAll workflow checks passed");
process.exit(failures ? 1 : 0);
