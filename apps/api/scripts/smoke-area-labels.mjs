#!/usr/bin/env node
/**
 * Barcode stickers and "phone as scanner" (routes/barcodes.ts): own DK codes made
 * once per batch (purchase or batch list), store name and suggested copies, company
 * barcodes listed; pairing by QR id or 6-digit code, relay in order, who may read
 * and post, rate limit, expiry (410) and the daily clean-up.
 */
import { B, adminSession, check, done, makeUser, sql, today } from "./smoke-lib.mjs";

const ROOT = B.replace(/\/api$/, "");
// All smoke logins come from one address ("local", 30 per 15 min): start and end with a clean count
// so this file's logins don't lock out the areas that run after it.
const clearLoginLimit = () => sql("DELETE FROM login_attempts WHERE key LIKE 'login:ip:%'");
await clearLoginLimit();
const cron = () => fetch(`${ROOT}/cdn-cgi/handler/scheduled`).then((r) => r.status);
const admin = await adminSession();
const ph = await makeUser(admin, { name: "LBL Pharmacist", username: "lbl.pharm", phone: "9700006101", role: "staff", staffType: "pharmacy" });
const ph2 = await makeUser(admin, { name: "LBL Pharmacist Two", username: "lbl.pharm2", phone: "9700006103", role: "staff", staffType: "pharmacy" });
const desk = await makeUser(admin, { name: "LBL Desk", username: "lbl.desk", phone: "9700006102", role: "staff", staffType: "reception" });
const now = today();
const nextYear = `${Number(now.slice(0, 4)) + 1}-${now.slice(5, 7)}`;
let r;

// ─── Own codes from a purchase ─────────────────────────────────────────────
const sup = (await ph.call("POST", "/pharmacy/suppliers", { name: "LBL Distributors", phone: "9700006199" })).data.id;
const mk = async (b) => (await ph.call("POST", "/pharmacy/items", { form: "tablet", gstRate: 12, ...b })).data.id;
const tab = await mk({ name: "LBL Tab", strength: "75 mg", packSize: 10, hsn: "30049011" });
const syr = await mk({ name: "LBL Syrup", form: "syrup", packSize: 1, unit: "bottle", hsn: "30049012" });
r = await ph.call("POST", "/pharmacy/purchases", {
  supplierId: sup,
  invoiceNo: "LBL/1",
  invoiceDate: now,
  lines: [
    { itemId: tab, batch: "LT-1", expiry: nextYear, packs: 3, freePacks: 1, ratePack: 50, mrpPack: 85, gstRate: 12 },
    { itemId: syr, batch: "LS-1", expiry: nextYear, packs: 2, ratePack: 60, mrpPack: 110, gstRate: 12 },
  ],
});
check("setup: purchase saved", r.status === 201, r.data);
const purchaseId = r.data.id;

r = await desk.call("GET", `/barcodes/labels?purchase=${purchaseId}`);
check("labels: non-pharmacy user gets 403", r.status === 403, r.data);
const counterBefore = (await sql("SELECT value FROM counters WHERE name = 'barcode_own'"))[0]?.value ?? 0;
const first = await ph.call("GET", `/barcodes/labels?purchase=${purchaseId}`);
const L = first.data.labels ?? [];
check("labels: one label per batch", first.status === 200 && L.length === 2, first.data);
check("labels: codes look like DK0000123", L.every((l) => /^DK\d{7}$/.test(l.code)), L.map((l) => l.code));
const nums = L.map((l) => Number(l.code.slice(2)));
check("labels: numbers follow the counter", nums[0] === counterBefore + 1 && nums[1] === counterBefore + 2, { nums, counterBefore });
const lt = L.find((l) => l.batch === "LT-1");
const ls = L.find((l) => l.batch === "LS-1");
check("labels: store name from pharmacy settings", typeof first.data.store?.name === "string" && first.data.store.name.length > 1, first.data.store);
check("labels: suggested copies = packs bought incl. free (3+1)", lt?.suggestedCopies === 4 && ls?.suggestedCopies === 2, L);
check("labels: MRP per pack and per unit", lt?.mrpPack === 85 && lt?.mrpUnit === 8.5 && ls?.mrpPack === 110 && lt?.packSize === 10 && lt?.strength === "75 mg", lt);
const again = await ph.call("GET", `/barcodes/labels?purchase=${purchaseId}`);
check("labels: opening again gives the same codes", JSON.stringify(again.data.labels?.map((l) => l.code)) === JSON.stringify(L.map((l) => l.code)), again.data);
// Since 0021 each batch has a strip code (`code`) and a box code.
const rows = await sql(`SELECT code, batch_id, item_id, source, pack_units, pack_kind FROM pharmacy_barcodes WHERE source = 'own' AND batch_id IN ('${lt?.batchId}', '${ls?.batchId}')`);
check("labels: stored once per batch and kind as own codes", rows.length === 4 && rows.every((x) => x.pack_units === 0) && rows.find((x) => x.batch_id === lt?.batchId && x.pack_kind === "strip")?.code === lt?.code && rows.find((x) => x.batch_id === lt?.batchId && x.pack_kind === "box")?.code === lt?.boxCode, rows);

// Batches param, a new batch, company barcode listed, parallel opens make one code.
r = await admin.call("POST", `/pharmacy/items/${syr}/stock`, { batch: "LS-2", expiry: nextYear, qty: 7, mrpPack: 110 });
check("setup: opening stock batch", r.status === 201 || r.status === 200, r.data);
const ls2 = (await sql(`SELECT id FROM pharmacy_batches WHERE item_id = '${syr}' AND batch = 'LS-2'`))[0]?.id;
await sql(`INSERT INTO pharmacy_barcodes (code, item_id, batch_id, pack_units, source, created_at) VALUES ('08901234567890', '${syr}', NULL, 0, 'mfr', '${new Date().toISOString()}')`);
const [p1, p2] = await Promise.all([ph.call("GET", `/barcodes/labels?batches=${ls2},${lt.batchId}`), ph2.call("GET", `/barcodes/labels?batches=${ls2}`)]);
const b1 = p1.data.labels ?? [];
check("labels: batches param keeps the order asked", p1.status === 200 && b1.length === 2 && b1[0].batchId === ls2 && b1[1].code === lt.code, p1.data);
check("labels: two staff opening at once get one code for the batch", p2.data.labels?.[0]?.code === b1[0]?.code && Number(b1[0].code.slice(2)) > nums[1], { a: b1[0]?.code, b: p2.data.labels?.[0]?.code });
const own2 = await sql(`SELECT COUNT(*) AS n, COUNT(DISTINCT pack_kind) AS kinds FROM pharmacy_barcodes WHERE source = 'own' AND batch_id = '${ls2}'`);
check("labels: still one strip and one box code row for that batch", own2[0].n === 2 && own2[0].kinds === 2, own2);
check("labels: stock batch copies = packs in stock (7 bottles)", b1[0]?.suggestedCopies === 7, b1[0]);
check("labels: company barcode of the item is listed", b1[0]?.mfrCodes?.some((m) => m.code === "08901234567890"), b1[0]);
r = await ph.call("GET", "/barcodes/labels?batches=nope");
check("labels: unknown batch 404", r.status === 404, r.data);
r = await ph.call("GET", "/barcodes/labels");
check("labels: nothing chosen 422", r.status === 422, r.data);
r = await ph.call("GET", "/barcodes/labels?purchase=nope");
check("labels: unknown purchase 404", r.status === 404, r.data);

// ─── Phone as scanner ──────────────────────────────────────────────────────
r = await desk.call("POST", "/barcodes/pairs", {});
check("pairs: non-pharmacy user can't open a pairing", r.status === 403, r.data);
const pair = await ph.call("POST", "/barcodes/pairs", { label: "Pharmacy counter" });
const pid = pair.data.id;
check("pairs: created with id, 6-digit code and 12 h expiry", pair.status === 201 && /^\d{6}-[\w-]{16,}$/.test(pid) && /^\d{6}$/.test(pair.data.shortCode) && Math.abs(new Date(pair.data.expiresAt) - Date.now() - 12 * 3600_000) < 120_000, pair.data);
r = await ph.call("GET", `/barcodes/pairs/${pid}`);
check("pairs: status waiting until the phone joins", r.status === 200 && r.data.status === "waiting" && r.data.phoneSeenAt === null, r.data);
r = await desk.call("POST", "/barcodes/pairs/join", { shortCode: pair.data.shortCode });
check("join: non-pharmacy user on the phone is refused", r.status === 403, r.data);
r = await ph.call("POST", "/barcodes/pairs/join", { shortCode: pair.data.shortCode });
check("join: by 6-digit code gives the pairing id", r.status === 200 && r.data.id === pid && r.data.label === "Pharmacy counter", r.data);
r = await ph.call("POST", "/barcodes/pairs/join", { id: pid });
check("join: by QR id works too", r.status === 200 && r.data.id === pid, r.data);
r = await ph.call("POST", "/barcodes/pairs/join", { shortCode: "000000" === pair.data.shortCode ? "000001" : "000000" });
check("join: wrong code 404", r.status === 404, r.data);
r = await ph.call("GET", `/barcodes/pairs/${pid}`);
check("pairs: connected once the phone joined", r.data.status === "connected" && r.data.phoneSeenAt, r.data);

const sent = [];
for (const code of ["8901030865275", lt.code, "]d2010890103086527517271231\u001d10AB12"]) {
  r = await ph.call("POST", `/barcodes/relay/${pid}`, { code });
  sent.push(r);
}
check("relay: same user posts from the phone", sent.every((x) => x.status === 201 && x.data.seq > 0), sent.map((x) => x.data));
check("relay: seq increases", sent[0].data.seq < sent[1].data.seq && sent[1].data.seq < sent[2].data.seq);
r = await ph2.call("POST", `/barcodes/relay/${pid}`, { code: "DK0000001" });
check("relay: another pharmacy user's phone may post", r.status === 201, r.data);
r = await desk.call("POST", `/barcodes/relay/${pid}`, { code: "X" });
check("relay: non-pharmacy user can't post", r.status === 403, r.data);
r = await ph.call("POST", `/barcodes/relay/${pid}`, { code: "x".repeat(501) });
check("relay: code over 500 characters refused", r.status === 422, r.data);
r = await ph.call("GET", `/barcodes/relay/${pid}?after=0`);
check("poll: codes in scan order with raw text kept", r.status === 200 && r.data.codes.length === 4 && r.data.codes[0].code === "8901030865275" && r.data.codes[1].code === lt.code && r.data.codes[2].code.includes("\u001d") && r.data.codes[3].code === "DK0000001", r.data);
r = await ph.call("GET", `/barcodes/relay/${pid}?after=${sent[1].data.seq}`);
check("poll: after=<seq> returns only newer codes", r.data.codes?.length === 2 && r.data.codes[0].seq === sent[2].data.seq && r.data.phoneSeenAt, r.data);
r = await ph2.call("GET", `/barcodes/relay/${pid}?after=0`);
check("poll: only the computer that opened it can read", r.status === 404, r.data);
r = await desk.call("GET", `/barcodes/relay/${pid}?after=0`);
check("poll: non-pharmacy user can't read", r.status === 404 || r.status === 403, r.data);
r = await ph.call("GET", `/barcodes/pairs/${pid}`);
check("pairs: scan count", r.data.scans === 4, r.data);

// Rate limit: a stuck loop on the phone is stopped (~10 a second).
const burst = await Promise.all(Array.from({ length: 16 }, (_, i) => ph.call("POST", `/barcodes/relay/${pid}`, { code: `B${i}` })));
check("relay: about 10 a second at most (429 after)", burst.some((x) => x.status === 429) && burst.filter((x) => x.status === 201).length >= 5, burst.map((x) => x.status));

// Disconnect
const pairB = (await ph.call("POST", "/barcodes/pairs", {})).data;
check("pairs: another pairing gets a different code", pairB.shortCode !== pair.data.shortCode || pairB.id !== pid, pairB);
r = await ph2.call("DELETE", `/barcodes/pairs/${pairB.id}`);
r = await ph.call("GET", `/barcodes/pairs/${pairB.id}`);
check("pairs: someone else can't end my pairing", r.status === 200, r.data);
r = await ph.call("DELETE", `/barcodes/pairs/${pairB.id}`);
check("pairs: disconnect", r.status === 200);
r = await ph.call("POST", `/barcodes/relay/${pairB.id}`, { code: "8901030865275" });
check("relay: after disconnect the phone gets 404", r.status === 404, r.data);

// Expiry → 410, then the daily clean-up removes it.
const old = new Date(Date.now() - 3600_000).toISOString();
await sql(`UPDATE scan_pairs SET expires_at = '${old}' WHERE id = '${pid}'`);
r = await ph.call("GET", `/barcodes/relay/${pid}?after=0`);
check("expired: poll 410", r.status === 410, r.data);
r = await ph.call("POST", `/barcodes/relay/${pid}`, { code: "8901030865275" });
check("expired: relay post 410", r.status === 410, r.data);
r = await ph.call("POST", "/barcodes/pairs/join", { shortCode: pair.data.shortCode });
check("expired: join 410", r.status === 410, r.data);
const live = (await ph.call("POST", "/barcodes/pairs", {})).data;
await sql("DELETE FROM settings WHERE key = 'retention_last_run'");
check("cleanup: cron triggered", (await cron()) === 200);
await new Promise((res) => setTimeout(res, 1500));
const left = await sql(`SELECT (SELECT COUNT(*) FROM scan_pairs WHERE id = '${pid}') AS pairs, (SELECT COUNT(*) FROM scan_relay WHERE pair_id = '${pid}') AS relay, (SELECT COUNT(*) FROM scan_pairs WHERE id = '${live.id}') AS live`);
check("cleanup: expired pairing and its scans removed, live one kept", left[0].pairs === 0 && left[0].relay === 0 && left[0].live === 1, left);
await ph.call("DELETE", `/barcodes/pairs/${live.id}`);

await clearLoginLimit();
done("labels");
