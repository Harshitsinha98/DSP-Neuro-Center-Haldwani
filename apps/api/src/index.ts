import { Hono } from "hono";
import { pharmacyPublic, pharmacyRoutes } from "./routes/pharmacy";
import { testRoutes } from "./routes/tests";
import { collectRoutes } from "./routes/collect";
import { sweepPrescriptions } from "./services/rxsend";
import { HTTPException } from "hono/http-exception";
import type { AppEnv, Env } from "./env";
import { requireAuth } from "./lib/auth";
import { ApiError } from "./lib/http";
import { appointmentRoutes } from "./routes/appointments";
import { billingRoutes } from "./routes/billing";
import { prescriptionRoutes } from "./routes/prescriptions";
import { authRoutes } from "./routes/auth";
import { attachmentRoutes, patientRoutes } from "./routes/patients";
import { publicFileRoutes } from "./routes/publicFiles";
import { leaveRoutes } from "./routes/leave";
import { patientAccessRoutes } from "./routes/patientAccess";
import { publicRoutes, razorpayWebhook } from "./routes/public";
import { reportRoutes } from "./routes/reports";
import { settingsRoutes } from "./routes/settings";
import { staffRoutes } from "./routes/staff";
import { whatsappAdminRoutes, whatsappWebhook } from "./routes/whatsapp";
import { workflowRoutes } from "./routes/workflow";
import { processDueNotifications } from "./services/notifications";
import { sweepNoShows } from "./services/queue";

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

const staff = new Hono<AppEnv>();
staff.use("*", requireAuth);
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
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      sweepPrescriptions(env, ctx).then(
        (r) => console.log(JSON.stringify({ msg: "rx_sweep", ...r })),
        (err) => console.error(JSON.stringify({ msg: "rx_sweep_failed", error: String(err) })),
      ),
    );
    ctx.waitUntil(
      sweepNoShows(env).then(
        (r) => console.log(JSON.stringify({ msg: "noshow_sweep", ...r })),
        (err) => console.error(JSON.stringify({ msg: "noshow_sweep_failed", error: String(err) })),
      ),
    );
    ctx.waitUntil(
      processDueNotifications(env).then(
        (r) => console.log(JSON.stringify({ msg: "reminders", ...r })),
        (err) => console.error(JSON.stringify({ msg: "reminders_failed", error: String(err) })),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
