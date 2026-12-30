/**
 * Shared helpers for the area smoke tests (scripts/smoke-area-*.mjs).
 * They run after smoke.mjs and smoke-workflow.mjs on the same fresh database;
 * the admin's password is already Clinic2026pass.
 */
export const B = process.env.API ?? "http://localhost:8787/api";
let failures = 0;
export const check = (label, cond, extra) => {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.log(`  FAIL ${label}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 500));
  }
};
export const done = (name) => {
  console.log(failures ? `\n${failures} ${name} check(s) failed` : `\nAll ${name} checks passed`);
  process.exit(failures ? 1 : 0);
};
export function session() {
  let cookie = "";
  const call = async (method, path, body, isForm = false) => {
    const res = await fetch(B + path, {
      method,
      headers: { "X-Requested-With": "dsp-portal", Cookie: cookie, ...(body && !isForm ? { "Content-Type": "application/json" } : {}) },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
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
/** Logged-in admin session. */
export async function adminSession() {
  const s = session();
  await s.login(process.env.ADMIN_USER ?? "smokeadmin", "Clinic2026pass");
  return s;
}
/** Create a staff/doctor account (unique username) and return a logged-in session. */
export async function makeUser(admin, body) {
  const r = await admin.call("POST", "/staff", body);
  if (r.status !== 201 && r.status !== 200) throw new Error(`create ${body.username}: ${r.status} ${JSON.stringify(r.data)}`);
  const s = session();
  await s.login(body.username, r.data.temporaryPassword);
  return Object.assign(s, { id: r.data.id });
}
/** Local D1 query (read or write) for test setup. */
export async function sql(q) {
  const { execFileSync } = await import("node:child_process");
  return JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "dsp_neuro", "--local", "--persist-to", process.env.SMOKE_STATE ?? ".wrangler/state", "--json", "--command", q], { encoding: "utf8" }))[0].results;
}
export const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
