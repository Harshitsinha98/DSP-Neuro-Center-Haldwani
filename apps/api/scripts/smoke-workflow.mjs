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
    async login(phone, password, next = "Clinic2026pass") {
      const r = await call("POST", "/auth/login", { phone, password });
      if (r.data.user?.mustChangePassword) await call("POST", "/auth/password", { current: password, next });
      return r;
    },
  };
}

const admin = session();
await admin.login(process.env.ADMIN_PHONE, "Clinic2026pass");

// Team: a reception desk, a technician and a pharmacist.
const mk = async (name, phone, staffType) => (await admin.call("POST", "/staff", { name, phone, role: "staff", staffType })).data.temporaryPassword;
const recPass = await mk("Desk One", "9800000001", "reception");
const techPass = await mk("Tech One", "9800000002", "technician");
const pharmPass = await mk("Pharma One", "9800000003", "pharmacy");
const desk = session();
const tech = session();
const pharm = session();
await desk.login("9800000001", recPass);
await tech.login("9800000002", techPass);
await pharm.login("9800000003", pharmPass);
const team = (await desk.call("GET", "/team")).data.team;
const techUser = team.find((u) => u.name === "Tech One");
check("team list shows departments", techUser?.departments.includes("triage") && techUser.departments.includes("xray"), techUser);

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
