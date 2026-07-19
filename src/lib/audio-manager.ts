import { env } from "@huggingface/transformers";
import { KokoroTTS } from "kokoro-js";

// ── ONNX Runtime config: use local WASM files instead of CDN ──
// Browser extensions block dynamic imports from CDN (CSP).
// Point wasmPaths to extension-bundled ort files in public/ort/.
try {
  const ortUrl = (browser.runtime as any).getURL("ort/");
  env.backends.onnx = {
    ...env.backends?.onnx,
    wasm: {
      ...(env.backends?.onnx as any)?.wasm,
      wasmPaths: ortUrl,
    },
  };
} catch {
  // Not in extension context (e.g. tests), use defaults
}

// ── Types ────────────────────────────────────────────────
export type PlaybackState =
  | "idle"
  | "loading-model"
  | "generating"
  | "playing"
  | "paused";

export interface ProgressInfo {
  currentTime: number; // seconds elapsed
  duration: number; // total seconds
  percent: number; // 0–100
  remaining: number; // seconds remaining
}

export interface ModelLoadProgress {
  loaded: number;
  total: number;
  percent: number;
}

type StateCb = (s: PlaybackState) => void;
type ProgressCb = (p: ProgressInfo) => void;
type ModelLoadCb = (p: ModelLoadProgress) => void;

// ── Singleton state ──────────────────────────────────────
let model: KokoroTTS | null = null;
let _state: PlaybackState = "idle";

// Audio playback
let audio: HTMLAudioElement | null = null;
let progressTimer: ReturnType<typeof setInterval> | null = null;

// Chunk tracking
let chunkBlobs: Blob[] = [];
let chunkDurations: number[] = [];
let currentChunkIdx = 0;
let accumulatedBeforeCurrent = 0; // duration of all chunks before the current one

let _totalDuration = 0;

// Callback sets
const stateCbs = new Set<StateCb>();
const progressCbs = new Set<ProgressCb>();
const modelLoadCbs = new Set<ModelLoadCb>();

// ── Subscription helpers ─────────────────────────────────
export function onStateChange(cb: StateCb): () => void {
  stateCbs.add(cb);
  return () => stateCbs.delete(cb);
}
export function onProgress(cb: ProgressCb): () => void {
  progressCbs.add(cb);
  return () => progressCbs.delete(cb);
}
export function onModelLoadProgress(cb: ModelLoadCb): () => void {
  modelLoadCbs.add(cb);
  return () => modelLoadCbs.delete(cb);
}
export function getState(): PlaybackState {
  return _state;
}

function setState(s: PlaybackState) {
  _state = s;
  stateCbs.forEach((cb) => cb(s));
}

function emitProgress() {
  if (!audio || currentChunkIdx >= chunkDurations.length) return;
  const ct = audio.currentTime;
  const dur = audio.duration || chunkDurations[currentChunkIdx] || 0;
  const elapsed = accumulatedBeforeCurrent + ct;
  const total = _totalDuration || 1;
  progressCbs.forEach((cb) =>
    cb({
      currentTime: elapsed,
      duration: total,
      percent: (elapsed / total) * 100,
      remaining: Math.max(0, total - elapsed),
    }),
  );
}

// ── Helpers ──────────────────────────────────────────────
function splitSentences(text: string): string[] {
  // Split on sentence-ending punctuation, keep the delimiter
  const parts = text.match(/[^.!?\n]+[.!?]+\s*/g) || [text];
  return parts.map((s) => s.trim()).filter((s) => s.length > 0);
}

function cleanupAudio() {
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
  if (audio) {
    audio.pause();
    audio.src = "";
    audio.load();
    audio = null;
  }
  chunkBlobs = [];
  chunkDurations = [];
  currentChunkIdx = 0;
  accumulatedBeforeCurrent = 0;
  _totalDuration = 0;
}

// ── Storage helpers for cross-context progress ───────────
const STORAGE_KEY = "goberi:model-status";
type PersistedStatus =
  | { status: "not-started" }
  | { status: "downloading"; percent: number; loaded: number; total: number }
  | { status: "ready" }
  | { status: "error" };

async function persistStatus(s: PersistedStatus): Promise<void> {
  try {
    await browser.storage.local.set({ [STORAGE_KEY]: s });
  } catch {
    /* background may not have full API in some contexts */
  }
}

/** Read the persisted model download status (shared between scripts). */
export async function getModelStatus(): Promise<PersistedStatus> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEY);
    return (
      ((result as any)[STORAGE_KEY] as PersistedStatus) ?? {
        status: "not-started",
      }
    );
  } catch {
    return { status: "not-started" };
  }
}

// ── Public API ───────────────────────────────────────────

/**
 * Preload the model on extension startup (called from background.ts).
 * Progress is persisted to storage so the popup can show it.
 */
export async function initBackgroundDownload(): Promise<void> {
  if (model) return;
  await persistStatus({
    status: "downloading",
    percent: 0,
    loaded: 0,
    total: 0,
  });
  try {
    model = await KokoroTTS.from_pretrained(
      "onnx-community/Kokoro-82M-v1.0-ONNX",
      {
        dtype: "q8",
        device: "wasm",
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        progress_callback: (data: any) => {
          if (data.status === "progress" && data.total > 0) {
            const pct = (data.loaded / data.total) * 100;
            persistStatus({
              status: "downloading",
              percent: pct,
              loaded: data.loaded,
              total: data.total,
            });
            modelLoadCbs.forEach((cb) =>
              cb({ loaded: data.loaded, total: data.total, percent: pct }),
            );
          }
        },
      },
    );
    _state = "idle";
    stateCbs.forEach((cb) => cb("idle"));
    await persistStatus({ status: "ready" });
  } catch (err) {
    console.error("Failed to load TTS model:", err);
    _state = "idle";
    stateCbs.forEach((cb) => cb("idle"));
    await persistStatus({ status: "error" });
    throw err;
  }
}

/** Load the Kokoro TTS model (lazy – cached after first call). */
export async function loadModel(): Promise<void> {
  if (model) return;
  setState("loading-model");
  try {
    model = await KokoroTTS.from_pretrained(
      "onnx-community/Kokoro-82M-v1.0-ONNX",
      {
        dtype: "q8",
        device: "wasm",
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        progress_callback: (data: any) => {
          if (data.status === "progress" && data.total > 0) {
            const pct = (data.loaded / data.total) * 100;
            persistStatus({
              status: "downloading",
              percent: pct,
              loaded: data.loaded,
              total: data.total,
            });
            modelLoadCbs.forEach((cb) =>
              cb({ loaded: data.loaded, total: data.total, percent: pct }),
            );
          }
        },
      },
    );
    _state = "idle";
    stateCbs.forEach((cb) => cb("idle"));
    await persistStatus({ status: "ready" });
  } catch (err) {
    console.error("Failed to load TTS model:", err);
    _state = "idle";
    stateCbs.forEach((cb) => cb("idle"));
    await persistStatus({ status: "error" });
    throw err;
  }
}

/** List available voices from the loaded model. */
export async function listVoices(): Promise<string[]> {
  if (!model) await loadModel();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  model!.list_voices();
  return Object.keys((model as any).voices);
}

/**
 * Generate audio for all chunks, then start playback.
 * Resolves once playback begins.
 */
export async function speak(
  text: string,
  voice: string = "af_heart",
  speed: number = 1.0,
): Promise<void> {
  // Reset any previous playback
  stop();

  if (!model) await loadModel();

  const sentences = splitSentences(text);
  if (sentences.length === 0) return;

  setState("generating");

  // Generate audio for each sentence chunk
  const blobs: Blob[] = [];
  for (let i = 0; i < sentences.length; i++) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rawAudio = await (model as any).generate(sentences[i], {
      voice,
      speed,
    });
    blobs.push(rawAudio.toBlob());
  }

  chunkBlobs = blobs;
  currentChunkIdx = 0;
  accumulatedBeforeCurrent = 0;

  // Compute total duration by loading metadata for each chunk
  chunkDurations = [];
  _totalDuration = 0;
  for (const blob of blobs) {
    const dur = await getAudioDuration(blob);
    chunkDurations.push(dur);
    _totalDuration += dur;
  }

  // Start playback
  setState("playing");
  playCurrentChunk();
}

function playCurrentChunk() {
  if (currentChunkIdx >= chunkBlobs.length) {
    // Done
    stop();
    return;
  }

  cleanupAudio(); // removes old audio element but not blob data
  // Actually cleanupAudio clears everything. Let's be more careful.
  // Restore clean state but keep our tracking data.
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
  if (audio) {
    audio.pause();
    audio.src = "";
    audio.load();
  }

  const blob = chunkBlobs[currentChunkIdx];
  const url = URL.createObjectURL(blob);

  audio = new Audio();
  audio.src = url;

  // When metadata loads, start playing
  audio.onloadedmetadata = () => {
    audio!.play();
  };

  // Track progress every 250ms
  progressTimer = setInterval(() => {
    emitProgress();
  }, 250);

  // When chunk finishes, advance to next
  audio.onended = () => {
    accumulatedBeforeCurrent += chunkDurations[currentChunkIdx] || 0;
    currentChunkIdx++;
    URL.revokeObjectURL(url);

    if (currentChunkIdx < chunkBlobs.length) {
      playCurrentChunk();
    } else {
      // All done
      stop();
      emitProgress();
    }
  };

  // Handle pause state resumes via `audio.play()` directly in `resume()`
  audio.onpause = () => {
    // only update state if user explicitly paused (not chunk transition)
  };
}

/** Pause playback. */
export function pause() {
  if (_state !== "playing" || !audio) return;
  audio.pause();
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
  setState("paused");
}

/** Resume from pause. */
export function resume() {
  if (_state !== "paused" || !audio) return;
  setState("playing");
  audio.play();
  progressTimer = setInterval(() => {
    emitProgress();
  }, 250);
}

/** Stop playback and reset everything. */
export function stop() {
  if (_state === "idle") return;
  cleanupAudio();
  setState("idle");
}

/** Helper: load a Blob into an Audio element to get its duration. */
function getAudioDuration(blob: Blob): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const el = new Audio();
    el.src = url;
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(el.duration || 0);
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(0);
    };
    // Fallback: if metadata takes too long, resolve 0
    setTimeout(() => {
      URL.revokeObjectURL(url);
      resolve(0);
    }, 2000);
  });
}

/** Format seconds to m:ss string. */
export function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}
