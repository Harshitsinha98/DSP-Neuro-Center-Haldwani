/* Web push for the staff portal, loaded into the generated service worker
 * (vite.config.ts → workbox.importScripts). The API sends {title, body, url, tag, urgent}. */
self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { title: "DSP Staff", body: event.data ? event.data.text() : "" };
  }
  const urgent = Boolean(d.urgent);
  event.waitUntil(
    self.registration.showNotification(d.title || "DSP Staff", {
      body: d.body || "",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: d.tag || undefined,
      renotify: Boolean(d.tag),
      // A doctor's buzz stays on screen until someone acts on it.
      requireInteraction: urgent,
      vibrate: urgent ? [300, 120, 300, 120, 300] : [200, 100, 200],
      data: { url: d.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      // Bring an open portal window forward instead of opening another one. The page itself
      // decides whether to move to the link (not while something is unsaved), see Shell.tsx.
      for (const c of list) {
        if (new URL(c.url).origin === self.location.origin && "focus" in c) {
          c.postMessage({ type: "dsp-open", url });
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
