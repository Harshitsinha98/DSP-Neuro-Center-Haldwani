import { addDays, isDate, istNow } from "@dsp/shared";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requirePermission } from "../lib/auth";
import { ApiError } from "../lib/http";

export const reportRoutes = new Hono<AppEnv>();

reportRoutes.get("/summary", requirePermission("reports.view"), async (c) => {
  const to = c.req.query("to") ?? istNow().date;
  const from = c.req.query("from") ?? addDays(to, -29);
  if (!isDate(from) || !isDate(to) || from > to) throw new ApiError(422, "Invalid date range");
  const db = c.env.DB;
  const [byDay, byService, bySource, newPatients, followupsDue, charges] = await Promise.all([
    db
      .prepare("SELECT date, status, COUNT(*) AS n FROM appointments WHERE date BETWEEN ? AND ? GROUP BY date, status ORDER BY date")
      .bind(from, to)
      .all(),
    db
      .prepare(
        `SELECT s.name_en, s.name_hi, s.fee, COUNT(*) AS n, SUM(CASE WHEN a.status = 'completed' THEN 1 ELSE 0 END) AS completed,
                SUM(CASE WHEN a.status = 'completed' AND a.is_followup = 0 THEN 1 ELSE 0 END) AS paid_visits
         FROM appointments a JOIN services s ON s.id = a.service_id WHERE a.date BETWEEN ? AND ? GROUP BY s.id ORDER BY n DESC`,
      )
      .bind(from, to)
      .all(),
    db.prepare("SELECT source, COUNT(*) AS n FROM appointments WHERE date BETWEEN ? AND ? GROUP BY source").bind(from, to).all(),
    db.prepare("SELECT COUNT(*) AS n FROM patients WHERE substr(created_at, 1, 10) BETWEEN ? AND ?").bind(from, to).first<{ n: number }>(),
    db
      .prepare(
        `SELECT v.followup_date, p.id, p.uid, p.name, p.phone FROM visits v JOIN patients p ON p.id = v.patient_id
         WHERE v.followup_date BETWEEN ? AND ? ORDER BY v.followup_date LIMIT 100`,
      )
      .bind(istNow().date, addDays(istNow().date, 7))
      .all(),
    db
      .prepare(
        `SELECT t.department, COUNT(*) AS n, SUM(t.amount) AS total FROM tasks t JOIN appointments a ON a.id = t.appointment_id
         WHERE a.date BETWEEN ? AND ? AND t.status IN ('done','verified') AND t.amount IS NOT NULL GROUP BY t.department ORDER BY total DESC`,
      )
      .bind(from, to)
      .all(),
  ]);
  return c.json({
    from,
    to,
    byDay: byDay.results,
    byService: byService.results,
    bySource: bySource.results,
    newPatients: newPatients?.n ?? 0,
    followupsNextWeek: followupsDue.results,
    charges: charges.results,
  });
});

reportRoutes.get("/audit", requirePermission("audit.view"), async (c) => {
  const before = Number(c.req.query("before") ?? Number.MAX_SAFE_INTEGER);
  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.at, l.action, l.entity, l.entity_id, l.detail, u.name AS user_name, u.role AS user_role
     FROM audit_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.id < ? ORDER BY l.id DESC LIMIT 100`,
  )
    .bind(before)
    .all();
  return c.json({ entries: results });
});
