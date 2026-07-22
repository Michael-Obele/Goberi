// Shared protocol for the popup ↔ service-worker TTS channel.
//
// We use a long-lived `chrome.runtime.Port` (not request/response
// `sendMessage`) for two reasons:
//   1. The port connection itself counts as SW activity, which resets
//      the 30s idle-termination timer so the SW stays alive during a
//      multi-minute streaming generation.
//   2. Streaming audio chunks back is a natural fit for the port — no
//      message-size limits matter because we send one WAV chunk per
//      message.

/** Messages sent from popup → service worker. */
export type TTSRequest =
  | { type: "speak"; text: string; voice: string; speed: number }
  | { type: "stop" }
  | { type: "load-model" };

/** Messages sent from service worker → popup. */
export type TTSResponse =
  | {
      /**
       * Full model-load status snapshot, sent on port connect and
       * whenever the load state transitions (loading → ready, etc.).
       * Includes the current progress so a popup that connects mid-
       * download immediately shows the real percent.
       */
      type: "load-status";
      state: "not-loaded" | "loading" | "ready" | "error";
      progress: { loaded: number; total: number; percent: number } | null;
    }
  | { type: "model-loading" }
  | {
      type: "model-progress";
      loaded: number;
      total: number;
      percent: number;
    }
  | { type: "model-ready" }
  | {
      type: "sentence-start";
      index: number;
      total: number;
      text: string;
    }
  | {
      type: "chunk";
      index: number;
      total: number;
      text: string;
      audio: ArrayBuffer;
      mimeType: string;
    }
  | { type: "done"; totalSentences: number }
  | { type: "error"; message: string };

/** Name used when the popup opens a port to the service worker. */
export const TTS_PORT_NAME = "goberi:tts";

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
