/**
 * A report shared with the patient on WhatsApp (POST /api/attachments/:id/share).
 * The link carries a random token; it works for SHARE_DAYS after sharing and
 * stops working when the file is archived. Mounted at /api/public/files.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { timingSafeEqual } from "../lib/crypto";
import { hitRateLimit } from "../lib/db";
import { clientIp } from "../lib/http";
import { SHARE_DAYS } from "./patients";

export const publicFileRoutes = new Hono<AppEnv>();

const notFound = (c: { json: (b: unknown, s: 404) => Response }) => c.json({ error: "This link has expired or is not valid. Please ask the clinic to send it again." }, 404);

publicFileRoutes.get("/:id", async (c) => {
  const db = c.env.DB;
  const t = c.req.query("t") ?? "";
  if (t.length < 16 || t.length > 64) return notFound(c);
  // Guessing tokens is pointless (18 random bytes), but keep scanners slow anyway.
  if (!(await hitRateLimit(db, `file:ip:${clientIp(c)}`, 120, 10))) return c.json({ error: "Too many requests" }, 429);
  const row = await db
    .prepare("SELECT r2_key, content_type, share_token, shared_at, archived FROM attachments WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ r2_key: string; content_type: string; share_token: string | null; shared_at: string | null; archived: number }>();
  if (!row?.share_token || !row.shared_at || row.archived) return notFound(c);
  const enc = new TextEncoder();
  if (!timingSafeEqual(enc.encode(t), enc.encode(row.share_token))) return notFound(c);
  if (Date.now() - new Date(row.shared_at).getTime() > SHARE_DAYS * 86_400_000) return notFound(c);
  const obj = await c.env.FILES.get(row.r2_key);
  if (!obj) return notFound(c);
  const ext = row.r2_key.split(".").pop() ?? "bin";
  return new Response(obj.body, {
    headers: {
      "Content-Type": row.content_type,
      "Content-Disposition": `inline; filename="DSP-report.${ext}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    },
  });
});
