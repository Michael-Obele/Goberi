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
    // Required so ONNX Runtime's WebAssembly SIMD threading backend can
    // instantiate WASM modules. Without this the popup crashes on first play
    // with "Wasm code generation disallowed by embedder".
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    // Kokoro model weights + voice bins are streamed from HuggingFace CDN.
    // Without host_permissions the fetch is blocked silently and the model
    // never loads. LFS files come from cdn-lfs.huggingface.co.
    host_permissions: [
      "https://huggingface.co/*",
      "https://cdn-lfs.huggingface.co/*",
    ],
    // ort/ holds the ONNX Runtime WebAssembly loader (.mjs) and binary (.wasm)
    // that the popup dynamically imports. They must be reachable via the
    // extension URL for the dynamic import to resolve.
    web_accessible_resources: [
      {
        resources: ["ort/*"],
        matches: ["<all_urls>"],
      },
    ],
    browser_specific_settings: {
      gecko: {
        id: "goberi@michaelobele",
        strict_min_version: "121.0",
      },
    },
    permissions: ["activeTab", "storage", "contextMenus", "offscreen"],
  },
  vite: () => ({
    plugins: [tailwindcss()],
    // WXT already builds HTML entrypoints (popup, options) as ESM. We only
    // need to ensure that the dynamically imported ONNX .mjs loader keeps a
    // working `import.meta.url` at runtime — no special handling needed here.
  }),
  suppressWarnings: {
    firefoxDataCollection: true,
  },
});
