---
title: Goberi TTS Architecture v2 — Offscreen Document for Chrome MV3
status: approved
date: 2026-07-21
owner: "@michaelobele"
tags:
  - architecture
  - tts
  - kokoro
  - chrome-mv3
  - firefox-mv2
  - offscreen-document
  - wxt
  - browser-extension
related_issues:
  - "Chrome MV3 service worker: import() is disallowed on ServiceWorkerGlobalScope"
  - "Popup reopens at 0% during model download"
  - "Speech generation freezes the UI"
supersedes: previous SW-as-TTS-host design
---

# Goberi TTS Architecture v2

## Problem

Kokoro-82M ONNX runs in-browser via `kokoro-js`, which depends on
`@huggingface/transformers@3.x`. To initialise the ONNX runtime,
transformers.js does `import(".../ort-wasm-simd-threaded.jsep.mjs")`.

**The W3C spec forbids dynamic `import()` in `ServiceWorkerGlobalScope`
([W3C/ServiceWorker#1356](https://github.com/w3c/ServiceWorker/issues/1356)).**
This applies in **every browser**:

| Context | Dynamic `import()` |
|---|---|
| Service worker (Chrome MV3, Firefox MV3) | ❌ forbidden by spec |
| Background page (Firefox MV2) | ✅ allowed |
| Offscreen document (Chrome 109+) | ✅ allowed |
| Extension pages (popup, options, new tab) | ✅ allowed |
| Content scripts | ✅ allowed |

The previous design (Sprint 2) hosted the TTS model directly in the
service worker, which works in Firefox MV2 but **fails in Chrome MV3**
with the exact error the user reported:

```
Failed: no available backend found. ERR: [wasm] TypeError:
import() is disallowed on ServiceWorkerGlobalScope by the HTML
specification.
```

A workaround-incompatible architectural change is required. This
document captures the approved design and the constraints behind it.

## Constraints

1. **Cross-browser** — single codebase must work in Chrome MV3, Firefox
   MV2, and Firefox MV3. Today we ship both (`bun run build` and
   `bun run build:firefox`).
2. **TTS survives popup close** — the user expects audio to keep
   playing when they click away from the toolbar icon. The popup is
   ephemeral; the TTS host must not be.
3. **Standard popup UX** — small toolbar popup, not a detached window
   or side panel.
4. **No duplication of compute** — the model (≈80MB ONNX, several
   seconds to instantiate) must be loaded once and re-used across
   sessions, not reloaded on every popup open.
5. **Progress must be honest** — when the popup reopens mid-download
   it should show the real percent, not 0% as if it restarted.

## Approved Design

### Architecture: thin SW router + offscreen document

```
┌─────────────────────────────────────────────────────────────┐
│  Popup (App.svelte)                                          │
│  ─────────────────                                           │
│  Pure UI. No kokoro. No ONNX.                                │
│  Opens long-lived Port "goberi:tts" to the SW.               │
│  Plays audio chunks via <audio> elements.                   │
│  Shows progress / state from port messages.                  │
└─────────────────────────────────────────────────────────────┘
                          │
                          │ chrome.runtime.Port
                          ▼
┌─────────────────────────────────────────────────────────────┐
│  Service worker (background.ts)                              │
│  ─────────────────────────────                               │
│  Thin message router. Owns offscreen doc lifecycle.          │
│                                                               │
│  1. onConnect from popup:                                    │
│     a. Call ensureOffscreen() (createDocument if needed)     │
│     b. Open a port to the offscreen doc named                │
│        "goberi:tts-host"                                     │
│     c. Greet popup with current load snapshot                │
│        (read from offscreen via the host port)               │
│  2. Forward messages: popup ↔ host                          │
│  3. Re-create offscreen doc if it was killed idle            │
│  4. Context menu "Read Aloud" still lives here               │
│                                                               │
│  ── Firefox MV2 / MV3 ──                                     │
│  The SW itself is the TTS host. No offscreen doc.            │
│  (Background pages / MV3 SWs in Firefox allow import()       │
│  for the MV2 path; for MV3 the host pattern will mirror the   │
│  Chrome offscreen path once Firefox ships a stable API.)      │
└─────────────────────────────────────────────────────────────┘
                          │
                          │ chrome.runtime.connect from offscreen
                          ▼
┌─────────────────────────────────────────────────────────────┐
│  Offscreen document (offscreen.ts)  —  Chrome MV3 only       │
│  ──────────────────────────────────────────────             │
│  Owns the Kokoro-82M ONNX model. Loads it lazily.            │
│  Streams sentence-by-sentence audio chunks back via port.    │
│  Tracks load progress in module state.                       │
│  Can do dynamic import() — ORT WASM loads cleanly.           │
│  Has DOM access if we ever want to render anything.          │
└─────────────────────────────────────────────────────────────┘
```

### Why this satisfies the constraints

| Constraint | How |
|---|---|
| Cross-browser | TTS engine code is identical on Chrome MV3 and Firefox MV2; only the **wrapping** entrypoint differs (`offscreen.ts` vs `background.ts`). Detected at build time via WXT per-browser output. |
| TTS survives popup close | Offscreen doc (Chrome) and background page (Firefox MV2) both outlive the popup. Audio is generated on the offscreen side and shipped as `ArrayBuffer` over the port; the popup just plays. |
| Standard popup UX | Popup is unchanged — a Svelte SPA that opens to the toolbar icon. |
| No duplication of compute | The TTS host keeps the model in module-level state. When the popup disconnects, the host stays warm. When the popup reconnects (same host instance), the model is reused. |
| Honest progress | The host exposes a synchronous `getLoadStatus()` that reads from a module-level `currentLoadProgress` updated by the `progress_callback` of `KokoroTTS.from_pretrained`. The SW queries this on every popup connect and forwards the snapshot. |

### Components

#### 1. `src/lib/tts-engine.ts` (existing, modified)

Pure TTS logic. No knowledge of `chrome.*` APIs, no `defineBackground`,
no `defineUnlistedScript`. Exports:

```ts
// State
export function isModelReady(): boolean;
export function getLoadStatus(): { state, progress, hasInflight };
export function unloadModel(): void;

// Actions
export function ensureModel(onProgress): Promise<KokoroTTS>;
export function streamSpeak(text, voice, speed, hooks): Promise<void>;
export function cancelGeneration(): void;
```

This file is imported by **both** `background.ts` (Firefox MV2 path) and
`offscreen.ts` (Chrome MV3 path). The fact that the W3C spec forbids
`import()` in a SW does not affect Firefox MV2 background pages.

#### 2. `src/entrypoints/offscreen.ts` (new)

```ts
import { ensureModel, streamSpeak, getLoadStatus, ... } from "../lib/tts-engine";
import { TTS_HOST_PORT_NAME, type TTSRequest, type TTSResponse } from "../lib/tts-protocol";

export default defineUnlistedScript(() => {
  // 1. Open a port to "self" (the SW) named "goberi:tts-host".
  // 2. Listen for TTSRequest messages (speak, stop, load-model, ping).
  // 3. Call into tts-engine and forward TTSResponse messages back.
});
```

This is a `defineUnlistedScript` because WXT does not have a dedicated
"offscreen" entrypoint type. The corresponding HTML file is
`src/entrypoints/offscreen.html` which contains just the script tag.

#### 3. `src/entrypoints/offscreen.html` (new)

```html
<!doctype html>
<html><head><title>Goberi TTS Host</title></head>
<body><script type="module" src="./offscreen.ts"></script></body>
</html>
```

This file is whitelisted as a web-accessible resource so the SW can
load it. It's also referenced in the `chrome.offscreen.createDocument`
`url` parameter.

#### 4. `src/entrypoints/background.ts` (modified)

Becomes a thin router. Responsibilities:

- Context menu (unchanged).
- On `onConnect` from popup with name `goberi:tts`:
  - Call `ensureOffscreenDocument("offscreen.html")`.
  - Open a port to the offscreen with name `goberi:tts-host`.
  - Bridge the two ports: every popup message goes to the host, every
    host message goes to the popup.
- On `onConnect` from offscreen with name `goberi:tts-host`:
  - Hand the port to the bridge.
- On Firefox MV2/MV3, skip the offscreen step entirely; the SW IS
  the host.

Detection: at the top of `background.ts` we check
`typeof chrome !== "undefined" && chrome.offscreen !== undefined`.
If present → router mode. If absent → host mode.

#### 5. `src/entrypoints/popup/App.svelte` (no change)

Already a pure UI. The `TTSClient` already opens a port; no further
changes needed.

#### 6. `src/lib/tts-client.ts` (no change)

Already port-agnostic.

#### 7. `src/lib/tts-protocol.ts` (no change)

Already correct.

#### 8. `wxt.config.ts` (modified)

Add the `offscreen` permission. Add `offscreen.html` to
`web_accessible_resources` so the SW can reference it.

```ts
manifest: {
  permissions: ["activeTab", "storage", "contextMenus", "offscreen"],
  web_accessible_resources: [
    { resources: ["ort/*", "offscreen.html"], matches: ["<all_urls>"] },
  ],
}
```

### Data Flow: Popup clicks Play

1. User clicks Play in `App.svelte`.
2. `TTSClient.speak(text, voice, speed)` posts `{ type: "speak", ... }`
   on port `goberi:tts`.
3. SW receives the port message. If in router mode:
   - It already has the host port open from step 1 of the connection.
   - Forwards the message to the host port.
4. Host (`offscreen.ts`) receives the message. If model is not ready,
   it calls `ensureModel()` and forwards `model-progress` messages back.
5. Once model is ready, host calls `streamSpeak()` and sends
   `sentence-start` and `chunk` (with `ArrayBuffer` audio) messages
   back through the host port.
6. SW forwards each host message to the popup port.
7. Popup `TTSClient` plays audio via `<audio>` element.
8. User clicks Stop: popup sends `stop` → SW forwards to host → host
   calls `cancelGeneration()`.

### Edge cases

**Offscreen doc was killed (Chrome idle timeout, browser restart)**
SW `ensureOffscreenDocument()` calls `chrome.runtime.getContexts()` to
check if the doc is alive. If not, `createDocument()`. The host
initialises fresh (model is re-loaded from IndexedDB cache; the
`progress_callback` fires again from 0% and the UI reflects it).

**Two popups open at once** (e.g. user opens the toolbar popup in
two windows). Each gets its own port. The SW bridges both to the same
host port. The host serves both popups the same audio chunks. The
second popup sees the current load status. If both popups issue
`stop`, the host cancels the in-flight generation. If one issues
`stop` and the other doesn't, we have a design question — for the
first cut, `stop` from any popup is treated as a global stop. Future
enhancement: per-popup sessions via port routing keys.

**Firefox MV2 background script restart** Background pages in MV2
can be unloaded by the browser, losing module-level state. The model
would need to be re-loaded. This is acceptable: `getLoadStatus()`
returns `not-loaded` after restart, the SW falls back to host mode,
and the UI shows the download progress again. (HuggingFace serves
range requests, so the second download starts from the cached bytes
in IndexedDB and is much faster.)

### Error handling

- Model load failure (network error, bad file) → host sends
  `{ type: "error", message }` → SW forwards to popup → popup shows
  error state with Retry button.
- Offscreen creation failure (`chrome.offscreen.createDocument`
  rejected) → SW falls back to a degraded mode: it shows a "Chrome
  version too old" message in the popup.
- Audio playback error (`<audio>` element fails to play a chunk) →
  log + advance to next chunk, same as current behaviour.

### Testing strategy

- **Unit tests** (no real browser): the `tts-engine` module can be
  exercised with a stubbed `kokoro-js` import. The state machine
  (`getLoadStatus`, cancel semantics) is pure enough to test.
- **Integration tests** (real browser): load the unpacked extension in
  Chrome 116+ and Firefox 121+. Verify:
  1. Model loads on first Play.
  2. Closing the popup mid-generation does NOT stop the generation.
  3. Reopening the popup shows the real progress (not 0%).
  4. Stop button cancels generation cleanly.
  5. Context menu "Read Aloud" populates the popup with selected
     text.
- **Build matrix** (already in place):
  - `bun run build` → `chrome-mv3` (uses offscreen)
  - `bun run build:firefox` → `firefox-mv2` (uses background)

### Migration path

1. **Phase 1** (this design): add offscreen doc, leave Firefox path
   untouched. Ship `chrome-mv3` build.
2. **Phase 2** (later): migrate Firefox MV2 users to MV3 once stable,
   use the same offscreen pattern (when Firefox ships its equivalent
   API or we use the WXT abstraction).
3. **Phase 3** (later): remove the `tts-engine` import from
   `background.ts` entirely; the host lives only in the offscreen
   doc on all platforms.

## Risks

| Risk | Mitigation |
|---|---|
| Offscreen docs have a tighter CSP than extension pages; the `ort-wasm-simd-threaded.jsep.mjs` import might fail. | Add `offscreen.html` to `web_accessible_resources`. The `content_security_policy.extension_pages` already includes `'wasm-unsafe-eval'`. Verify by loading the unpacked extension. |
| `chrome.offscreen.createDocument` rejects with "Only one offscreen document may exist" if SW re-creates after idle kill. | Use the `setupOffscreenDocument` pattern (singleton `creating` promise) so concurrent callers await the same creation. |
| Audio playback continues even if the popup closes — but the user wanted to stop. The Stop button lives in the popup, so they can't stop it. | The popup also exposes the Stop button as a keyboard shortcut (Esc). And: any click on the Goberi toolbar icon while audio is playing reopens the popup, which can Stop. Acceptable for v1. |
| ArrayBuffer copy over the port for every audio chunk adds latency. | Benchmark. WAV chunks are ~50KB; structured-clone is microseconds. If this becomes an issue we can switch to `port.postMessage(buf, [buf])` (transfer) without changing the protocol. |

## Open questions

- **Should the offscreen doc do the audio playback too?** It has a
  DOM (it's an `HTMLDocument`). Playing audio from the offscreen
  side would let us drop the `<audio>` elements from the popup and
  reduce port traffic. **Decision: no, for v1.** The popup already
  works for audio and gains nothing from this; the architectural
  simplicity is worth the ~50KB/chunk copy.
- **Should the context menu bypass the popup entirely and start
  speaking in the offscreen doc?** The user could select text on
  any page, right-click → Read Aloud, and audio would start without
  even opening the popup. **Decision: defer to a follow-up.** The
  current behaviour (forward to popup, popup speaks) is intuitive
  and gives the user a Stop control.
- **Firefox MV3 strategy once stable.** Firefox has had offscreen
  docs in a flag for a while. WXT abstracts this — when stable we
  can use the same `offscreen.ts` entrypoint on both browsers.

## What stays the same

- `src/lib/tts-protocol.ts` — message types are unchanged.
- `src/lib/tts-client.ts` — popup-side TTSClient is unchanged.
- `src/entrypoints/popup/App.svelte` — pure UI, unchanged.
- `src/entrypoints/content.ts` — extracts page text, unchanged.
- `public/ort/*` — WASM files, unchanged.
- `wxt.config.ts` — only adds the `offscreen` permission and a web-
  accessible-resources entry for `offscreen.html`.

## What is removed

- The current `background.ts` `tts-engine` imports and `streamSpeak`
  call. The SW no longer owns the model.
- The current `background.ts` direct TTS protocol. The SW only routes.

## Success criteria

- [ ] `bun run check` — 0 errors, 0 warnings.
- [ ] `bun run build` produces a working Chrome MV3 build.
- [ ] `bun run build:firefox` produces a working Firefox MV2 build.
- [ ] Loading the unpacked Chrome build:
  - First Play downloads the model with visible progress.
  - Closing the popup mid-generation does NOT cancel generation.
  - Reopening the popup during download shows the real percent.
  - Reopening the popup after download shows "Ready".
  - Stop button works.
  - Context menu "Read Aloud" populates the popup.
- [ ] Loading the unpacked Firefox build:
  - Same behaviour (uses background page instead of offscreen doc).
- [ ] Svelte autofixer — 0 issues on App.svelte.
- [ ] `bun run check` on the final tree.
- [ ] A new "Architecture" section in `README.md` linking here.
