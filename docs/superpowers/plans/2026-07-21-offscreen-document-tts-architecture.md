# Goberi TTS v2 — Offscreen Document Architecture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the Kokoro-82M TTS host out of the MV3 service worker (which can't do dynamic `import()` per the W3C spec) into a Chrome offscreen document, while keeping the background-page path working for Firefox MV2 — all from one codebase.

**Architecture:** The service worker becomes a thin port router on Chrome MV3, owning the offscreen document's lifecycle and bridging ports between popup ↔ offscreen. On Firefox MV2 the service worker IS the host (no offscreen API). `tts-engine.ts` is the shared pure module imported by both hosts. The popup UI does not change.

**Tech Stack:** WXT 0.20+, Svelte 5, TypeScript 5, `kokoro-js@1.2.1`, `@huggingface/transformers@3.8.1` (transitive via kokoro), `chrome.offscreen` API (Chrome 109+).

---

## Global Constraints

- Browser targets: Chrome MV3 (109+), Firefox MV2 (current Gecko). Single code, two outputs.
- WXT `defineUnlistedScript` for the offscreen entrypoint (WXT has no first-class offscreen type).
- Dynamic `import()` is **forbidden** in `ServiceWorkerGlobalScope` — never import kokoro/transformers/ONNX runtime from `background.ts`. They must be imported from `offscreen.ts` (Chrome) or background page (Firefox MV2 — allowed there).
- `web_accessible_resources` already includes `ort/*`; this plan extends it to include `offscreen.html`.
- CSP `extension_pages` must keep `'wasm-unsafe-eval'` for the ONNX WASM runtime.
- `host_permissions` already include `huggingface.co/*` and `cdn-lfs.huggingface.co/*` — required for the model download.
- Popup → SW port name is `goberi:tts` (unchanged). New host port name is `goberi:tts-host`.
- `tts-engine.ts` API surface (`isModelReady`, `getLoadStatus`, `ensureModel`, `streamSpeak`, `cancelGeneration`, `unloadModel`) is **frozen** by Sprint 2; do not change it.
- `tts-client.ts` and `App.svelte` are **frozen**; the design must not require changes there.
- Commit after every task. Conventional Commits. Subject ≤50 chars.

---

## Task 1: Manifest — `offscreen` permission + `offscreen.html` WAR entry

**Files:**
- Modify: `wxt.config.ts:14-46`

**Interfaces:**
- Consumes: existing `manifest` object
- Produces: manifest that includes `"offscreen"` in `permissions` and `["ort/*", "offscreen.html"]` in `web_accessible_resources[0].resources`

- [ ] **Step 1: Add the `offscreen` permission**

Edit `wxt.config.ts` so the `permissions` array includes `"offscreen"`. The current value is:
```ts
permissions: ["activeTab", "storage", "contextMenus"],
```
Replace with:
```ts
permissions: ["activeTab", "storage", "contextMenus", "offscreen"],
```

- [ ] **Step 2: Extend `web_accessible_resources`**

In the same file, the `web_accessible_resources` array currently has one entry. Extend the first entry's `resources`:
```ts
web_accessible_resources: [
  {
    resources: ["ort/*", "offscreen.html"],
    matches: ["<all_urls>"],
  },
],
```

- [ ] **Step 3: Verify TypeScript still compiles**

Run: `bun run check`
Expected: `svelte-check found 0 errors and 0 warnings`

- [ ] **Step 4: Verify Chrome build still produces the same ort files**

Run: `bun run build`
Expected: `.output/chrome-mv3/ort/ort-wasm-simd-threaded.jsep.mjs` and `.output/chrome-mv3/ort/ort-wasm-simd-threaded.jsep.wasm` still exist.

- [ ] **Step 5: Commit**

```bash
cd /home/node/Documents/GitHub/Goberi
git add wxt.config.ts
git commit -m "feat(manifest): add offscreen permission and WAR entry"
```

---

## Task 2: Create `src/entrypoints/offscreen.html`

**Files:**
- Create: `src/entrypoints/offscreen.html`

**Interfaces:**
- Consumes: none
- Produces: static HTML page that loads `offscreen.ts` as an ES module

WXT's `defineUnlistedScript` expects a sibling HTML file that loads the script.

- [ ] **Step 1: Create the file**

Create `src/entrypoints/offscreen.html` with this exact content:
```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Goberi TTS Host</title>
  </head>
  <body>
    <script type="module" src="./offscreen.ts"></script>
  </body>
</html>
```

- [ ] **Step 2: Verify WXT picks up the entrypoint**

Run: `bun run build 2>&1 | grep -E "(offscreen|error)" | head -20`
Expected: WXT should mention the offscreen entrypoint in the build output OR silently include it. (WXT may not name it explicitly; we'll verify in Task 5 after the TS file exists.)

- [ ] **Step 3: Commit**

```bash
cd /home/node/Documents/GitHub/Goberi
git add src/entrypoints/offscreen.html
git commit -m "feat(offscreen): add static HTML loader for TTS host"
```

---

## Task 3: Add host port constants and request types to `tts-protocol.ts`

**Files:**
- Modify: `src/lib/tts-protocol.ts`

**Interfaces:**
- Consumes: existing `TTSRequest`, `TTSResponse`, `TTS_PORT_NAME`
- Produces: new `TTS_HOST_PORT_NAME` constant and the host-facing request/response types (same shape as `TTSRequest`/`TTSResponse`, since the SW just forwards verbatim)

The host port carries the **same message types** as the popup port — the SW is a dumb pipe. We just need a new constant and a type alias for documentation.

- [ ] **Step 1: Add the host port constant**

In `src/lib/tts-protocol.ts`, after the existing `TTS_PORT_NAME` export, add:
```ts
/**
 * Name used by the TTS host (offscreen document on Chrome MV3, or
 * background page on Firefox MV2) when it opens a port to itself
 * that the SW uses to route popup messages. The SW owns this port;
 * the host is a passive listener.
 */
export const TTS_HOST_PORT_NAME = "goberi:tts-host";

/** Same shape as TTSRequest — kept as a separate type for documentation. */
export type TTSHostRequest = TTSRequest;

/** Same shape as TTSResponse — kept as a separate type for documentation. */
export type TTSHostResponse = TTSResponse;
```

- [ ] **Step 2: Verify TypeScript still compiles**

Run: `bun run check`
Expected: `svelte-check found 0 errors and 0 warnings`

- [ ] **Step 3: Commit**

```bash
cd /home/node/Documents/GitHub/Goberi
git add src/lib/tts-protocol.ts
git commit -m "feat(protocol): add TTS_HOST_PORT_NAME and host message aliases"
```

---

## Task 4: Extract port-bridging logic into `src/lib/offscreen-bridge.ts`

**Files:**
- Create: `src/lib/offscreen-bridge.ts`

**Interfaces:**
- Consumes: two `chrome.runtime.Port` instances (popup ↔ host)
- Produces: a `dispose()` function that tears down the bridge

The bridge is the simplest possible message forwarder. Pure function-of-state, no `defineBackground` / `defineUnlistedScript` imports. This is what makes router mode in the SW trivial.

- [ ] **Step 1: Create the file with the bridge implementation**

Create `src/lib/offscreen-bridge.ts` with this exact content:
```ts
// Bidirectional port bridge. Used by the SW when it's in router
// mode: one port is connected to the popup (name "goberi:tts"),
// the other to the offscreen host (name "goberi:tts-host").
//
// All messages are forwarded verbatim. Disposing the bridge
// removes the listeners (the ports themselves stay alive — the
// popup or host decides when to close them).

export interface BridgePorts {
  /** Port to the popup. May be `null` if the popup hasn't connected yet. */
  popup: chrome.runtime.Port | null;
  /** Port to the host. May be `null` if the host isn't ready yet. */
  host: chrome.runtime.Port | null;
}

export type Dispose = () => void;

/**
 * Bridge two ports. Returns a `dispose` function that removes
 * the listeners. Either port may be set later via the returned
 * setters — useful when the popup connects before the offscreen
 * doc has finished spinning up.
 */
export function bridgePorts(initial: BridgePorts): {
  setPopup: (p: chrome.runtime.Port | null) => void;
  setHost: (p: chrome.runtime.Port | null) => void;
  dispose: Dispose;
} {
  let popup: chrome.runtime.Port | null = initial.popup;
  let host: chrome.runtime.Port | null = initial.host;
  let disposed = false;

  function safeSend(p: chrome.runtime.Port | null, msg: unknown) {
    if (!p) return;
    try {
      p.postMessage(msg);
    } catch {
      // Port closed mid-send. The onDisconnect listener on the
      // receiving end will clean up.
    }
  }

  function popupListener(msg: unknown) {
    safeSend(host, msg);
  }
  function hostListener(msg: unknown) {
    safeSend(popup, msg);
  }

  function attachPopup(p: chrome.runtime.Port) {
    popup?.onMessage.removeListener(popupListener);
    popup = p;
    popup.onMessage.addListener(popupListener);
  }
  function attachHost(p: chrome.runtime.Port) {
    host?.onMessage.removeListener(hostListener);
    host = p;
    host.onMessage.addListener(hostListener);
  }

  if (popup) attachPopup(popup);
  if (host) attachHost(host);

  return {
    setPopup(p) {
      if (disposed) return;
      attachPopup(p);
    },
    setHost(p) {
      if (disposed) return;
      attachHost(p);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      popup?.onMessage.removeListener(popupListener);
      host?.onMessage.removeListener(hostListener);
    },
  };
}
```

- [ ] **Step 2: Verify TypeScript compiles**

Run: `bun run check`
Expected: `svelte-check found 0 errors and 0 warnings`. The `chrome.runtime.Port` type comes from `@types/chrome` which WXT already pulls in.

- [ ] **Step 3: Commit**

```bash
cd /home/node/Documents/GitHub/Goberi
git add src/lib/offscreen-bridge.ts
git commit -m "feat(bridge): extract pure port-bridging logic for SW router mode"
```

---

## Task 5: Create `src/entrypoints/offscreen.ts` — the TTS host

**Files:**
- Create: `src/entrypoints/offscreen.ts`

**Interfaces:**
- Consumes: `tts-engine` (the frozen API), `TTS_HOST_PORT_NAME` from protocol
- Produces: an unlisted script that opens a port to the SW named `TTS_HOST_PORT_NAME` and dispatches messages to the engine

This file is the duplicate of the current TTS-handling portion of `background.ts`. It's identical to what the SW does today on Firefox, just running in an offscreen document on Chrome.

- [ ] **Step 1: Create the offscreen host**

Create `src/entrypoints/offscreen.ts` with this exact content:
```ts
// Goberi TTS host (Chrome MV3 offscreen document).
//
// On Chrome MV3 the service worker cannot do dynamic `import()` (see
// W3C ServiceWorker#1356) which the ONNX runtime needs to load its
// WASM loader. The offscreen document can. So we put kokoro here and
// let the SW be a thin port router that bridges popup ↔ host.
//
// On Firefox MV2 the background page does the same job (background
// pages allow dynamic import()) and the equivalent code lives in
// background.ts. See docs/plans/2026-07-21-offscreen-document-tts-
// architecture-design.md for context.

import {
  cancelGeneration,
  ensureModel,
  getLoadStatus,
  streamSpeak,
} from "../lib/tts-engine";
import {
  TTS_HOST_PORT_NAME,
  type TTSHostRequest,
  type TTSHostResponse,
} from "../lib/tts-protocol";

export default defineUnlistedScript(() => {
  console.log("Goberi TTS host ready (offscreen document)");

  let port: chrome.runtime.Port | null = null;

  function send(response: TTSHostResponse) {
    if (!port) return;
    try {
      port.postMessage(response);
    } catch {
      // SW dropped the port. We'll re-attach on the next onConnect.
    }
  }

  function sendLoadStatus() {
    const s = getLoadStatus();
    send({ type: "load-status", state: s.state, progress: s.progress });
  }

  function attach(p: chrome.runtime.Port) {
    port = p;
    // Greet the SW with the current load state so any popup that
    // connects through us gets the right snapshot.
    sendLoadStatus();

    p.onMessage.addListener(async (msg: TTSHostRequest) => {
      try {
        if (msg.type === "stop") {
          cancelGeneration();
          return;
        }
        if (msg.type === "load-model") {
          await ensureModel((p) => {
            send({
              type: "model-progress",
              loaded: p.loaded,
              total: p.total,
              percent: p.percent,
            });
          });
          sendLoadStatus();
          return;
        }
        if (msg.type === "speak") {
          if (getLoadStatus().state !== "ready") {
            try {
              await ensureModel((p) => {
                send({
                  type: "model-progress",
                  loaded: p.loaded,
                  total: p.total,
                  percent: p.percent,
                });
              });
            } catch (err) {
              send({ type: "error", message: (err as Error).message });
              return;
            }
            send({ type: "model-ready" });
          }

          await streamSpeak(
            msg.text,
            msg.voice,
            msg.speed,
            (info) => send({ type: "sentence-start", ...info }),
            (chunk) => send({ type: "chunk", ...chunk }),
            (info) => send({ type: "done", ...info }),
          );
        }
      } catch (err) {
        send({ type: "error", message: (err as Error).message });
      }
    });

    p.onDisconnect.addListener(() => {
      if (port === p) port = null;
    });
  }

  browser.runtime.onConnect.addListener((p) => {
    if (p.name === TTS_HOST_PORT_NAME) attach(p);
  });
});
```

- [ ] **Step 2: Verify TypeScript compiles**

Run: `bun run check`
Expected: `svelte-check found 0 errors and 0 warnings`

- [ ] **Step 3: Verify Chrome build emits the offscreen file**

Run: `bun run build && ls .output/chrome-mv3/offscreen* 2>&1`
Expected: `.output/chrome-mv3/offscreen.html` exists. (WXT will also emit a `offscreen.js` script that's loaded by the HTML.)

- [ ] **Step 4: Verify Firefox build does NOT include the offscreen entrypoint**

Run: `bun run build:firefox && ls .output/firefox-mv2/ 2>&1 | head -20`
Expected: No `offscreen.*` in the firefox-mv2 output. Firefox MV2 still uses the background page as the host.

- [ ] **Step 5: Commit**

```bash
cd /home/node/Documents/GitHub/Goberi
git add src/entrypoints/offscreen.ts
git commit -m "feat(offscreen): create TTS host as unlisted script"
```

---

## Task 6: Refactor `background.ts` — router on Chrome, host on Firefox

**Files:**
- Modify: `src/entrypoints/background.ts`

**Interfaces:**
- Consumes: `chrome.offscreen` (if present), `TTS_PORT_NAME`, `TTS_HOST_PORT_NAME`, `bridgePorts` from offscreen-bridge, `tts-engine` for Firefox path
- Produces: a SW that auto-detects runtime and either routes or hosts

This is the biggest single task. Detection is by `typeof chrome !== "undefined" && typeof chrome.offscreen?.createDocument === "function"`.

- [ ] **Step 1: Replace `background.ts` with the router/host split**

Replace the entire content of `src/entrypoints/background.ts` with:
```ts
// Goberi service worker.
//
// Two runtime modes, selected at module init by feature detection:
//
//   1. Router mode (Chrome MV3): The SW owns the offscreen document
//      lifecycle, opens a host port to it, and bridges messages
//      between the popup and the host. TTS work happens in the
//      offscreen document because MV3 service workers can't do
//      dynamic import() (W3C ServiceWorker#1356).
//
//   2. Host mode (Firefox MV2): The SW IS the TTS host. Firefox
//      background pages allow dynamic import() so we run kokoro
//      directly here. The TTS code is the same as in offscreen.ts.
//
// Both modes share the popup-facing port name "goberi:tts". The
// popup is unchanged.

import { bridgePorts } from "../lib/offscreen-bridge";
import {
  cancelGeneration,
  ensureModel,
  getLoadStatus,
  streamSpeak,
  unloadModel,
} from "../lib/tts-engine";
import {
  TTS_HOST_PORT_NAME,
  TTS_PORT_NAME,
  type TTSHostRequest,
  type TTSHostResponse,
} from "../lib/tts-protocol";

// ── Runtime detection ────────────────────────────────────
// `chrome.offscreen` is Chrome 109+. Firefox doesn't have it. We
// duck-type rather than check the user agent so this works on
// every browser regardless of build target.
function isRouterMode(): boolean {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c = (globalThis as any).chrome;
  return !!(c && c.offscreen && typeof c.offscreen.createDocument === "function");
}

// ── Offscreen document lifecycle (router mode only) ──────
let offscreenCreating: Promise<void> | null = null;

async function ensureOffscreenDocument(path: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c = (globalThis as any).chrome;
  if (!c?.offscreen) return;

  const url = c.runtime.getURL(path);
  const existing = await c.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url],
  });
  if (existing.length > 0) return;

  if (offscreenCreating) {
    await offscreenCreating;
    return;
  }
  offscreenCreating = c.offscreen
    .createDocument({
      url: path,
      // "WORKER" reason: we want to keep the document alive across
      // multiple generation requests, and we may spawn workers from
      // it. (Chrome 113+.) If the host doesn't actually use workers
      // this is still valid.
      reasons: ["WORKER"],
      justification:
        "Run the Kokoro-82M ONNX model in a context that supports dynamic import().",
    })
    .finally(() => {
      offscreenCreating = null;
    });
  await offscreenCreating;
}

export default defineBackground(() => {
  console.log("Goberi background service worker ready", {
    id: browser.runtime.id,
    mode: isRouterMode() ? "router" : "host",
  });

  // ── Context menu (shared) ─────────────────────────────
  browser.contextMenus.create({
    id: "goberi-read-selection",
    title: "Read Aloud with Goberi",
    contexts: ["selection"],
  });
  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === "goberi-read-selection" && tab?.id) {
      browser.tabs.sendMessage(tab.id, {
        type: "goberi:read-selection",
        text: info.selectionText,
      });
    }
  });

  if (isRouterMode()) {
    setupRouter();
  } else {
    setupHost();
  }

  self.addEventListener("beforeunload", () => {
    cancelGeneration();
    unloadModel();
  });
});

// ── Router mode (Chrome MV3) ─────────────────────────────
//
// Each popup opens a port named "goberi:tts". We ensure the
// offscreen doc exists, then open a "goberi:tts-host" port to it,
// and bridge the two. Each popup gets its own bridge instance.

function setupRouter() {
  // popupPort -> { bridge -> hostPort }. One bridge per popup.
  const bridges = new Map<
    chrome.runtime.Port,
    ReturnType<typeof bridgePorts>
  >();

  // Single shared host port — the offscreen doc only needs to
  // service one inbound port; the SW demuxes. If the offscreen
  // doc reconnects (idle-killed), we re-attach it to all bridges.
  let hostPort: chrome.runtime.Port | null = null;

  async function openHostPort() {
    await ensureOffscreenDocument("offscreen.html");
    hostPort = browser.runtime.connect({ name: TTS_HOST_PORT_NAME });
    for (const b of bridges.values()) b.setHost(hostPort);
  }

  browser.runtime.onConnect.addListener(async (p) => {
    if (p.name === TTS_PORT_NAME) {
      // A new popup. Bridge it to the host port (creating it if
      // necessary).
      const bridge = bridgePorts({ popup: p, host: hostPort });
      bridges.set(p, bridge);
      p.onDisconnect.addListener(() => {
        bridge.dispose();
        bridges.delete(p);
      });
      if (!hostPort) {
        // Don't await — let the popup send its first message in
        // parallel with the host port being opened.
        openHostPort().catch((err) => {
          console.error("Failed to open host port", err);
        });
      }
      return;
    }
    if (p.name === TTS_HOST_PORT_NAME) {
      // The offscreen doc reconnected (cold start or after idle
      // kill). Re-attach it to all existing bridges.
      hostPort = p;
      for (const b of bridges.values()) b.setHost(hostPort);
      p.onDisconnect.addListener(() => {
        if (hostPort === p) hostPort = null;
      });
    }
  });
}

// ── Host mode (Firefox MV2) ──────────────────────────────
//
// The SW owns the model directly. Same code as offscreen.ts, but
// the "host port" here is just the inbound port from the popup
// (no need to connect back to ourselves).

function setupHost() {
  let activePort: chrome.runtime.Port | null = null;

  function send(response: TTSHostResponse) {
    if (!activePort) return;
    try {
      activePort.postMessage(response);
    } catch {
      // Port closed mid-send. onDisconnect will fire next.
    }
  }

  function sendLoadStatus() {
    const s = getLoadStatus();
    send({ type: "load-status", state: s.state, progress: s.progress });
  }

  function attach(p: chrome.runtime.Port) {
    activePort = p;
    sendLoadStatus();

    p.onMessage.addListener(async (msg: TTSHostRequest) => {
      try {
        if (msg.type === "stop") {
          cancelGeneration();
          return;
        }
        if (msg.type === "load-model") {
          await ensureModel((p) => {
            send({
              type: "model-progress",
              loaded: p.loaded,
              total: p.total,
              percent: p.percent,
            });
          });
          sendLoadStatus();
          return;
        }
        if (msg.type === "speak") {
          if (getLoadStatus().state !== "ready") {
            try {
              await ensureModel((p) => {
                send({
                  type: "model-progress",
                  loaded: p.loaded,
                  total: p.total,
                  percent: p.percent,
                });
              });
            } catch (err) {
              send({ type: "error", message: (err as Error).message });
              return;
            }
            send({ type: "model-ready" });
          }

          await streamSpeak(
            msg.text,
            msg.voice,
            msg.speed,
            (info) => send({ type: "sentence-start", ...info }),
            (chunk) => send({ type: "chunk", ...chunk }),
            (info) => send({ type: "done", ...info }),
          );
        }
      } catch (err) {
        send({ type: "error", message: (err as Error).message });
      }
    });

    p.onDisconnect.addListener(() => {
      if (activePort === p) activePort = null;
    });
  }

  browser.runtime.onConnect.addListener((p) => {
    if (p.name === TTS_PORT_NAME) attach(p);
  });
}
```

- [ ] **Step 2: Verify TypeScript compiles**

Run: `bun run check`
Expected: `svelte-check found 0 errors and 0 warnings`

- [ ] **Step 3: Build for Chrome**

Run: `bun run build`
Expected: Build succeeds, no new warnings. The chrome-mv3 output should now include `offscreen.html` and a `offscreen.js` script.

- [ ] **Step 4: Build for Firefox**

Run: `bun run build:firefox`
Expected: Build succeeds. The firefox-mv2 output should NOT include `offscreen.*` (the SW is the host, so the unlisted script isn't needed).

- [ ] **Step 5: Verify the generated Chrome manifest includes the offscreen permission**

Run: `cat .output/chrome-mv3/manifest.json | grep -E "offscreen|permissions"`
Expected:
```json
"permissions":["activeTab","storage","contextMenus","offscreen"],
```
and `web_accessible_resources` should include `offscreen.html`.

- [ ] **Step 6: Commit**

```bash
cd /home/node/Documents/GitHub/Goberi
git add src/entrypoints/background.ts
git commit -m "refactor(background): router mode on Chrome MV3, host mode on Firefox"
```

---

## Task 7: Add architecture section to `README.md`

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: existing README
- Produces: an "Architecture" section linking to the design doc

- [ ] **Step 1: Add the Architecture section**

Find a good insertion point (after the "What" intro, before the installation/usage section). Add:
```markdown
## Architecture

The TTS pipeline runs in different contexts depending on the browser, from a single codebase:

- **Chrome MV3 (109+):** Service worker is a thin port router. TTS host lives in an offscreen document because MV3 service workers cannot do dynamic `import()` ([W3C ServiceWorker#1356](https://github.com/w3c/ServiceWorker/issues/1356)), which the ONNX runtime needs.
- **Firefox MV2:** Service worker / background page is the TTS host directly (background pages allow dynamic `import()`).

The popup UI is unchanged. The model is loaded once, cached in IndexedDB by `@huggingface/transformers`, and reused across popup open/close cycles.

See [`docs/plans/2026-07-21-offscreen-document-tts-architecture-design.md`](docs/plans/2026-07-21-offscreen-document-tts-architecture-design.md) for the full design rationale and edge-case analysis.
```

- [ ] **Step 2: Verify the section renders sensibly (visual check)**

Run: `grep -A 12 "## Architecture" README.md`
Expected: The new section is present with the link.

- [ ] **Step 3: Commit**

```bash
cd /home/node/Documents/GitHub/Goberi
git add README.md
git commit -m "docs(readme): link to TTS architecture design"
```

---

## Task 8: Final verification

**Files:** none modified

- [ ] **Step 1: TypeScript clean**

Run: `bun run check`
Expected: `svelte-check found 0 errors and 0 warnings`

- [ ] **Step 2: Chrome build clean**

Run: `bun run build`
Expected: Build succeeds. `.output/chrome-mv3/` contains `offscreen.html`, `offscreen.js`, `ort/`, and the standard extension files. Manifest has the `offscreen` permission.

- [ ] **Step 3: Firefox build clean**

Run: `bun run build:firefox`
Expected: Build succeeds. `.output/firefox-mv2/` does NOT contain `offscreen.*`. Manifest does NOT have the `offscreen` permission (Firefox ignores it but cleaner to omit).

- [ ] **Step 4: Manifest sanity check (Chrome)**

Run: `cat .output/chrome-mv3/manifest.json`
Expected: `manifest_version: 3`, `"permissions": [..., "offscreen"]`, `web_accessible_resources[0].resources` includes `offscreen.html`.

- [ ] **Step 5: Manifest sanity check (Firefox)**

Run: `cat .output/firefox-mv2/manifest.json`
Expected: `manifest_version: 2` (Firefox MV2), no `offscreen` permission, no `web_accessible_resources` (Firefox MV2 uses different exposure).

- [ ] **Step 6: Commit (only if Step 1-5 uncovered a fix)**

If no fix was needed, skip the commit. If you had to fix something, commit it as a `chore: final verification` or appropriate type.

- [ ] **Step 7: Summary commit message**

After all tasks are done, push the branch and update the design doc's "Status" field to "implemented" via a small follow-up commit.

---

## Self-Review

**Spec coverage check** (per the skill's self-review step):

| Spec requirement | Task |
|---|---|
| Offscreen doc created in router mode | T6 (`ensureOffscreenDocument`) |
| Popup ↔ host message bridging | T4 (bridge), T6 (`bridgePorts` call) |
| Single-codebase across Chrome MV3 + Firefox MV2 | T6 (runtime detection), T5 + T6 (shared logic) |
| TTS survives popup close | T6 (host port stays alive), T5 (host state in module) |
| Standard popup UX | No change to App.svelte (frozen) |
| No duplication of compute | T6 (host state in module, popup disconnect doesn't drop model) |
| Honest progress on reconnect | T5 (`sendLoadStatus()`), T3 (load-status message type already in protocol) |
| `offscreen` permission | T1 |
| `web_accessible_resources` includes offscreen.html | T1 |
| Documentation | T7 |
| Final build verification | T8 |

**Placeholder scan:** No TBDs, no "implement later", no "similar to task N". All code blocks are complete.

**Type consistency:**
- `TTS_PORT_NAME` / `TTS_HOST_PORT_NAME` introduced in T3, used in T5 and T6. ✓
- `TTSHostRequest` / `TTSHostResponse` introduced in T3, used in T5 and T6. ✓
- `bridgePorts` introduced in T4, used in T6. ✓
- `tts-engine` API frozen by spec, not modified. ✓
- `tts-client` / `App.svelte` frozen by spec, not modified. ✓

No inconsistencies found.

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-07-21-offscreen-document-tts-architecture.md`. Two execution options:

1. **Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration
2. **Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints

Which approach?
