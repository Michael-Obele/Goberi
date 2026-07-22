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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let port: any = null;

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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function attach(p: any) {
    port = p;
    // Greet the SW with the current load state so any popup that
    // connects through the router gets the right snapshot.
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
