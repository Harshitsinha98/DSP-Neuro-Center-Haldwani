import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://dspneurocenter.com",
  trailingSlash: "ignore",
  integrations: [
    react(),
    sitemap({
      i18n: { defaultLocale: "hi", locales: { hi: "hi-IN", en: "en-IN" } },
      // Patient-only pages are noindex, so keep them out of the sitemap too.
      filter: (page) => !["/booking", "/my-bookings", "/bill", "/lab-bill", "/rx"].some((p) => new URL(page).pathname.replace(/^\/en/, "").startsWith(p)),
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
    server: {
      // In development the booking API runs on wrangler dev.
      proxy: { "/api": "http://localhost:8787" },
    },
  },
});
