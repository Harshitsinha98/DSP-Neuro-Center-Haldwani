#!/usr/bin/env node
/**
 * Ops: GET /api/system/status (cron heartbeat, failed WhatsApp, backup age)
 * and the token-protected backup API (/api/backup/*).
 *
 * The backup API is only live when the server has BACKUP_TOKEN. Run with the
 * same BACKUP_TOKEN in this process's env (CI writes it to .dev.vars too) to
 * check the token path; without it, only the "404 when unset" path is checked.
 */
import { B, adminSession, check, done, makeUser, session, sql } from "./smoke-lib.mjs";

const admin = await adminSession();
const desk = await makeUser(admin, { name: "OPS Desk", username: "ops.desk", phone: "9700008801", role: "staff", staffType: "reception" });
const status = () => admin.call("GET", "/system/status");
const setSystem = (value) =>
  sql(`INSERT INTO settings (key, value, updated_at) VALUES ('system', '${JSON.stringify(value).replace(/'/g, "''")}', '${new Date().toISOString()}')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
const minsAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();

// ─── Status: access ────────────────────────────────────────────────────────
{
  const r = await status();
  check("status: admin 200", r.status === 200, r);
  const d = r.data;
  check(
    "status: shape",
    ["cronLastRunAt", "cronOk", "whatsappFailed24h", "backupLastAt", "warnings"].every((k) => k in d) &&
      typeof d.cronOk === "boolean" &&
      typeof d.whatsappFailed24h === "number" &&
      Array.isArray(d.warnings) &&
      d.warnings.every((w) => typeof w === "string"),
    d,
  );
  check("status: staff 403", (await desk.call("GET", "/system/status")).status === 403);
  check("status: logged out 401", (await session().call("GET", "/system/status")).status === 401);
}

// ─── Status: cron heartbeat ────────────────────────────────────────────────
{
  await setSystem({ cronLastRunAt: minsAgo(45), cronLastOkAt: minsAgo(45), cronLastError: null });
  let d = (await status()).data;
  check("cron: 45 min old is not ok", d.cronOk === false, d);
  check("cron: warning says 45 minutes", d.warnings.some((w) => w.includes("has not run for 45 minutes")), d.warnings);

  await setSystem({ cronLastRunAt: minsAgo(2), cronLastOkAt: minsAgo(2), cronLastError: null });
  d = (await status()).data;
  check("cron: fresh run is ok", d.cronOk === true && !d.warnings.some((w) => /cron/i.test(w)), d);

  await setSystem({ cronLastRunAt: minsAgo(2), cronLastOkAt: minsAgo(17), cronLastError: "reminders: boom" });
  d = (await status()).data;
  check("cron: error is not ok + warned", d.cronOk === false && d.warnings.some((w) => w.includes("reminders: boom")), d);

  await setSystem({ cronLastRunAt: minsAgo(10), cronLastOkAt: minsAgo(25), cronLastError: null });
  d = (await status()).data;
  check("cron: unfinished run is warned", d.cronOk === false && d.warnings.some((w) => w.includes("did not finish")), d);
}

// ─── Status: failed WhatsApp in the last 24 h ──────────────────────────────
{
  const before = (await status()).data.whatsappFailed24h;
  const pat = (await sql("SELECT id FROM patients LIMIT 1"))[0]?.id;
  if (!pat) throw new Error("no patient in the smoke database");
  const now = new Date().toISOString();
  await sql(`INSERT INTO notifications (id, kind, patient_id, phone, scheduled_at, status, attempts, last_error, created_at) VALUES
    ('ntf_ops_new', 'ops_smoke_new', '${pat}', '9700008802', '${now}', 'failed', 3, 'smoke', '${now}'),
    ('ntf_ops_old', 'ops_smoke_old', '${pat}', '9700008802', '${minsAgo(3000)}', 'failed', 3, 'smoke', '${minsAgo(3000)}')`);
  const d = (await status()).data;
  check("whatsapp: recent failure counted, old one not", d.whatsappFailed24h === before + 1, { before, after: d.whatsappFailed24h });
  check("whatsapp: warning", d.warnings.some((w) => /WhatsApp messages? failed in the last 24 hours/.test(w)), d.warnings);
  await sql("DELETE FROM notifications WHERE id IN ('ntf_ops_new', 'ntf_ops_old')");
}

// ─── Status: backup age ────────────────────────────────────────────────────
{
  await setSystem({ cronLastRunAt: minsAgo(1), cronLastOkAt: minsAgo(1) });
  let d = (await status()).data;
  check("backup: none yet is warned", d.backupLastAt === null && d.warnings.some((w) => w.includes("No complete backup")), d);
  await setSystem({ cronLastRunAt: minsAgo(1), cronLastOkAt: minsAgo(1), backupLastAt: minsAgo(60), backupD1At: minsAgo(60), backupR2At: minsAgo(3 * 1440 + 5) });
  d = (await status()).data;
  check("backup: 3-day-old R2 copy is warned", d.warnings.includes("No backup for 3 days"), d.warnings);
}

// ─── Backup API ────────────────────────────────────────────────────────────
const token = process.env.BACKUP_TOKEN;
const bk = (path, { method = "GET", auth, body } = {}) =>
  fetch(`${B}/backup${path}`, {
    method,
    headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

if (!token) {
  console.log("  (BACKUP_TOKEN not set here: checking that the backup API is hidden)");
  check("backup api: list 404 without server token", (await bk("/r2", { auth: "x".repeat(40) })).status === 404);
  check("backup api: object 404 without server token", (await bk("/r2/object?key=a", { auth: "x".repeat(40) })).status === 404);
  check("backup api: done 404 without server token", (await bk("/done", { method: "POST", auth: "x".repeat(40), body: { kind: "d1", at: new Date().toISOString() } })).status === 404);
} else {
  // Make sure at least one object exists.
  const p = await admin.call("POST", "/patients", { name: "OPS Backup Patient", phone: "9700008803" });
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x6f, 0x70, 0x73]);
  const fd = new FormData();
  fd.append("file", new File([bytes], "ops.pdf", { type: "application/pdf" }));
  fd.append("category", "lab");
  const up = await admin.call("POST", `/patients/${p.data.id}/attachments`, fd, true);
  check("backup api: test file uploaded", up.status === 201 || up.status === 200, up);

  check("backup api: no token 401", (await bk("/r2")).status === 401);
  check("backup api: wrong token 401", (await bk("/r2", { auth: token + "x" })).status === 401);
  check("backup api: staff cookie is not enough", (await desk.call("GET", "/backup/r2")).status === 401);

  let objects = [];
  let cursor = null;
  do {
    const r = await bk(`/r2${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { auth: token });
    const d = await r.json();
    if (r.status !== 200) {
      check("backup api: list 200", false, d);
      break;
    }
    objects.push(...d.objects);
    cursor = d.cursor;
  } while (cursor);
  const mine = objects.find((o) => o.key.startsWith(`patients/${p.data.id}/`));
  check("backup api: list has the file with size/etag/type", mine && mine.size === bytes.length && typeof mine.etag === "string" && mine.contentType === "application/pdf", mine ?? objects.slice(0, 3));
  if (mine) {
    const r = await bk(`/r2/object?key=${encodeURIComponent(mine.key)}`, { auth: token });
    const got = new Uint8Array(await r.arrayBuffer());
    check("backup api: object streams the same bytes", r.status === 200 && got.length === bytes.length && got.every((b, i) => b === bytes[i]), { status: r.status, len: got.length });
  }
  check("backup api: missing object 404", (await bk("/r2/object?key=patients/nope", { auth: token })).status === 404);

  const at = new Date().toISOString();
  check("backup api: done rejects bad kind", (await bk("/done", { method: "POST", auth: token, body: { kind: "x", at } })).status === 422);
  check("backup api: done rejects future time", (await bk("/done", { method: "POST", auth: token, body: { kind: "d1", at: new Date(Date.now() + 3600_000).toISOString() } })).status === 422);
  const d1 = await bk("/done", { method: "POST", auth: token, body: { kind: "d1", at } });
  const r2 = await bk("/done", { method: "POST", auth: token, body: { kind: "r2", at } });
  check("backup api: done 200", d1.status === 200 && r2.status === 200);
  const d = (await status()).data;
  check("backup api: status shows backup, no backup warning", d.backupLastAt === at && d.backupD1At === at && d.backupR2At === at && !d.warnings.some((w) => /backup/i.test(w)), d);
  const st = (await sql("SELECT value FROM settings WHERE key = 'system'"))[0];
  check("backup api: done keeps cron fields", JSON.parse(st.value).cronLastOkAt !== undefined, st);
}

done("ops");
