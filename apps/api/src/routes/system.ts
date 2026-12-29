import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { nowIso } from "../lib/db";
import { ApiError } from "../lib/http";

/**
 * Health of the background jobs, for the admin banner in the portal.
 *
 * Everything lives in settings key 'system' (JSON):
 *   cronLastRunAt   when scheduled() last started
 *   cronLastOkAt    when it last finished with every job OK
 *   cronLastError   "job: message" of the last failed run, null after a clean run
 *   backupLastAt    last nightly backup (POST /api/backup/done), plus backupD1At / backupR2At
 */
export type SystemState = {
  cronLastRunAt?: string;
  cronLastOkAt?: string;
  cronLastError?: string | null;
  backupLastAt?: string;
  backupD1At?: string;
  backupR2At?: string;
};

/** The cron runs every 15 minutes; two missed runs is worth telling the admin. */
const CRON_STALE_MIN = 30;
/** A run normally takes seconds; one that started this long ago and never finished is stuck. */
const CRON_STUCK_MIN = 5;
/** Backups run nightly; warn after two missed nights. */
const BACKUP_STALE_DAYS = 2;

/**
 * Merge fields into settings 'system' with one statement (json_set), so the
 * cron and the backup job never overwrite each other's fields.
 */
export function systemSetStmt(db: D1Database, fields: Record<string, string | null>) {
  const entries = Object.entries(fields);
  const paths = entries.map(() => "?, ?").join(", ");
  const args = entries.flatMap(([k, v]) => [`$.${k}`, v]);
  const now = nowIso();
  return db
    .prepare(
      `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('system', json_set('{}', ${paths}), NULL, ?)
       ON CONFLICT(key) DO UPDATE SET value = json_set(settings.value, ${paths}), updated_at = excluded.updated_at`,
    )
    .bind(...args, now, ...args);
}

export async function getSystemState(db: D1Database): Promise<SystemState> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'system'").first<{ value: string }>();
  if (!row) return {};
  try {
    return JSON.parse(row.value) as SystemState;
  } catch {
    return {};
  }
}

/**
 * Wraps scheduled()'s ExecutionContext: records the start now, collects every
 * job passed to ctx.waitUntil, and records the end once they have all settled.
 * Jobs catch their own errors, so they report them with fail(). A failed
 * heartbeat write is only logged; it must never stop the reminders.
 */
export async function cronHeartbeat(env: Env, ctx: ExecutionContext) {
  const jobs: Promise<unknown>[] = [];
  let firstError: string | null = null;
  const write = (fields: Record<string, string | null>) =>
    systemSetStmt(env.DB, fields)
      .run()
      .catch((err) => console.error(JSON.stringify({ msg: "cron_heartbeat_failed", error: String(err) })));
  await write({ cronLastRunAt: nowIso() });
  // A plain object that forwards to the real context (its methods need the real `this`).
  const tracked = {
    waitUntil(p: Promise<unknown>) {
      jobs.push(p);
      ctx.waitUntil(p);
    },
    passThroughOnException: () => ctx.passThroughOnException(),
    get props() {
      return ctx.props;
    },
  } as unknown as ExecutionContext;
  return {
    ctx: tracked,
    fail(job: string, err: unknown) {
      firstError ??= `${job}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
    },
    /** Call after every job has been started. */
    finish() {
      ctx.waitUntil(
        Promise.allSettled(jobs).then((results) => {
          const rejected = results.find((r) => r.status === "rejected");
          if (!firstError && rejected) firstError = `job: ${String((rejected as PromiseRejectedResult).reason)}`.slice(0, 300);
          return write(firstError ? { cronLastError: firstError } : { cronLastOkAt: nowIso(), cronLastError: null });
        }),
      );
    },
  };
}

const minutesSince = (iso: string | undefined, now: number) => (iso ? Math.floor((now - new Date(iso).getTime()) / 60_000) : null);

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function ago(min: number) {
  if (min < 120) return plural(min, "minute");
  if (min < 48 * 60) return plural(Math.floor(min / 60), "hour");
  return plural(Math.floor(min / 1440), "day");
}

export const systemRoutes = new Hono<AppEnv>();

systemRoutes.get("/status", async (c) => {
  if (c.get("user").role !== "admin") throw new ApiError(403, "Only the admin can see system status");
  const db = c.env.DB;
  const now = Date.now();
  const [state, failed] = await Promise.all([
    getSystemState(db),
    // No failed_at column: a send that fails is rescheduled (scheduled_at = failure + 15 min) and
    // a delivery failure from Meta keeps sent_at, so the later of the two is close to the failure time.
    db
      .prepare("SELECT COUNT(*) AS n FROM notifications WHERE status = 'failed' AND COALESCE(sent_at, scheduled_at) > ?")
      .bind(new Date(now - 86_400_000).toISOString())
      .first<{ n: number }>(),
  ]);

  const warnings: string[] = [];
  const sinceRun = minutesSince(state.cronLastRunAt, now);
  const runIso = state.cronLastRunAt ?? "";
  const unfinished = sinceRun !== null && sinceRun >= CRON_STUCK_MIN && (!state.cronLastOkAt || state.cronLastOkAt < runIso) && !state.cronLastError;
  if (sinceRun === null) warnings.push("Reminders/cron has never run");
  else if (sinceRun > CRON_STALE_MIN) warnings.push(`Reminders/cron has not run for ${ago(sinceRun)}`);
  if (state.cronLastError) warnings.push(`The last reminders/cron run failed: ${state.cronLastError}`);
  else if (unfinished) warnings.push("The last reminders/cron run did not finish");
  const cronOk = sinceRun !== null && sinceRun <= CRON_STALE_MIN && !state.cronLastError && !unfinished;

  const whatsappFailed24h = failed?.n ?? 0;
  if (whatsappFailed24h > 0) warnings.push(`${plural(whatsappFailed24h, "WhatsApp message")} failed in the last 24 hours`);

  // Both halves must be recent: an old R2 copy with a fresh database copy is still a gap.
  const parts = [state.backupD1At, state.backupR2At];
  const oldest = parts.every(Boolean) ? parts.sort()[0] : undefined;
  const sinceBackup = minutesSince(oldest, now);
  if (sinceBackup === null) warnings.push("No complete backup has been recorded yet");
  else if (sinceBackup > BACKUP_STALE_DAYS * 1440) warnings.push(`No backup for ${ago(sinceBackup)}`);

  return c.json({
    cronLastRunAt: state.cronLastRunAt ?? null,
    cronLastOkAt: state.cronLastOkAt ?? null,
    cronLastError: state.cronLastError ?? null,
    cronOk,
    whatsappFailed24h,
    backupLastAt: state.backupLastAt ?? null,
    backupD1At: state.backupD1At ?? null,
    backupR2At: state.backupR2At ?? null,
    warnings,
  });
});
