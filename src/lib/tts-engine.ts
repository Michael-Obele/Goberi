// Service-worker side of the TTS pipeline.
//
// Owns the Kokoro-82M ONNX model. Loads it lazily on first speak (or
// explicit load-model request), then streams sentence-by-sentence audio
// chunks back to the popup over the long-lived port.
//
// Why here and not the popup?
//   - MV3 popup context is torn down the moment the user clicks away,
//     which would kill any in-progress fetch (the 66% freeze you saw)
//     or any in-progress ORT inference.
//   - The SW survives popup close, so the model stays loaded and the
//     generation can continue. The port connection itself resets the
//     30s idle-termination timer.

import { env, KokoroTTS, TextSplitterStream } from "kokoro-js";
import type { TTSResponse } from "./tts-protocol";

// ── ONNX Runtime WASM path ────────────────────────────────
// Set local WASM paths BEFORE any Kokoro/transformers import side-effect
// runs. The nested @huggingface/transformers@3.8.1 that kokoro-js
// bundles would otherwise set ONNX_ENV.wasm.wasmPaths to a jsDelivr CDN
// URL at module init, and the extension has no host permission for that
// CDN.
{
  // `ort/` is a public/ directory copied to the extension root by WXT,
  // but browser.runtime.getURL is typed strictly for known public paths
  // so we cast through the broader `chrome.runtime` signature.
  const localOrtUrl = (
    browser.runtime as unknown as { getURL(p: string): string }
  ).getURL("ort/");
  (env as { wasmPaths: string }).wasmPaths = localOrtUrl;
}

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

// ── State ────────────────────────────────────────────────
let model: KokoroTTS | null = null;
let modelPromise: Promise<KokoroTTS> | null = null;
let currentGeneration: { cancel: () => void } | null = null;

// Latest known load progress. Kept in module state so a popup that
// reconnects mid-download can be greeted with the current percent
// instead of just "not-loaded" (which would make the UI look like the
// download restarted at 0%).
interface LoadProgress {
  loaded: number;
  total: number;
  percent: number;
}
let currentLoadProgress: LoadProgress | null = null;

export function isModelReady(): boolean {
  return model !== null;
}

/**
 * Synchronous snapshot of the current model-load state. The SW calls
 * this when a new popup port connects, so the popup immediately sees
 * whether a download is already in progress (and at what percent)
 * without having to start its own load.
 */
export function getLoadStatus(): {
  state: "ready" | "loading" | "not-loaded" | "error";
  progress: LoadProgress | null;
  hasInflight: boolean;
} {
  if (model) return { state: "ready", progress: null, hasInflight: false };
  if (modelPromise)
    return {
      state: "loading",
      progress: currentLoadProgress,
      hasInflight: true,
    };
  return {
    state: "not-loaded",
    progress: currentLoadProgress,
    hasInflight: false,
  };
}

/**
 * Lazily load the model. Idempotent — concurrent calls share a single
 * underlying `from_pretrained` promise. Progress is forwarded to both
 * the caller's callback AND stored in module state (so a popup that
 * reconnects later can read it via `getLoadStatus`).
 */
export async function ensureModel(
  onProgress: (p: LoadProgress) => void,
): Promise<KokoroTTS> {
  if (model) return model;
  if (modelPromise) return modelPromise;

  // Reset the cached progress when (re)starting a load.
  currentLoadProgress = { loaded: 0, total: 0, percent: 0 };

  modelPromise = KokoroTTS.from_pretrained(MODEL_ID, {
    dtype: "q8",
    device: "wasm",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    progress_callback: (data: any) => {
      if (data.status === "progress" && data.total > 0) {
        const p: LoadProgress = {
          loaded: data.loaded,
          total: data.total,
          percent: (data.loaded / data.total) * 100,
        };
        // Always update module state first, then forward to caller.
        currentLoadProgress = p;
        onProgress(p);
      }
    },
  });

  try {
    model = await modelPromise;
    // Load complete — drop the cached progress, it's no longer useful.
    currentLoadProgress = null;
    return model;
  } catch (err) {
    // Don't keep stale progress on error so a retry can start fresh.
    currentLoadProgress = null;
    throw err;
  } finally {
    modelPromise = null;
  }
}

/** Drop the in-memory model. Next speak() will reload from IndexedDB cache. */
export function unloadModel(): void {
  cancelGeneration();
  model = null;
}

/**
 * Stream TTS for `text`. Splits on sentence boundaries, generates each
 * sentence's audio, and fires `onChunk` as soon as each WAV is ready.
 * Audio plays in the popup while subsequent sentences are still being
 * generated — total wall time is dominated by generation, not playback.
 */
export async function streamSpeak(
  text: string,
  voice: string,
  speed: number,
  onSentenceStart: (info: {
    index: number;
    total: number;
    text: string;
  }) => void | Promise<void>,
  onChunk: (chunk: {
    index: number;
    total: number;
    text: string;
    audio: ArrayBuffer;
    mimeType: string;
  }) => void | Promise<void>,
  onDone: (info: { totalSentences: number }) => void | Promise<void>,
): Promise<void> {
  cancelGeneration();

  if (!model) {
    throw new Error("Model not loaded — call ensureModel() first");
  }

  // Split on sentence-ending punctuation. Keep the delimiter attached
  // so the model can use it for prosody.
  const sentences = text
    .match(/[^.!?\n]+[.!?\n]+\s*/g)
    ?.map((s) => s.trim())
    .filter((s) => s.length > 0) || [text];
  const total = sentences.length;

  // Cancellation flag — the async generator inside kokoro-js doesn't
  // expose a cancel() so we check this between iterations.
  let cancelled = false;
  currentGeneration = { cancel: () => (cancelled = true) };

  const splitter = new TextSplitterStream();
  // tts.stream() returns an async iterable that yields
  // { text, phonemes, audio } for each sentence. The `voice` param is
  // typed as a literal union in kokoro-js (e.g. "af_heart") so we cast
  // through `unknown` — we validate the string at the protocol boundary
  // in the popup before sending it.
  const stream = model.stream(splitter, {
    voice: voice as Parameters<KokoroTTS["stream"]>[1] extends infer O
      ? O extends { voice?: infer V }
        ? V
        : never
      : never,
    speed,
  });

  // Consumer: iterate the stream as chunks become available.
  const consume = (async () => {
    let i = 0;
    for await (const { text: chunkText, audio } of stream) {
      if (cancelled) break;

      await onSentenceStart({ index: i, total, text: chunkText });

      // RawAudio has a toBlob() that produces a WAV blob.
      const blob = audio.toBlob();
      const arrayBuffer = await blob.arrayBuffer();

      if (cancelled) break;
      await onChunk({
        index: i,
        total,
        text: chunkText,
        audio: arrayBuffer,
        mimeType: blob.type || "audio/wav",
      });
      i++;
    }
  })();

  // Producer: feed sentences into the splitter with a small delay so
  // the consumer can interleave generation and playback rather than
  // generating everything upfront.
  for (const sentence of sentences) {
    if (cancelled) break;
    splitter.push(sentence);
    // 30ms pacing — fast enough to overlap with generation, slow
    // enough that we don't fill the splitter buffer and starve the
    // consumer.
    await new Promise((r) => setTimeout(r, 30));
  }
  splitter.close();

  await consume;
  currentGeneration = null;
  if (!cancelled) await onDone({ totalSentences: total });
}

export function cancelGeneration(): void {
  currentGeneration?.cancel();
  currentGeneration = null;
}

// Re-export the response type for callers that want to construct
// messages with proper typing.
export type { TTSResponse };
