/**
 * Web push on this device: after "Turn on alerts", a buzz or a new task shows
 * a notification even when the portal is closed or the phone is in a pocket.
 * The service worker (public/push-sw.js) shows it; the API sends it.
 */
import { get, post } from "./api";

export type PushState = "unsupported" | "off" | "on" | "denied" | "disabled";

const supported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function keyBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64u.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64u.length + 3) % 4));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function registration() {
  // Not registered in dev (vite) unless devOptions are on; give up quickly.
  return Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
}

export async function pushState(): Promise<PushState> {
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const reg = await registration();
  if (!reg) return "unsupported";
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === "granted" ? "on" : "off";
}

/** Asks for permission (call from a tap) and registers this device with the API. */
export async function pushSubscribe(): Promise<PushState> {
  if (!supported()) return "unsupported";
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return perm === "denied" ? "denied" : "off";
  const key = await get<{ enabled: boolean; publicKey?: string }>("/push/key");
  // The API has no push keys yet: in-app sound and notifications still work.
  if (!key.enabled || !key.publicKey) return "disabled";
  const reg = await registration();
  if (!reg) return "unsupported";
  let sub = await reg.pushManager.getSubscription();
  const want = keyBytes(key.publicKey);
  // Keys changed on the server: the old subscription can't be used.
  const have = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
  if (sub && have && (have.length !== want.length || have.some((b, i) => b !== want[i]))) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await post("/push/subscribe", { endpoint: json.endpoint, keys: json.keys });
  return "on";
}

/** On logout: this phone should stop ringing for this person. */
export async function pushUnsubscribe() {
  if (!supported()) return;
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await post("/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}
