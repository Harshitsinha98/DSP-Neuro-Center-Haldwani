/**
 * Portal area: web push (subscribe, unsubscribe, real encrypted pushes to a
 * fake push service), and client error reports.
 *
 * The main smoke API runs without VAPID keys, so push must report
 * {enabled:false} there. For the push checks this script starts a second
 * local API with a fresh key pair on a copy of the smoke database, and a small
 * HTTP server that plays the browser's push service: it checks the VAPID
 * signature and decrypts each message (RFC 8291) with the "browser" keys.
 */
import { spawn } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify, webcrypto } from "node:crypto";
import { B, adminSession, check, done, session } from "./smoke-lib.mjs";

const admin = await adminSession();

// ─── Push off (no keys) ───────────────────────────────────────────────────
{
  const r = await admin.call("GET", "/push/key");
  check("push key: disabled without VAPID keys", r.status === 200 && r.data.enabled === false, r.data);
  const s = await admin.call("POST", "/push/subscribe", { endpoint: "https://push.example.com/x", keys: { p256dh: "x", auth: "y" } });
  check("subscribe without keys: {enabled:false}, nothing breaks", s.status === 200 && s.data.enabled === false, s.data);
  const anon = await session().call("GET", "/push/key");
  check("push key needs a login", anon.status === 401, anon.data);
}

// ─── Client error reports ─────────────────────────────────────────────────
{
  const anon = session();
  const r = await anon.call("POST", "/client-errors", { message: "TypeError: x is undefined", stack: "at Desk (Desk.tsx:1)", url: "/desk" });
  check("client error report accepted without login", r.status === 200 && r.data.ok === true, r.data);
  const r2 = await admin.call("POST", "/client-errors", { message: "boom", url: "/tasks", stack: "x".repeat(30000) });
  check("over-long stack refused (422), not crashing", r2.status === 422, r2.data);
  const r3 = await admin.call("POST", "/client-errors", { message: "boom", url: "/tasks", stack: "x".repeat(5000) });
  check("client error report with login accepted", r3.status === 200, r3.data);
  const noHeader = await fetch(`${B}/client-errors`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  check("client error report needs the portal header", noHeader.status === 403);
}

// ─── Push on: second API with keys on a copy of the database ──────────────
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const VAPID_PUBLIC = b64u(await webcrypto.subtle.exportKey("raw", pair.publicKey));
const VAPID_PRIVATE = (await webcrypto.subtle.exportKey("jwk", pair.privateKey)).d;

const mainPort = Number(new URL(B).port || 8787);
const PORT = mainPort + 40;
const STATE = `${process.env.SMOKE_STATE ?? ".wrangler/state"}-push`;
rmSync(STATE, { recursive: true, force: true });
cpSync(process.env.SMOKE_STATE ?? ".wrangler/state", STATE, { recursive: true });

// The fake push service.
const received = [];
const fake = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    res.statusCode = req.url.startsWith("/gone") ? 410 : 201;
    res.end();
  });
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
const FAKE = `http://127.0.0.1:${fake.address().port}`;

const api = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--inspector-port", String(PORT + 1000), "--persist-to", STATE, "--var", `VAPID_PUBLIC_KEY:${VAPID_PUBLIC}`, "--var", `VAPID_PRIVATE_KEY:${VAPID_PRIVATE}`], {
  detached: true,
  stdio: "ignore",
});
const stop = () => {
  try {
    process.kill(-api.pid, "SIGTERM");
  } catch {}
  fake.close();
};
process.on("exit", stop);

const P = `http://localhost:${PORT}/api`;
for (let i = 0; i < 90; i++) {
  if (await fetch(`${P}/health`).then((r) => r.ok, () => false)) break;
  await new Promise((r) => setTimeout(r, 500));
}

/** Session against the second API (same cookies flow as smoke-lib). */
function sess() {
  let cookie = "";
  const call = async (method, path, body) => {
    const res = await fetch(P + path, { method, headers: { "X-Requested-With": "dsp-portal", Cookie: cookie, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  return {
    call,
    async login(username, password, next = "Clinic2026pass") {
      const r = await call("POST", "/auth/login", { username, password });
      if (r.data.user?.mustChangePassword) await call("POST", "/auth/password", { current: password, next });
      return r;
    },
  };
}
const admin2 = sess();
await admin2.login("smokeadmin", "Clinic2026pass");
const mk = async (body) => {
  const r = await admin2.call("POST", "/staff", body);
  const s = sess();
  await s.login(body.username, r.data.temporaryPassword);
  return s;
};

/** A "browser": its own ECDH keys and auth secret, and a decrypt for what arrives. */
function browser() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const uaPub = ecdh.getPublicKey();
  const h = (k, d) => createHmac("sha256", k).update(d).digest();
  return {
    keys: { p256dh: b64u(uaPub), auth: b64u(auth) },
    decrypt(body) {
      const salt = body.subarray(0, 16);
      const idlen = body[20];
      const asPub = body.subarray(21, 21 + idlen);
      const ct = body.subarray(21 + idlen);
      const prkKey = h(auth, ecdh.computeSecret(asPub));
      const ikm = h(prkKey, Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub, Buffer.from([1])]));
      const prk = h(salt, ikm);
      const d = createDecipheriv("aes-128-gcm", h(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16), h(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12));
      d.setAuthTag(ct.subarray(ct.length - 16));
      const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
      let end = pt.length - 1;
      while (pt[end] === 0) end--;
      check("record ends with the last-record delimiter (2)", pt[end] === 2);
      return JSON.parse(pt.subarray(0, end).toString("utf8"));
    },
  };
}

function vapidOk(headers, endpoint) {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(headers.authorization ?? "");
  if (!m || m[2] !== VAPID_PUBLIC) return false;
  const [h, c, s] = m[1].split(".");
  const raw = Buffer.from(VAPID_PUBLIC, "base64url");
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33, 65)) }, format: "jwk" });
  const claims = JSON.parse(Buffer.from(c, "base64url").toString());
  return verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")) && claims.aud === new URL(endpoint).origin && claims.exp > Date.now() / 1000 && Boolean(claims.sub);
}

const waitFor = async (pred, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const hit = received.filter(pred);
    if (hit.length) return hit;
    await new Promise((r) => setTimeout(r, 200));
  }
  return [];
};

{
  const key = await admin2.call("GET", "/push/key");
  check("push key: enabled with VAPID keys", key.data.enabled === true && key.data.publicKey === VAPID_PUBLIC, key.data);

  const desk = await mk({ name: "Portal Desk", username: "portal.desk", phone: "9700005001", role: "staff", staffType: "reception" });
  const tech = await mk({ name: "Portal Xray", username: "portal.xray", phone: "9700005002", role: "staff", staffType: "technician" });
  const deskPhone = browser();
  const deskOld = browser();
  const techPhone = browser();

  let r = await desk.call("POST", "/push/subscribe", { endpoint: "http://evil.example.com/x", keys: deskPhone.keys });
  check("subscribe refuses non-HTTPS endpoints", r.status === 422, r.data);
  r = await desk.call("POST", "/push/subscribe", { endpoint: `${FAKE}/ok/desk`, keys: { p256dh: "short", auth: deskPhone.keys.auth } });
  check("subscribe refuses a bad p256dh key", r.status === 422, r.data);
  r = await desk.call("POST", "/push/subscribe", { endpoint: `${FAKE}/ok/desk`, keys: deskPhone.keys });
  check("reception subscribes", r.status === 200 && r.data.ok === true, r.data);
  r = await desk.call("POST", "/push/subscribe", { endpoint: `${FAKE}/gone/desk-old`, keys: deskOld.keys });
  check("second device (expired at the push service)", r.status === 200, r.data);
  r = await tech.call("POST", "/push/subscribe", { endpoint: `${FAKE}/ok/tech`, keys: techPhone.keys });
  check("technician subscribes", r.status === 200, r.data);

  // Doctor (admin here) buzzes reception.
  r = await admin2.call("POST", "/buzz", { message: "Portal push test" });
  check("buzz still works with push on", r.status === 200 && r.data.id, r.data);
  const hits = await waitFor((x) => x.path === "/ok/desk");
  check("reception phone got a push for the buzz", hits.length === 1, received.map((x) => x.path));
  if (hits[0]) {
    const h = hits[0];
    check("push headers: aes128gcm, TTL, urgency high", h.headers["content-encoding"] === "aes128gcm" && Number(h.headers.ttl) > 0 && h.headers.urgency === "high", h.headers);
    check("VAPID JWT is signed with the clinic key for this push service", vapidOk(h.headers, `${FAKE}/ok/desk`), h.headers.authorization);
    const msg = deskPhone.decrypt(h.body);
    check("decrypted buzz: who is calling, message and desk link", /calling/.test(msg.title) && msg.body === "Portal push test" && msg.url === "/desk" && msg.urgent === true, msg);
  }
  check("technician (not reception) got no buzz push", !received.some((x) => x.path === "/ok/tech"));
  await waitFor((x) => x.path === "/gone/desk-old");
  await new Promise((r) => setTimeout(r, 500));
  const left = (await admin2.call("GET", "/push/key")).status === 200; // keep the session warm
  const subs = await (async () => {
    // Removed devices: check through the API by re-subscribing count (no list endpoint): use local D1.
    const { execFileSync } = await import("node:child_process");
    return JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--persist-to", STATE, "--json", "--command", "SELECT endpoint FROM push_subscriptions"], { encoding: "utf8" }))[0].results.map((x) => x.endpoint);
  })();
  check("subscription answered 410 is removed; others kept", left && !subs.some((e) => e.includes("/gone/")) && subs.some((e) => e.endsWith("/ok/desk")) && subs.some((e) => e.endsWith("/ok/tech")), subs);

  // Reception sends a patient for an X-ray: the technician's phone rings.
  const p = await desk.call("POST", "/patients", { name: "Push Patient", phone: "9700005099" });
  received.length = 0;
  r = await desk.call("POST", `/patients/${p.data.id}/send-for-tests`, { items: [{ name: "X-ray Chest PA", department: "xray" }] });
  check("send for tests with push on", r.status === 201, r.data);
  const th = await waitFor((x) => x.path === "/ok/tech");
  const tmsg = th[0] ? techPhone.decrypt(th[0].body) : null;
  check("technician got a 'new task' push with the patient's name", tmsg && /New task/.test(tmsg.title) && /Push Patient/.test(tmsg.body) && tmsg.url === "/tasks", tmsg);
  check("the sender (reception) got no push for their own task", !received.some((x) => x.path === "/ok/desk"), received.map((x) => x.path));

  // Unsubscribe: no more pushes.
  r = await tech.call("POST", "/push/unsubscribe", { endpoint: `${FAKE}/ok/tech` });
  check("unsubscribe removes the device", r.status === 200 && r.data.removed === 1, r.data);
  r = await desk.call("POST", "/push/unsubscribe", { endpoint: `${FAKE}/ok/desk` });
  r = await admin2.call("POST", "/buzz", { message: "After unsubscribe" });
  check("buzz with no subscriptions left still works", r.status === 200, r.data);
}

stop();
rmSync(STATE, { recursive: true, force: true });
done("portal");
