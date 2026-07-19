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
    icons: {
      16: "icon/16.png",
      32: "icon/32.png",
      48: "icon/48.png",
      96: "icon/96.png",
      128: "icon/128.png",
    },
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
