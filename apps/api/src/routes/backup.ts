import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { sha256Hex } from "../lib/crypto";
import { auditStmt } from "../lib/db";
import { ApiError, clientIp, readJson } from "../lib/http";
import { systemSetStmt } from "./system";

/**
 * Read-only access to R2 for the nightly GitHub Actions backup
 * (.github/workflows/backup.yml, scripts/backup-r2.mjs; see docs/BACKUP.md).
 *
 * Auth is `Authorization: Bearer <BACKUP_TOKEN>` (worker secret), not a staff
 * session. Without the secret the whole API answers 404, as if it did not exist.
 * A token shorter than 32 characters counts as unset, so a weak one can't be used.
 */
export const backupRoutes = new Hono<AppEnv>();

const MIN_TOKEN_LENGTH = 32;

/** Compare SHA-256 digests so neither the length nor the content leaks through timing. */
async function tokenMatches(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256Hex(given), sha256Hex(expected)]);
  const enc = new TextEncoder();
  return crypto.subtle.timingSafeEqual(enc.encode(a), enc.encode(b));
}

backupRoutes.use("*", async (c, next) => {
  const expected = c.env.BACKUP_TOKEN;
  if (!expected || expected.length < MIN_TOKEN_LENGTH) throw new ApiError(404, "Not found");
  const header = c.req.header("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const ok = given.length > 0 && (await tokenMatches(given, expected));
  console.log(JSON.stringify({ msg: "backup_api", method: c.req.method, path: c.req.path, ip: clientIp(c), ok }));
  if (!ok) throw new ApiError(401, "Invalid backup token");
  await next();
});

/** One page of object keys. Pass the returned cursor back until it is null. */
backupRoutes.get("/r2", async (c) => {
  const cursor = c.req.query("cursor") || undefined;
  if (cursor && cursor.length > 1024) throw new ApiError(400, "Invalid cursor");
  const page = await c.env.FILES.list({ cursor, limit: 1000, include: ["httpMetadata"] });
  return c.json({
    objects: page.objects.map((o) => ({
      key: o.key,
      size: o.size,
      etag: o.etag,
      uploaded: o.uploaded.toISOString(),
      contentType: o.httpMetadata?.contentType ?? null,
    })),
    cursor: page.truncated ? page.cursor : null,
  });
});

/** Streams one object as stored (no transformation). */
backupRoutes.get("/r2/object", async (c) => {
  const key = c.req.query("key") ?? "";
  if (!key || key.length > 1024) throw new ApiError(400, "key is required");
  const obj = await c.env.FILES.get(key);
  if (!obj) throw new ApiError(404, "Object not found");
  return new Response(obj.body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(obj.size),
      ETag: obj.httpEtag,
      "Cache-Control": "no-store",
    },
  });
});

/** The workflow reports a finished, uploaded backup; GET /api/system/status shows its age. */
backupRoutes.post("/done", async (c) => {
  const body = await readJson(c, z.object({ kind: z.enum(["d1", "r2"]), at: z.iso.datetime({ offset: true }) }));
  const at = new Date(body.at);
  // Allow small clock skew between the GitHub runner and Cloudflare, nothing in the future beyond that.
  if (at.getTime() > Date.now() + 5 * 60_000) throw new ApiError(422, "at: must not be in the future");
  const iso = at.toISOString();
  await c.env.DB.batch([
    systemSetStmt(c.env.DB, { backupLastAt: iso, [body.kind === "d1" ? "backupD1At" : "backupR2At"]: iso }),
    auditStmt(c.env.DB, null, "backup", "system", body.kind, { at: iso }),
  ]);
  return c.json({ ok: true });
});
