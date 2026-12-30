import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { execSync } from "node:child_process";

/** "4b74555 · 30 Dec" — shown in the portal menu so staff can tell which version they have. */
function appVersion() {
  let sha = "dev";
  try {
    sha = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || "dev";
  } catch {
    /* not a git checkout */
  }
  const date = new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  return `${sha} · ${date}`;
}

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(process.env.APP_VERSION ?? appVersion()) },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // A new version waits for staff to tap "Reload" (src/lib/pwa.tsx): no reload mid-bill.
      registerType: "prompt",
      includeAssets: ["icon.svg"],
      manifest: {
        name: "DSP Neuro Center · Staff",
        short_name: "DSP Staff",
        description: "Bookings and patient records for DSP Neuro Center",
        theme_color: "#15171c",
        background_color: "#f7f4ee",
        display: "standalone",
        start_url: "/",
        icons: [
          { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      },
      workbox: {
        // Never cache API responses: patient data must always come fresh from the server.
        navigateFallbackDenylist: [/^\/api\//],
        // Web push: shows buzzes and new tasks when the portal is closed (public/push-sw.js).
        importScripts: ["/push-sw.js"],
        // The camera barcode reader (≈1 MB, components/CameraScan.tsx) is fetched on first scan, not on install.
        globIgnores: ["**/*.wasm"],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/.*\.wasm$/,
            handler: "CacheFirst",
            options: { cacheName: "wasm", expiration: { maxEntries: 4, maxAgeSeconds: 365 * 86_400 }, cacheableResponse: { statuses: [0, 200] } },
          },
          {
            // Fonts (Hindi and English) are cached on first use, so the next start is fast and offline-safe.
            urlPattern: /\.woff2$/,
            handler: "CacheFirst",
            options: { cacheName: "fonts", expiration: { maxEntries: 80, maxAgeSeconds: 365 * 86_400 }, cacheableResponse: { statuses: [0, 200] } },
          },
        ],
      },
    }),
  ],
  // API_PROXY lets a second local API (another port) be used for testing.
  server: { proxy: { "/api": process.env.API_PROXY ?? "http://localhost:8787" } },
});
