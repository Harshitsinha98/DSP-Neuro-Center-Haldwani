#!/usr/bin/env node
/**
 * Prescription pad: BMI under the vitals (height remembered from an earlier visit so BMI
 * can still be worked out) and the "scan to book" QR (link on the document, on/off setting).
 */
import { adminSession, check, done, makeUser, sql, today } from "./smoke-lib.mjs";

await sql("DELETE FROM login_attempts WHERE key LIKE 'login:%'");
const admin = await adminSession();
const desk = await makeUser(admin, { name: "RXP Desk", username: "rxp.desk", phone: "9700007301", role: "staff", staffType: "reception" });
const svc = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
const day = today();
let r;

// ─── Height kept from an earlier measurement ───────────────────────────────
const a = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: day, slot: "17:00", patient: { name: "RXP Patient", phone: "9700007302", age: 40 }, source: "phone", overbook: true })).data.appointment;
// Height and weight taken five days ago, then only the weight today.
await desk.call("POST", `/patients/${a.patient_id}/vitals`, { weightKg: 80, heightCm: 172 });
await sql(`UPDATE vitals SET recorded_at = '${new Date(Date.now() - 5 * 86_400_000).toISOString()}' WHERE patient_id = '${a.patient_id}'`);
await desk.call("POST", `/visits/${a.id}/arrive`);
await desk.call("POST", `/patients/${a.patient_id}/vitals`, { pulse: 80, weightKg: 70 });
await desk.call("POST", `/visits/${a.id}/verify`);
await desk.call("POST", `/visits/${a.id}/send-to-doctor`);
const pad = (await admin.call("GET", `/visits/${a.id}/prescription`)).data;
const v = pad.rx.data.vitals;
check("the last known height is used when today's vitals have none", v.Ht === "172 cm" && v.Wt === "70 kg", v);
check("BMI is worked out from today's weight and that height", v.BMI === "23.7", v);

// Height measured today wins over the old one.
const b = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: day, slot: "17:15", patient: { name: "RXP Patient Two", phone: "9700007303", age: 50 }, source: "phone", overbook: true })).data.appointment;
await desk.call("POST", `/visits/${b.id}/arrive`);
await desk.call("POST", `/patients/${b.patient_id}/vitals`, { weightKg: 60, heightCm: 160 });
await desk.call("POST", `/visits/${b.id}/verify`);
await desk.call("POST", `/visits/${b.id}/send-to-doctor`);
const pad2 = (await admin.call("GET", `/visits/${b.id}/prescription`)).data;
check("height taken today is used", pad2.rx.data.vitals.Ht === "160 cm" && pad2.rx.data.vitals.BMI === "23.4", pad2.rx.data.vitals);

// No height ever recorded: no BMI (and no invented height).
const c = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: day, slot: "17:30", patient: { name: "RXP Patient Three", phone: "9700007304", age: 30 }, source: "phone", overbook: true })).data.appointment;
await desk.call("POST", `/visits/${c.id}/arrive`);
await desk.call("POST", `/patients/${c.patient_id}/vitals`, { pulse: 70, weightKg: 65 });
await desk.call("POST", `/visits/${c.id}/verify`);
await desk.call("POST", `/visits/${c.id}/send-to-doctor`);
const pad3 = (await admin.call("GET", `/visits/${c.id}/prescription`)).data;
check("no height on record: no BMI", pad3.rx.data.vitals.BMI === undefined && pad3.rx.data.vitals.Ht === undefined, pad3.rx.data.vitals);

// ─── Booking QR ────────────────────────────────────────────────────────────
check("the prescription carries the booking page link for the QR", /^https?:\/\/[^/]+\/book\?service=consultation$/.test(pad.rx.bookUrl ?? ""), pad.rx.bookUrl);
r = await admin.call("PUT", `/visits/${a.id}/prescription`, { diagnosis: "RXP test", medicines: [{ name: "Tab. Test 5 mg", dose: "1-0-0" }] });
r = await admin.call("POST", `/visits/${a.id}/prescription/sign`, { whatsapp: "off" });
const signed = (await admin.call("GET", `/prescriptions/${r.data.id}`)).data.rx;
check("a saved prescription has the link too", signed.bookUrl === pad.rx.bookUrl, signed.bookUrl);

const set = (await admin.call("GET", "/settings")).data;
const padSetting = set.rx_pad;
r = await admin.call("PUT", "/settings/rx_pad", { ...padSetting, bookingQr: false });
check("the QR can be switched off in Settings", r.status === 200, r.data);
check("settings give the website address for the preview", /^https?:\/\//.test((await admin.call("GET", "/settings")).data.siteUrl ?? ""));
const off = (await admin.call("GET", `/prescriptions/${signed.id}`)).data.rx;
check("the pad setting is saved with the document", off.pad.bookingQr === false, off.pad);
r = await admin.call("PUT", "/settings/rx_pad", { ...padSetting, bookingQr: true });
check("and switched on again", r.status === 200 && (await admin.call("GET", `/prescriptions/${signed.id}`)).data.rx.pad.bookingQr === true);

done("rxpad");
