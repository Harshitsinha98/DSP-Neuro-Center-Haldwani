import { Hono } from "hono";
import { pharmacyPublic, pharmacyRoutes } from "./routes/pharmacy";
import { testRoutes } from "./routes/tests";
import { collectRoutes } from "./routes/collect";
import { sweepPrescriptions } from "./services/rxsend";
import { HTTPException } from "hono/http-exception";
import type { AppEnv, Env } from "./env";
import { dailyRetention, requireAuth } from "./lib/auth";
import { ApiError } from "./lib/http";
import { appointmentRoutes } from "./routes/appointments";
import { billingRoutes } from "./routes/billing";
import { prescriptionRoutes } from "./routes/prescriptions";
import { authRoutes } from "./routes/auth";
import { attachmentRoutes, patientRoutes } from "./routes/patients";
import { publicFileRoutes } from "./routes/publicFiles";
import { leaveRoutes } from "./routes/leave";
import { patientAccessRoutes } from "./routes/patientAccess";
import { publicRoutes, razorpayWebhook, sweepUnconfirmedBookings } from "./routes/public";
import { reportRoutes } from "./routes/reports";
import { settingsRoutes } from "./routes/settings";
import { staffRoutes } from "./routes/staff";
import { whatsappAdminRoutes, whatsappWebhook } from "./routes/whatsapp";
import { workflowRoutes } from "./routes/workflow";
import { processDueNotifications } from "./services/notifications";
import { sweepNoShows } from "./services/queue";
import { clientErrorRoutes, pushRoutes } from "./routes/push";
import { pushAfterWrite } from "./services/push";
import { backupRoutes } from "./routes/backup";
import { cronHeartbeat, systemRoutes } from "./routes/system";
import { barcodeRoutes } from "./routes/barcodes";

const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
});

app.get("/api/health", (c) => c.json({ ok: true }));

app.route("/api/public", patientAccessRoutes);
app.route("/api/public", publicRoutes);
app.route("/api/public/pharmacy", pharmacyPublic);
app.route("/api/public/files", publicFileRoutes);
app.route("/api/whatsapp/webhook", whatsappWebhook);
app.route("/api/razorpay/webhook", razorpayWebhook);
app.route("/api/auth", authRoutes);
// Crash reports from the portal; login optional, rate-limited.
app.route("/api/client-errors", clientErrorRoutes);
// Bearer-token API for the nightly backup job; must stay above the session-protected routes.
app.route("/api/backup", backupRoutes);

const staff = new Hono<AppEnv>();
staff.use("*", requireAuth);
// Buzzes and new tasks ring staff phones (web push) once the request is done.
staff.use("*", pushAfterWrite);
staff.route("/push", pushRoutes);
staff.route("/appointments", appointmentRoutes);
staff.route("/patients", patientRoutes);
staff.route("/attachments", attachmentRoutes);
staff.route("/doctors", leaveRoutes);
staff.route("/settings", settingsRoutes);
staff.route("/staff", staffRoutes);
staff.route("/reports", reportRoutes);
staff.route("/whatsapp", whatsappAdminRoutes);
staff.route("/", workflowRoutes);
staff.route("/", billingRoutes);
staff.route("/", prescriptionRoutes);
staff.route("/pharmacy", pharmacyRoutes);
staff.route("/tests", testRoutes);
staff.route("/collect", collectRoutes);
staff.route("/system", systemRoutes);
staff.route("/barcodes", barcodeRoutes);
app.route("/api", staff);

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message, code: err instanceof ApiError ? err.code : undefined }, err.status);
  }
  console.error(JSON.stringify({ msg: "unhandled", path: c.req.path, error: String(err), stack: (err as Error).stack }));
  return c.json({ error: "Something went wrong. Please try again." }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, rawCtx: ExecutionContext) {
    // Heartbeat for GET /api/system/status: start now, end when every ctx.waitUntil job settles.
    // Jobs that catch their own errors report them with hb.fail(name, err).
    const hb = await cronHeartbeat(env, rawCtx);
    const ctx = hb.ctx;
    ctx.waitUntil(
      sweepPrescriptions(env, ctx).then(
        (r) => console.log(JSON.stringify({ msg: "rx_sweep", ...r })),
        (err) => (hb.fail("rx_sweep", err), console.error(JSON.stringify({ msg: "rx_sweep_failed", error: String(err) }))),
      ),
    );
    ctx.waitUntil(
      sweepNoShows(env).then(
        (r) => console.log(JSON.stringify({ msg: "noshow_sweep", ...r })),
        (err) => (hb.fail("noshow_sweep", err), console.error(JSON.stringify({ msg: "noshow_sweep_failed", error: String(err) }))),
      ),
    );
    ctx.waitUntil(
      processDueNotifications(env).then(
        (r) => console.log(JSON.stringify({ msg: "reminders", ...r })),
        (err) => (hb.fail("reminders", err), console.error(JSON.stringify({ msg: "reminders_failed", error: String(err) }))),
      ),
    );
    // Online bookings never confirmed within 4 h (or by 2 h before the slot) are cancelled; the seat goes back on sale.
    ctx.waitUntil(
      sweepUnconfirmedBookings(env).then(
        (r) => console.log(JSON.stringify({ msg: "unconfirmed_sweep", ...r })),
        (err) => (hb.fail("unconfirmed_sweep", err), console.error(JSON.stringify({ msg: "unconfirmed_sweep_failed", error: String(err) }))),
      ),
    );
    // Once a day: expired sessions, old OTP codes and rate-limit counters.
    ctx.waitUntil(
      dailyRetention(env).then(
        (r) => console.log(JSON.stringify({ msg: "retention", ...r })),
        (err) => (hb.fail("retention", err), console.error(JSON.stringify({ msg: "retention_failed", error: String(err) }))),
      ),
    );
    hb.finish(); // keep last: jobs added after this line are not counted
  },
} satisfies ExportedHandler<Env>;
