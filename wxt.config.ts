import { defineConfig } from "wxt";
import tailwindcss from "@tailwindcss/vite";

// See https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: "src",
  modules: ["@wxt-dev/module-svelte"],
  manifest: {
    name: "Goberi",
    description:
      "Free, offline text-to-speech — reads web pages aloud with natural neural voices.",
    version: "0.1.0",
    browser_specific_settings: {
      gecko: {
        id: "goberi@michaelobele",
        strict_min_version: "121.0",
      },
    },
    permissions: ["activeTab", "storage", "contextMenus"],
  },
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  suppressWarnings: {
    firefoxDataCollection: true,
  },
});
