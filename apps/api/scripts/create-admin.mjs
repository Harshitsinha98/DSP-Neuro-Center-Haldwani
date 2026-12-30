#!/usr/bin/env node
/**
 * Create the first admin account.
 *
 *   node scripts/create-admin.mjs --name "Dr. Deepak Singh Panwar" --username drdeepak [--phone 9410138690] [--role doctor|staff] [--remote]
 *
 * Prints a temporary password once. It must be changed at first login.
 * Uses the same PBKDF2 format as src/lib/crypto.ts.
 */
import { execFileSync } from "node:child_process";
import { webcrypto as crypto } from "node:crypto";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
    return acc;
  }, []),
);

const name = String(args.name || "");
let phone = String(args.phone || "").replace(/\D/g, "");
if (phone.length === 10) phone = `91${phone}`;
const username = String(args.username || "").trim().toLowerCase();
const role = ["doctor", "staff"].includes(args.role) ? args.role : "admin";
// Staff presets mirror packages/shared/src/auth.ts STAFF_TYPE_PRESETS.reception.
const staffType = role === "staff" ? "reception" : null;
// Full doctor rights, as in packages/shared/src/auth.ts DOCTOR_PRESETS.consultant.
const doctorPerms = ["bookings.view", "bookings.manage", "frontdesk.manage", "patients.view", "patients.manage", "records.vitals", "records.upload", "records.clinical", "staff.manage", "settings.manage", "reports.view"];
const staffPerms = role === "staff" ? ["bookings.view", "patients.view", "bookings.manage", "patients.manage", "records.vitals", "records.upload"] : [];
if (name.length < 2 || (phone && !/^91[6-9]\d{9}$/.test(phone)) || !/^[a-z][a-z0-9._-]{2,29}$/.test(username)) {
  console.error('Usage: node scripts/create-admin.mjs --name "Full Name" --username name [--phone 98XXXXXXXX] [--role doctor|staff] [--remote]');
  process.exit(1);
}

const b64 = (u8) => Buffer.from(u8).toString("base64");
const salt = crypto.getRandomValues(new Uint8Array(16));
// Same format as tempPassword() in src/routes/staff.ts: 12 characters from a 32-letter alphabet
// without look-alikes (60 bits), e.g. Neuro-7kq2-m9xd-4hra.
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const chars = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => ALPHABET[x & 31]).join("");
const password = `Neuro-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
const hash = `pbkdf2$100000$${b64(salt)}$${b64(new Uint8Array(bits))}`;
const id = `usr_${Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString("base64url")}`;
const now = new Date().toISOString();
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

const sql = `INSERT INTO users (id, name, username, phone, password_hash, role, staff_type, permissions, active, must_change_password, created_at, updated_at)
VALUES (${q(id)}, ${q(name)}, ${q(username)}, ${phone ? q(phone) : "NULL"}, ${q(hash)}, ${q(role)}, ${staffType ? q(staffType) : "NULL"}, ${q(JSON.stringify(role === "doctor" ? doctorPerms : staffPerms))}, 1, 1, ${q(now)}, ${q(now)});
${role !== "doctor" ? "" : `INSERT INTO doctor_profiles (user_id, name_hi, speciality_en, speciality_hi, degrees_en, degrees_hi, title_en, title_hi, reg_no, lines_en, lines_hi, is_primary, created_at, updated_at)
  SELECT ${q(id)}, COALESCE(json_extract(value, '$.doctorNameHi'), ''), 'Neurosurgery', 'न्यूरोसर्जरी', COALESCE(json_extract(value, '$.degreesEn'), ''), COALESCE(json_extract(value, '$.degreesHi'), ''),
         COALESCE(json_extract(value, '$.titleEn'), ''), COALESCE(json_extract(value, '$.titleHi'), ''), COALESCE(json_extract(value, '$.regNo'), ''),
         COALESCE(json_extract(value, '$.linesEn'), '[]'), COALESCE(json_extract(value, '$.linesHi'), '[]'),
         CASE WHEN EXISTS (SELECT 1 FROM doctor_profiles WHERE is_primary = 1) THEN 0 ELSE 1 END, ${q(now)}, ${q(now)}
  FROM settings WHERE key = 'rx_pad';`}`;

const file = join(tmpdir(), `dsp-admin-${Date.now()}.sql`);
writeFileSync(file, sql);
try {
  execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", ...(args.remote ? ["--remote"] : ["--local", "--persist-to", process.env.SMOKE_STATE ?? ".wrangler/state"]), `--file=${file}`], { stdio: "inherit" });
} finally {
  unlinkSync(file);
}
console.log(`\n${role} created: ${name}, username ${username}${phone ? ` (+${phone})` : ""}\nTemporary password: ${password}\nChange it after the first login.\n`);
