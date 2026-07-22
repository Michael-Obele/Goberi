// Popup-side TTS client.
//
// Owns:
//   - A long-lived `chrome.runtime.Port` connection to the service
//     worker. The port is what keeps the SW alive during generation.
//   - A FIFO queue of audio chunks arriving from the SW.
//   - One `HTMLAudioElement` that plays the head of the queue.
//
// The component subscribes to `onState` / `onProgress` to drive its UI.

import { TTS_PORT_NAME, type TTSResponse } from "./tts-protocol";

export type ClientState =
  | { kind: "idle" }
  | { kind: "connecting" }
  | { kind: "loading-model"; percent: number }
  | { kind: "model-ready" }
  | {
      kind: "generating";
      current: number;
      total: number;
      sentence: string;
    }
  | {
      kind: "playing";
      current: number;
      total: number;
      sentence: string;
    }
  | {
      kind: "paused";
      current: number;
      total: number;
      sentence: string;
    }
  | { kind: "done" }
  | { kind: "error"; message: string };

export interface TTSClientEvents {
  onState: (state: ClientState) => void;
}

interface QueuedChunk {
  index: number;
  total: number;
  sentence: string;
  url: string; // ObjectURL — must be revoked when consumed
  blob: Blob;
}

export class TTSClient {
  // WXT exposes the cross-browser `browser` global, but the MV3 port
  // type isn't in @types/firefox-webext-browser. Use the structural
  // shape we actually need.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private port: any = null;
  private queue: QueuedChunk[] = [];
  private currentAudio: HTMLAudioElement | null = null;
  private paused = false;
  private disconnected = false;

  // Snapshot of the currently-playing chunk so we can rebuild a
  // "paused at X / Y" state on pause.
  private currentChunkIndex = 0;
  private currentChunkTotal = 0;
  private currentChunkSentence = "";

  constructor(private events: TTSClientEvents) {
    this.events.onState({ kind: "connecting" });
    this.connect();
  }

  /** Tear down the port and any in-flight audio. */
  destroy() {
    this.disconnected = true;
    if (this.port) {
      try {
        this.port.disconnect();
      } catch {
        /* already gone */
      }
      this.port = null;
    }
    this.stopAudio();
  }

  /** Open the port and wire up message handling. */
  private connect() {
    try {
      this.port = browser.runtime.connect({ name: TTS_PORT_NAME });
    } catch (err) {
      this.events.onState({
        kind: "error",
        message: `Could not connect to background: ${(err as Error).message}`,
      });
      return;
    }

    this.port.onMessage.addListener((msg: TTSResponse) =>
      this.handleMessage(msg),
    );
    this.port.onDisconnect.addListener(() => {
      // SW died or was restarted. We reset to idle; the user can click
      // play again and the next connect will trigger a model reload.
      this.port = null;
      if (!this.disconnected) {
        this.events.onState({ kind: "idle" });
        // Attempt to reconnect on the next user action.
      }
    });
  }

  private reconnectIfNeeded() {
    if (!this.port && !this.disconnected) {
      this.connect();
    }
  }

  private handleMessage(msg: TTSResponse) {
    switch (msg.type) {
      case "load-status": {
        // Authoritative snapshot from the SW — sent on connect and on
        // state transitions. Reflects whatever the SW is doing right
        // now, even if the popup was closed for the start of the load.
        switch (msg.state) {
          case "ready":
            this.events.onState({ kind: "model-ready" });
            break;
          case "loading":
            this.events.onState({
              kind: "loading-model",
              percent: msg.progress?.percent ?? 0,
            });
            break;
          case "not-loaded":
            // Don't downgrade the UI if we're already showing
            // something more specific (e.g. model-ready) — only
            // reset if the popup has no meaningful state yet.
            this.events.onState({ kind: "idle" });
            break;
          case "error":
            this.events.onState({
              kind: "error",
              message: "Model failed to load",
            });
            break;
        }
        break;
      }

      case "model-loading":
        this.events.onState({ kind: "loading-model", percent: 0 });
        break;

      case "model-progress":
        this.events.onState({
          kind: "loading-model",
          percent: msg.percent,
        });
        break;

      case "model-ready":
        this.events.onState({ kind: "model-ready" });
        break;

      case "sentence-start":
        this.events.onState({
          kind: "generating",
          current: msg.index + 1,
          total: msg.total,
          sentence: msg.text,
        });
        break;

      case "chunk": {
        const blob = new Blob([msg.audio], { type: msg.mimeType });
        const url = URL.createObjectURL(blob);
        this.queue.push({
          index: msg.index,
          total: msg.total,
          sentence: msg.text,
          url,
          blob,
        });
        // Auto-start playback if not paused and nothing's playing.
        if (!this.currentAudio && !this.paused) {
          this.playNext();
        }
        break;
      }

      case "done":
        // Playback will end naturally when the queue drains.
        break;

      case "error":
        this.stopAudio();
        this.events.onState({ kind: "error", message: msg.message });
        break;
    }
  }

  private playNext() {
    if (this.paused) return;
    const next = this.queue.shift();
    if (!next) {
      this.events.onState({ kind: "done" });
      return;
    }

    this.events.onState({
      kind: "playing",
      current: next.index + 1,
      total: next.total,
      sentence: next.sentence,
    });
    this.currentChunkIndex = next.index + 1;
    this.currentChunkTotal = next.total;
    this.currentChunkSentence = next.sentence;

    const audio = new Audio(next.url);
    this.currentAudio = audio;

    const advance = () => {
      URL.revokeObjectURL(next.url);
      this.currentAudio = null;
      this.playNext();
    };

    audio.onended = advance;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    audio.onerror = (_e: any) => {
      console.warn("Audio chunk failed to play", next.index);
      advance();
    };

    audio.play().catch((err) => {
      console.error("audio.play() rejected", err);
      advance();
    });
  }

  private stopAudio() {
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.src = "";
      this.currentAudio = null;
    }
    for (const q of this.queue) {
      URL.revokeObjectURL(q.url);
    }
    this.queue = [];
  }

  // ── Public actions (called by the popup UI) ──────────────

  /** Begin streaming playback of `text`. Cancels anything in flight. */
  speak(text: string, voice: string, speed: number) {
    this.reconnectIfNeeded();
    this.stopAudio();
    this.events.onState({ kind: "idle" });
    try {
      this.port?.postMessage({ type: "speak", text, voice, speed });
    } catch (err) {
      this.events.onState({
        kind: "error",
        message: (err as Error).message,
      });
    }
  }

  pause() {
    if (!this.currentAudio || this.paused) return;
    this.currentAudio.pause();
    this.paused = true;
    // Snapshot the current playback position so the UI can show it.
    const idx = this.currentChunkIndex;
    const total = this.currentChunkTotal;
    const sentence = this.currentChunkSentence;
    this.events.onState({ kind: "paused", current: idx, total, sentence });
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.currentAudio) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (this.currentAudio as any).play()?.catch(() => {
        // Fall through — playNext() will start the next chunk.
      });
    } else {
      this.playNext();
    }
  }

  stop() {
    try {
      this.port?.postMessage({ type: "stop" });
    } catch {
      /* SW may be gone */
    }
    this.stopAudio();
    this.paused = false;
    this.events.onState({ kind: "idle" });
  }
}
