import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://dspneurocenter.in",
  trailingSlash: "ignore",
  integrations: [
    react(),
    sitemap({
      i18n: { defaultLocale: "hi", locales: { hi: "hi-IN", en: "en-IN" } },
      filter: (page) => !page.includes("/booking") && !page.includes("/lab-bill"),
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
