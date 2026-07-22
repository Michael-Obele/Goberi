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
  return !!(
    c &&
    c.offscreen &&
    typeof c.offscreen.createDocument === "function"
  );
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bridges = new Map<any, ReturnType<typeof bridgePorts>>();

  // Single shared host port — the offscreen doc only needs to
  // service one inbound port; the SW demuxes. If the offscreen
  // doc reconnects (idle-killed), we re-attach it to all bridges.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let hostPort: any = null;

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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let activePort: any = null;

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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function attach(p: any) {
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
