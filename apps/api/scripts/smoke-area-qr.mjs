#!/usr/bin/env node
/**
 * QR labels, the simple flow (migration 0021): every medicine gets a STRIP and a
 * BOX code when it is created or imported; labels for medicines and batches
 * (batch-level codes, same codes when opened again); a scan of a strip label adds
 * one strip, a box label one full box; old own codes still scan as strips.
 * Customer look-up for the counter bill (patients and earlier counter customers),
 * a counter sale linked to the patient record.
 */
import { adminSession, check, done, makeUser, sql, today } from "./smoke-lib.mjs";

const admin = await adminSession();
const ph = await makeUser(admin, { name: "QRL Pharmacist", username: "qrl.pharm", phone: "9700008101", role: "staff", staffType: "pharmacy" });
const desk = await makeUser(admin, { name: "QRL Desk", username: "qrl.desk", phone: "9700008102", role: "staff", staffType: "reception" });
const presets = (await admin.call("GET", "/staff")).data.doctorPresets;
const doc = await makeUser(admin, { name: "Dr QRL Verma", username: "qrl.doc", role: "doctor", permissions: presets?.consultant });
const now = today();
const nextYear = `${Number(now.slice(0, 4)) + 1}-${now.slice(5, 7)}`;
const scan = (code) => ph.call("GET", `/pharmacy/scan?code=${encodeURIComponent(code)}`);
const ownRows = (itemId) => sql(`SELECT code, batch_id, pack_kind FROM pharmacy_barcodes WHERE source = 'own' AND item_id = '${itemId}' ORDER BY code`);
let r;

// ─── Codes made with the medicine ─────────────────────────────────────────
r = await ph.call("POST", "/pharmacy/items", { name: "QRL Doxinate Plus", strength: "", form: "tablet", packSize: 10, mrp: 34.88, boxStrips: 5 });
const dox = r.data.id;
check("item: created with strip and box codes", r.status === 201 && /^DK\d{7}$/.test(r.data.codes?.strip) && /^DK\d{7}$/.test(r.data.codes?.box) && r.data.codes.strip !== r.data.codes.box, r.data);
const doxCodes = r.data.codes;
let rows = await ownRows(dox);
check("item: two own rows, strip and box, no batch", rows.length === 2 && rows.some((x) => x.pack_kind === "strip" && x.code === doxCodes.strip && x.batch_id === null) && rows.some((x) => x.pack_kind === "box" && x.code === doxCodes.box), rows);
r = await ph.call("GET", `/pharmacy/items/${dox}`);
check("item: box strips saved and shown", r.data.item?.boxStrips === 5, r.data.item);
r = await ph.call("PUT", `/pharmacy/items/${dox}`, { name: "QRL Doxinate Plus", strength: "", form: "tablet", packSize: 10, mrp: 34.88 });
check("item: editing without boxStrips keeps it", r.status === 200 && (await ph.call("GET", `/pharmacy/items/${dox}`)).data.item?.boxStrips === 5);
r = await ph.call("GET", `/pharmacy/items/${dox}/barcodes`);
check("item barcodes: own strip / box pair returned, no new codes", r.data.own?.strip === doxCodes.strip && r.data.own?.box === doxCodes.box && r.data.barcodes.filter((b) => b.source === "own").length === 2 && r.data.barcodes.every((b) => b.source !== "own" || ["strip", "box"].includes(b.pack_kind)), r.data);

// A medicine from before QR labels (no own codes) gets them the first time it is opened.
const oldId = "itm_qrl_old";
await sql(`INSERT INTO pharmacy_items (id, name, strength, form, pack_size, unit, created_at, updated_at) VALUES ('${oldId}', 'QRL Old Med', '5 mg', 'tablet', 15, 'tab', '${new Date().toISOString()}', '${new Date().toISOString()}')`);
r = await ph.call("GET", `/pharmacy/items/${oldId}/barcodes`);
const oldOwn = r.data.own;
check("lazy: older medicine gets strip + box codes when opened", r.status === 200 && oldOwn?.strip && oldOwn?.box && oldOwn.strip !== oldOwn.box, r.data);
r = await ph.call("GET", `/pharmacy/items/${oldId}/barcodes`);
check("lazy: opening again keeps the same codes", r.data.own?.strip === oldOwn?.strip && (await ownRows(oldId)).length === 2, r.data);

// ─── Scans: strip = one strip, box = pack × box strips ────────────────────
r = await scan(doxCodes.strip);
check("scan strip: 1 strip (pack size), kind strip, no batch", r.data.match === "item" && r.data.item?.id === dox && r.data.packUnits === 10 && r.data.kind === "strip" && r.data.source === "own" && r.data.batch === null, r.data);
r = await scan(doxCodes.box.toLowerCase());
check("scan box: 1 box = 10 × 5 strips = 50 units, kind box", r.data.item?.id === dox && r.data.packUnits === 50 && r.data.kind === "box", r.data);
r = await scan(oldOwn.box);
check("scan box: default 10 strips per box (15 × 10)", r.data.packUnits === 150 && r.data.kind === "box", r.data);

// ─── Import: codes for every medicine, ids returned, box column ───────────
r = await ph.call("POST", "/pharmacy/import", {
  rows: [
    { name: "QRL Import Tab", strength: "10 mg", packSize: 10, boxStrips: 20, mrp: 120 },
    { name: "QRL Import Syrup", form: "syrup", unit: "bottle", packSize: 1, boxStrips: 6 },
    { name: "QRL Doxinate Plus", strength: "", boxStrips: 4 },
  ],
});
const imp = r.data;
check("import: ids of all medicines in file order, created / updated", r.status === 200 && imp.itemIds?.length === 3 && imp.createdIds?.length === 2 && imp.itemIds[2] === dox && imp.updated === 1 && imp.created === 2, imp);
check("import: QR codes ready for each medicine", imp.qrReady === 3, imp);
const [impTab, impSyr] = imp.itemIds;
rows = await sql(`SELECT item_id, COUNT(*) AS n, COUNT(DISTINCT pack_kind) AS kinds FROM pharmacy_barcodes WHERE source = 'own' AND batch_id IS NULL AND item_id IN ('${impTab}', '${impSyr}', '${dox}') GROUP BY item_id`);
check("import: each medicine has exactly one strip and one box code", rows.length === 3 && rows.every((x) => x.n === 2 && x.kinds === 2), rows);
const box = await sql(`SELECT id, box_strips FROM pharmacy_items WHERE id IN ('${impTab}', '${impSyr}', '${dox}')`);
check("import: box column saved (new 20 / 6, existing updated to 4)", box.find((x) => x.id === impTab)?.box_strips === 20 && box.find((x) => x.id === impSyr)?.box_strips === 6 && box.find((x) => x.id === dox)?.box_strips === 4, box);
r = await scan(doxCodes.box);
check("scan box after import: 10 × 4 = 40 units", r.data.packUnits === 40, r.data);

// ─── Labels for medicines (bulk) ──────────────────────────────────────────
r = await desk.call("POST", "/barcodes/labels", { itemIds: [impTab], mode: "item" });
check("labels: reception can't print labels", r.status === 403, r.status);
r = await ph.call("POST", "/barcodes/labels", { itemIds: [impTab, impSyr, dox], mode: "item" });
let L = r.data.labels ?? [];
const lTab = L.find((l) => l.itemId === impTab);
check("labels (items): one medicine label each with strip + box codes", r.status === 200 && L.length === 3 && L.every((l) => l.batchId === null && l.stripCode && l.boxCode && l.stripCode !== l.boxCode && l.code === l.stripCode), L);
check("labels (items): MRP strip ₹120, box ₹2400 (×20), no stock → 1 + 1", lTab?.mrpPack === 120 && lTab?.mrpBox === 2400 && lTab?.boxStrips === 20 && lTab?.suggestedStrips === 1 && lTab?.suggestedBoxes === 1, lTab);
check("labels (items): codes are the medicine's codes", L.find((l) => l.itemId === dox)?.stripCode === doxCodes.strip && L.find((l) => l.itemId === dox)?.boxCode === doxCodes.box, L.find((l) => l.itemId === dox));
r = await ph.call("GET", `/barcodes/labels?items=${dox}`);
check("labels: GET ?items= works for one medicine", r.status === 200 && r.data.labels?.[0]?.stripCode === doxCodes.strip, r.data);
r = await ph.call("POST", "/barcodes/labels", { itemIds: [] });
check("labels: empty selection 422", r.status === 422, r.status);
r = await ph.call("POST", "/barcodes/labels", { itemIds: ["itm_nope"] });
check("labels: unknown medicine 404", r.status === 404, r.status);

// ─── Labels for batches: batch-level codes, idempotent ────────────────────
const sup = (await ph.call("POST", "/pharmacy/suppliers", { name: "QRL Distributors" })).data.id;
r = await ph.call("POST", "/pharmacy/purchases", {
  supplierId: sup,
  invoiceNo: "QRL/1",
  invoiceDate: now,
  lines: [
    { itemId: dox, batch: "DAM2610", expiry: nextYear, packs: 9, ratePack: 20, mrpPack: 34.88, gstRate: 12 },
    { itemId: impTab, batch: "QT-1", expiry: nextYear, packs: 45, ratePack: 60, mrpPack: 120, gstRate: 12 },
  ],
});
check("setup: purchase saved", r.status === 201, r.data);
const purchaseId = r.data.id;
r = await ph.call("GET", `/barcodes/labels?purchase=${purchaseId}`);
L = r.data.labels ?? [];
const bDox = L.find((l) => l.itemId === dox);
const bTab = L.find((l) => l.itemId === impTab);
check("labels (purchase): batch labels with their own strip + box codes", L.length === 2 && bDox?.batchId && bDox.stripCode !== doxCodes.strip && bDox.boxCode !== doxCodes.box && bDox.stripCode !== bDox.boxCode && bDox.batch === "DAM2610" && bDox.expiry === nextYear, L);
check("labels (purchase): copies 9 strips / 2 boxes (×4), 45 strips / 2 boxes (×20)", bDox?.suggestedStrips === 9 && bDox?.suggestedBoxes === 2 && bTab?.suggestedStrips === 45 && bTab?.suggestedBoxes === 2 && bDox?.suggestedCopies === 9, L);
check("labels (purchase): MRP strip ₹34.88, box ₹139.52", bDox?.mrpPack === 34.88 && bDox?.mrpBox === 139.52, bDox);
r = await ph.call("POST", "/barcodes/labels", { itemIds: [dox, impSyr], mode: "batch" });
const again = r.data.labels ?? [];
check("labels (batch mode): same batch codes again, medicine label where no stock", again.length === 2 && again[0].batchId === bDox.batchId && again[0].stripCode === bDox.stripCode && again[0].boxCode === bDox.boxCode && again[1].itemId === impSyr && again[1].batchId === null, again);
r = await ph.call("GET", `/barcodes/labels?batches=${bDox.batchId}`);
check("labels (batches): idempotent, still one strip + one box row for the batch", r.data.labels?.[0]?.stripCode === bDox.stripCode && (await sql(`SELECT COUNT(*) AS n FROM pharmacy_barcodes WHERE source = 'own' AND batch_id = '${bDox.batchId}'`))[0].n === 2, r.data);
const [x1, x2] = await Promise.all([ph.call("POST", "/barcodes/labels", { itemIds: [impSyr, impTab], mode: "batch" }), admin.call("POST", "/barcodes/labels", { itemIds: [impTab], mode: "batch" })]);
check("labels: two people at once get the same codes", x1.data.labels?.find((l) => l.itemId === impTab)?.boxCode === x2.data.labels?.[0]?.boxCode && x2.data.labels?.[0]?.boxCode === bTab.boxCode, [x1.data, x2.data]);

r = await scan(bDox.stripCode);
check("scan batch strip label: that batch, 1 strip", r.data.match === "batch" && r.data.batch?.batch === "DAM2610" && r.data.packUnits === 10 && r.data.kind === "strip", r.data);
r = await scan(bDox.boxCode);
check("scan batch box label: that batch, 1 box (40)", r.data.match === "batch" && r.data.batch?.id === bDox.batchId && r.data.packUnits === 40 && r.data.kind === "box", r.data);

// Old own code from 0020 (pack_kind NULL) still scans as a strip of its batch.
r = await admin.call("POST", `/pharmacy/items/${impSyr}/stock`, { batch: "QS-OLD", expiry: nextYear, qty: 12, mrpPack: 95 });
const qsOld = r.data.batchId;
await sql(`INSERT INTO pharmacy_barcodes (code, item_id, batch_id, pack_units, source, created_at) VALUES ('DK8880001', '${impSyr}', '${qsOld}', 0, 'own', '${new Date().toISOString()}')`);
r = await scan("DK8880001");
check("old own code (no kind): scans as strip (1 bottle) of its batch", r.data.match === "batch" && r.data.batch?.id === qsOld && r.data.packUnits === 1 && r.data.kind === "strip", r.data);
r = await ph.call("GET", `/barcodes/labels?batches=${qsOld}`);
check("old own code: kept as that batch's strip code, a box code added", r.data.labels?.[0]?.stripCode === "DK8880001" && /^DK\d{7}$/.test(r.data.labels[0].boxCode) && r.data.labels[0].mrpBox === 570, r.data);

// ─── Customer look-up for the counter bill ────────────────────────────────
const svc = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
const a = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: now, slot: "17:30", patient: { name: "Qrlpatient Bisht", phone: "9700008150", age: 52, gender: "male" }, source: "phone", overbook: true })).data.appointment;
check("setup: appointment", a?.id, a);
await desk.call("POST", `/visits/${a.id}/arrive`);
await desk.call("POST", `/patients/${a.patient_id}/vitals`, { pulse: 70 });
await desk.call("POST", `/visits/${a.id}/verify`);
await desk.call("POST", `/visits/${a.id}/send-to-doctor`);
await doc.call("POST", `/visits/${a.id}/claim`);
await doc.call("PUT", `/visits/${a.id}/prescription`, { diagnosis: "Neuropathy", medicines: [{ name: "QRL Doxinate Plus", dose: "0-0-1", timing: "", duration: "10 days", itemId: dox }] });
r = await doc.call("POST", `/visits/${a.id}/prescription/sign`, { whatsapp: "off" });
check("setup: prescription signed", r.status === 200 && r.data.number, r.data);
const rxNo = r.data.number;
// An earlier counter customer without a patient record.
r = await ph.call("POST", "/pharmacy/sales", { customerName: "Qrlwalk Negi", customerPhone: "9700008160", payMode: "cash", lines: [{ itemId: dox, qty: 10 }] });
check("setup: counter sale for a walk-in", r.status === 201, r.data);

r = await desk.call("GET", "/pharmacy/customers?q=qrlpat");
check("customers: reception (no pharmacy rights) 403", r.status === 403, r.status);
r = await ph.call("GET", "/pharmacy/customers?q=q");
check("customers: 1 letter gives nothing", r.status === 200 && r.data.patients.length === 0 && r.data.customers.length === 0, r.data);
r = await ph.call("GET", "/pharmacy/customers?q=qrlpat");
const pt = r.data.patients?.[0];
check("customers: patient by name with UID, age, phone, last visit + doctor", r.status === 200 && pt?.id === a.patient_id && /^DSP-/.test(pt.uid) && pt.age === 52 && pt.phone === "9700008150" && pt.lastVisit?.date === now && /QRL Verma/.test(pt.lastVisit?.doctorName ?? ""), r.data);
check("customers: unbilled signed prescription offered", pt?.prescription?.number === rxNo && pt.prescription.appointmentId === a.id && /QRL Verma/.test(pt.prescription.doctorName), pt);
r = await ph.call("GET", "/pharmacy/customers?q=Bisht");
check("customers: by surname (word start)", r.data.patients?.some((p) => p.id === a.patient_id), r.data);
r = await ph.call("GET", "/pharmacy/customers?q=8150");
check("customers: patient by last 4 digits of mobile", r.data.patients?.some((p) => p.id === a.patient_id), r.data);
r = await ph.call("GET", "/pharmacy/customers?q=qrlwalk");
check("customers: earlier counter customer by name", r.data.customers?.some((x) => x.name === "Qrlwalk Negi" && x.phone === "9700008160" && x.bills === 1 && x.lastDate === now) && r.data.patients.length === 0, r.data);
r = await ph.call("GET", "/pharmacy/customers?q=97000081");
check("customers: by phone finds patient and counter customer", r.data.patients?.some((p) => p.id === a.patient_id) && r.data.customers?.some((x) => x.name === "Qrlwalk Negi"), r.data);
await sql(`UPDATE patients SET archived = 1 WHERE id = '${a.patient_id}'`);
r = await ph.call("GET", "/pharmacy/customers?q=qrlpat");
check("customers: archived patients are not offered", r.data.patients?.length === 0, r.data);
await sql(`UPDATE patients SET archived = 0 WHERE id = '${a.patient_id}'`);

// ─── Counter sale linked to the patient ───────────────────────────────────
r = await ph.call("POST", "/pharmacy/sales", { customerName: "Qrlpatient Bisht", patientId: "pat_nope", payMode: "cash", lines: [{ itemId: dox, qty: 10 }] });
check("sale: unknown patientId 422", r.status === 422, r.data);
r = await ph.call("POST", "/pharmacy/sales", { customerName: "Qrlpatient Bisht", customerPhone: "9700008150", patientId: a.patient_id, payMode: "cash", lines: [{ itemId: dox, qty: 10 }] });
const linked = (await sql(`SELECT patient_id, appointment_id FROM pharmacy_sales WHERE id = '${r.data.id}'`))[0];
check("sale: counter bill stored with the patient", r.status === 201 && linked?.patient_id === a.patient_id && linked.appointment_id === null, [r.data, linked]);
r = await ph.call("GET", "/pharmacy/customers?q=qrlpat");
check("customers: prescription still offered (counter bill not for that visit)", r.data.patients?.[0]?.prescription?.number === rxNo, r.data);
const other = (await sql("SELECT id FROM patients WHERE id != '" + a.patient_id + "' AND archived = 0 LIMIT 1"))[0]?.id;
r = await ph.call("POST", "/pharmacy/sales", { appointmentId: a.id, patientId: other ?? "pat_x", customerName: "Qrlpatient Bisht", payMode: "cash", lines: [{ itemId: dox, qty: 10 }] });
check("sale: patientId of another patient than the visit's 422", r.status === 422, r.data);
const d = (await ph.call("GET", `/pharmacy/visits/${a.id}/draft`)).data;
r = await ph.call("POST", "/pharmacy/sales", { appointmentId: a.id, patientId: a.patient_id, customerName: "Qrlpatient Bisht", prescriptionIds: d.prescriptions.map((p) => p.id), payMode: "cash", lines: [{ itemId: dox, qty: 10 }] });
check("sale: medicines from the prescription billed on the visit", r.status === 201, r.data);
r = await ph.call("GET", "/pharmacy/customers?q=qrlpat");
check("customers: billed prescription no longer offered", r.data.patients?.[0] && r.data.patients[0].prescription === null, r.data);

done("qr");
