/**
 * A report shared with the patient on WhatsApp (POST /api/attachments/:id/share).
 * The link carries a random token; it works for SHARE_DAYS after sharing and
 * stops working when the file is archived. Mounted at /api/public/files.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { timingSafeEqual } from "../lib/crypto";
import { getSetting, hitRateLimit } from "../lib/db";
import { clientIp } from "../lib/http";
import { SHARE_DAYS } from "./patients";

export const publicFileRoutes = new Hono<AppEnv>();

/** Patients open these links in a browser from WhatsApp, so answer with a small readable page, not JSON. */
let clinicPhone = "";
async function page(db: D1Database, status: 404 | 410 | 429, hi: string, en: string) {
  if (!clinicPhone) clinicPhone = String((await getSetting(db, "clinic").catch(() => null))?.appointmentPhone ?? "").replace(/^91/, "");
  const call = clinicPhone ? `<p><a href="tel:+91${clinicPhone}" style="display:inline-block;padding:.6rem 1rem;border-radius:.75rem;background:#1c1c1c;color:#fff;text-decoration:none">📞 ${clinicPhone.replace(/(\d{5})(\d{5})/, "$1 $2")}</a></p>` : "";
  const html = `<!doctype html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>DSP Neuro Center</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.25rem;color:#1c1c1c;line-height:1.5">
<h1 style="font-size:1.25rem">DSP Neuro Center, Haldwani</h1><p style="font-size:1.1rem">${hi}</p><p style="color:#5b6478">${en}</p>
${call}</body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
const notFound = (c: { env: { DB: D1Database } }) => page(c.env.DB, 404, "यह लिंक सही नहीं है। क्लिनिक से दोबारा भेजने को कहें।", "This link is not valid. Please ask the clinic to send it again.");
const expired = (db: D1Database) => page(db, 410, `यह लिंक पुराना हो गया है (${SHARE_DAYS} दिन)। क्लिनिक से दोबारा भेजने को कहें।`, `This link has expired (${SHARE_DAYS} days). Please ask the clinic to send it again.`);

publicFileRoutes.get("/:id", async (c) => {
  const db = c.env.DB;
  const t = c.req.query("t") ?? "";
  if (t.length < 16 || t.length > 64) return notFound(c);
  // Guessing tokens is pointless (18 random bytes), but keep scanners slow anyway.
  if (!(await hitRateLimit(db, `file:ip:${clientIp(c)}`, 120, 10))) return page(db, 429, "बहुत बार कोशिश हुई। थोड़ी देर बाद खोलें।", "Too many tries. Please try again in a few minutes.");
  const row = await db
    .prepare("SELECT r2_key, content_type, share_token, shared_at, archived FROM attachments WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ r2_key: string; content_type: string; share_token: string | null; shared_at: string | null; archived: number }>();
  if (!row?.share_token || !row.shared_at || row.archived) return notFound(c);
  const enc = new TextEncoder();
  if (!timingSafeEqual(enc.encode(t), enc.encode(row.share_token))) return notFound(c);
  if (Date.now() - new Date(row.shared_at).getTime() > SHARE_DAYS * 86_400_000) return expired(db);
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
