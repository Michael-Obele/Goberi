import { KokoroTTS } from "kokoro-js";

export type LoadProgress = {
  loaded: number;
  total: number;
  percent: number;
};

type ProgressCallback = (progress: LoadProgress) => void;

let ttsInstance: KokoroTTS | null = null;

/**
 * Lazy-load the Kokoro TTS model. Returns the existing instance if already loaded.
 * Calls onProgress during download with { loaded, total, percent }.
 */
export async function loadTTSModel(
  onProgress?: (p: LoadProgress) => void,
): Promise<KokoroTTS> {
  if (ttsInstance) return ttsInstance;

  ttsInstance = await KokoroTTS.from_pretrained(
    "onnx-community/Kokoro-82M-v1.0-ONNX",
    {
      dtype: "q8",
      device: "wasm",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      progress_callback: (data: any) => {
        if (data.status === "progress" && data.total > 0) {
          onProgress?.({
            loaded: data.loaded,
            total: data.total,
            percent: (data.loaded / data.total) * 100,
          });
        }
      },
    },
  );

  return ttsInstance;
}

/** Check if the TTS model has been loaded. */
export function isModelLoaded(): boolean {
  return ttsInstance !== null;
}

/**
 * Generate speech audio from text.
 * @returns A WAV Blob ready to be played via <audio> or URL.createObjectURL.
 */
export async function generateSpeech(
  text: string,
  voice: string = "af_heart",
  speed: number = 1.0,
): Promise<Blob> {
  const tts = await loadTTSModel();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const audio = await (tts as any).generate(text, { voice, speed });
  return audio.toBlob();
}
