#!/usr/bin/env node
/**
 * Downloads every R2 object (patient files) through the backup API.
 *
 *   API_BASE=https://dsp-neuro-api.dspneurocenterhld.workers.dev BACKUP_TOKEN=... \
 *     node apps/api/scripts/backup-r2.mjs <out-dir>
 *
 * Writes <out-dir>/files/<key> for each object, plus <out-dir>/manifest.json and
 * <out-dir>/manifest.tsv (key, content type, size) used by the restore loop in
 * docs/BACKUP.md. Each file's size is checked, and its MD5 when R2's etag is an
 * MD5 (single-part uploads). Any error exits non-zero so the workflow fails.
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const base = (process.env.API_BASE ?? "").replace(/\/+$/, "");
const token = process.env.BACKUP_TOKEN ?? "";
const outDir = process.argv[2];
if (!base || !token || !outDir) {
  console.error("Usage: API_BASE=... BACKUP_TOKEN=... node backup-r2.mjs <out-dir>");
  process.exit(2);
}
const filesDir = path.resolve(outDir, "files");
const auth = { Authorization: `Bearer ${token}` };
const CONCURRENCY = 4;
const ATTEMPTS = 3;

async function api(pathAndQuery) {
  const res = await fetch(`${base}/api/backup${pathAndQuery}`, { headers: auth });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${pathAndQuery.split("?")[0]} -> ${res.status} ${text.slice(0, 200)}`);
  }
  return res;
}

/** Keys come from our own app, but never let one write outside the backup folder. */
function targetFor(key) {
  const target = path.resolve(filesDir, key);
  if (!target.startsWith(filesDir + path.sep) || key.split("/").some((p) => p === "" || p === "." || p === "..")) {
    throw new Error(`Unsafe object key: ${JSON.stringify(key)}`);
  }
  return target;
}

async function download(obj) {
  const target = targetFor(obj.key);
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.part`;
  const md5 = createHash("md5");
  let bytes = 0;
  const res = await api(`/r2/object?key=${encodeURIComponent(obj.key)}`);
  const count = new Transform({
    transform(chunk, _enc, cb) {
      bytes += chunk.length;
      md5.update(chunk);
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), count, createWriteStream(tmp));
  if (bytes !== obj.size) throw new Error(`${obj.key}: got ${bytes} bytes, expected ${obj.size}`);
  // R2 etags are the MD5 for single-part uploads; multipart ones look like "<hex>-<parts>".
  if (/^[0-9a-f]{32}$/.test(obj.etag) && md5.digest("hex") !== obj.etag) throw new Error(`${obj.key}: MD5 does not match the etag`);
  await rename(tmp, target);
}

async function withRetry(obj) {
  for (let i = 1; ; i++) {
    try {
      return await download(obj);
    } catch (err) {
      if (i >= ATTEMPTS || String(err).includes("Unsafe object key")) throw err;
      console.warn(`retry ${i}/${ATTEMPTS - 1} ${obj.key}: ${err.message ?? err}`);
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}

await rm(filesDir, { recursive: true, force: true });
await mkdir(filesDir, { recursive: true });

const objects = [];
let cursor = null;
do {
  const page = await (await api(`/r2${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`)).json();
  objects.push(...page.objects);
  cursor = page.cursor;
} while (cursor);
console.log(`R2: ${objects.length} objects, ${objects.reduce((s, o) => s + o.size, 0)} bytes`);

let next = 0;
let doneCount = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < objects.length) {
      const obj = objects[next++];
      await withRetry(obj);
      if (++doneCount % 100 === 0) console.log(`  ${doneCount}/${objects.length}`);
    }
  }),
);

await writeFile(path.resolve(outDir, "manifest.json"), JSON.stringify({ createdAt: new Date().toISOString(), objects }, null, 1));
await writeFile(
  path.resolve(outDir, "manifest.tsv"),
  objects.map((o) => `${o.key}\t${o.contentType || "application/octet-stream"}\t${o.size}\n`).join(""),
);
console.log(`R2 backup complete: ${objects.length} files in ${filesDir}`);
