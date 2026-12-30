/**
 * The test list (Lotus Diagnostic: lab, X-ray, CT, MRI, ultrasound,
 * neurophysiology). Doctors pick from it on the prescription; departments
 * see rates; the admin keeps it up to date.
 */
import { ORDERABLE, type Department } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requirePermission } from "../lib/auth";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";

export const testRoutes = new Hono<AppEnv>();

export const TEST_CATEGORIES = ["blood", "xray", "ct", "mri", "usg", "neuro"] as const;

export type TestRow = {
  id: string;
  name: string;
  category: string;
  department: Department;
  rate: number | null;
  last_amount: number | null;
  gst_rate: number;
  sac: string;
  sided: number;
  main: number;
  addon: number;
  sort_order: number;
  active: number;
};

export const testView = (t: TestRow) => ({
  id: t.id,
  name: t.name,
  category: t.category,
  department: t.department,
  rate: t.rate,
  suggested: t.rate ?? t.last_amount,
  gstRate: t.gst_rate,
  sac: t.sac,
  sided: t.sided === 1,
  main: t.main === 1,
  addon: t.addon === 1,
  sortOrder: t.sort_order,
  active: t.active === 1,
});

/** Everyone who orders or does tests reads the list. */
testRoutes.get("/", async (c) => {
  const all = c.req.query("all") === "1";
  const { results } = await c.env.DB.prepare(`SELECT * FROM lab_tests ${all ? "" : "WHERE active = 1"} ORDER BY category, main DESC, sort_order, name`).all<TestRow>();
  return c.json({ tests: results.map(testView) });
});

/** Type-ahead: name starts-with first, then contains; main tests first. */
testRoutes.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 30).replace(/[%_]/g, "");
  const cat = c.req.query("category");
  if (q.length < 2 && !cat) return c.json({ tests: [] });
  // Words in any order: "knee xray" finds "X-ray Both Knee AP/Lat".
  const words = q.split(/\s+/).filter(Boolean).slice(0, 4);
  const where = words.map(() => "lower(replace(name, '-', '')) LIKE lower(replace(?, '-', ''))").join(" AND ") || "1 = 1";
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM lab_tests WHERE active = 1 ${cat ? "AND category = ?" : ""} AND (${where})
     ORDER BY CASE WHEN name LIKE ? THEN 0 ELSE 1 END, main DESC, sort_order LIMIT ${cat ? 60 : 12}`,
  )
    .bind(...(cat ? [cat] : []), ...words.map((w) => `%${w}%`), `${q}%`)
    .all<TestRow>();
  return c.json({ tests: results.map(testView) });
});

const testSchema = z.object({
  name: z.string().trim().min(2).max(120),
  category: z.enum(TEST_CATEGORIES),
  department: z.enum(ORDERABLE.filter((d) => d !== "pharmacy") as [Department, ...Department[]]),
  rate: z.number().int().min(0).max(1_000_000).nullable().default(null),
  gstRate: z.number().refine((n) => [0, 5, 12, 18].includes(n), "GST must be 0, 5, 12 or 18").default(0),
  sac: z.string().trim().regex(/^\d{4,8}$/, "SAC is 4–8 digits").default("9993"),
  sided: z.boolean().default(false),
  main: z.boolean().default(false),
  addon: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(100_000).default(1000),
  active: z.boolean().default(true),
});
const values = (b: z.infer<typeof testSchema>) => [b.name, b.category, b.department, b.rate, b.gstRate, b.sac, b.sided ? 1 : 0, b.main ? 1 : 0, b.addon ? 1 : 0, b.sortOrder, b.active ? 1 : 0, nowIso()];

testRoutes.post("/", requirePermission("settings.manage"), async (c) => {
  const b = await readJson(c, testSchema);
  const db = c.env.DB;
  if (await db.prepare("SELECT 1 FROM lab_tests WHERE lower(name) = lower(?)").bind(b.name).first()) throw new ApiError(409, "A test with this name already exists");
  const id = `tst_${crypto.randomUUID().slice(0, 12)}`;
  await db.batch([
    db.prepare("INSERT INTO lab_tests (name, category, department, rate, gst_rate, sac, sided, main, addon, sort_order, active, updated_at, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(...values(b), id),
    auditStmt(db, c.get("user").id, "create", "test", id, b),
  ]);
  return c.json({ id }, 201);
});

testRoutes.put("/:id", requirePermission("settings.manage"), async (c) => {
  const b = await readJson(c, testSchema);
  const db = c.env.DB;
  const r = await db.batch([
    db.prepare("UPDATE lab_tests SET name = ?, category = ?, department = ?, rate = ?, gst_rate = ?, sac = ?, sided = ?, main = ?, addon = ?, sort_order = ?, active = ?, updated_at = ? WHERE id = ?").bind(...values(b), c.req.param("id")),
    auditStmt(db, c.get("user").id, "update", "test", c.req.param("id"), b),
  ]);
  if (!r[0]!.meta.changes) throw new ApiError(404, "Test not found");
  return c.json({ ok: true });
});
