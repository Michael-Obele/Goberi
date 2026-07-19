<script lang="ts">
  import { Play, Pause, Square, LoaderCircle } from "@lucide/svelte";
  import {
    onStateChange,
    onProgress,
    onModelLoadProgress,
    getModelStatus,
    loadModel,
    speak,
    pause,
    resume,
    stop,
    formatTime,
    type PlaybackState,
    type ProgressInfo,
  } from "../../lib/audio-manager";

  // ── State ────────────────────────────────────────────────
  let playbackState = $state<PlaybackState>("idle");
  let progress = $state<ProgressInfo>({
    currentTime: 0,
    duration: 0,
    percent: 0,
    remaining: 0,
  });
  let modelLoadPct = $state(0);
  let modelDownloading = $state(false);
  let modelReady = $state(false);
  let speed = $state(1.0);
  let articleTitle = $state("Loading…");
  let pageText = $state("");
  let error = $state("");

  // ── On mount ─────────────────────────────────────────────
  $effect(() => {
    loadPageContent();
    checkModelStatus();
  });

  async function loadPageContent() {
    try {
      const [tab] = await browser.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (!tab?.id) {
        articleTitle = "No page accessible";
        return;
      }
      const resp = await browser.tabs.sendMessage(tab.id, {
        type: "goberi:extract-content",
      });
      articleTitle = (resp as any)?.title ?? "Unknown page";
      pageText = (resp as any)?.text ?? "";
    } catch {
      articleTitle = "Cannot access this page";
      pageText = "";
    }
  }

  /** Poll for model status persisted by background.ts. */
  async function checkModelStatus() {
    const status = await getModelStatus();
    if (status.status === "downloading") {
      modelDownloading = true;
      modelLoadPct = status.percent;
      // Keep polling while downloading
      const iv = setInterval(async () => {
        const s = await getModelStatus();
        if (s.status === "ready") {
          modelDownloading = false;
          modelReady = true;
          clearInterval(iv);
        } else if (s.status === "downloading") {
          modelLoadPct = s.percent;
        } else if (s.status === "error") {
          modelDownloading = false;
          clearInterval(iv);
        }
      }, 600);
    } else if (status.status === "ready") {
      modelReady = true;
    }
  }

  // ── Subscribe to audio manager events ───────────────────
  $effect(() => {
    const unsubState = onStateChange((s) => {
      playbackState = s;
      if (s === "idle") {
        progress = { currentTime: 0, duration: 0, percent: 0, remaining: 0 };
      }
    });
    const unsubProgress = onProgress((p) => {
      progress = p;
    });
    const unsubLoad = onModelLoadProgress((p) => {
      modelLoadPct = p.percent;
    });
    return () => {
      unsubState();
      unsubProgress();
      unsubLoad();
    };
  });

  // ── Derived ──────────────────────────────────────────────
  let isPlaying = $derived(playbackState === "playing");
  let isPaused = $derived(playbackState === "paused");
  let isLoading = $derived(
    playbackState === "loading-model" || playbackState === "generating",
  );
  let isIdle = $derived(playbackState === "idle");
  let showProgress = $derived(!isIdle || modelDownloading);

  let statusText = $derived.by(() => {
    switch (playbackState) {
      case "loading-model":
        return modelLoadPct > 0
          ? `Downloading model… ${Math.round(modelLoadPct)}%`
          : "Loading model…";
      case "generating":
        return "Generating speech…";
      case "playing":
      case "paused":
        return `${formatTime(progress.currentTime)} / ${formatTime(progress.duration)}`;
      default:
        if (modelDownloading) return `Preparing… ${Math.round(modelLoadPct)}%`;
        if (modelReady) return "";
        return "";
    }
  });
  let timeRemaining = $derived(
    isPlaying || isPaused ? formatTime(progress.remaining) : "",
  );

  // ── Actions ──────────────────────────────────────────────
  async function togglePlay() {
    if (isPlaying) {
      pause();
    } else if (isPaused) {
      resume();
    } else if (pageText) {
      error = "";
      try {
        await loadModel();
        await speak(pageText, "af_heart", speed);
      } catch (e) {
        error = `Failed: ${(e as Error).message}`;
        stop();
      }
    }
  }

  function handleStop() {
    stop();
  }
</script>

<main class="w-70 p-4 font-sans text-text bg-surface">
  <!-- Header -->
  <header class="flex items-center justify-between mb-3">
    <div class="flex items-baseline gap-2">
      <h1 class="m-0 text-lg font-bold text-text">Goberi</h1>
      <span class="text-[10px] italic text-muted">The ear that reads</span>
    </div>
    <!-- Model status badge -->
    {#if modelReady}
      <span
        class="text-[10px] px-1.5 py-0.5 rounded-full bg-primary-subtle text-primary font-medium"
      >
        Ready
      </span>
    {:else if modelDownloading}
      <span class="text-[10px] px-1.5 py-0.5 rounded-full bg-primary-subtle text-warning font-medium">
        {Math.round(modelLoadPct)}%
      </span>
    {/if}
  </header>

  <!-- Article title -->
  <section
    class="mb-3 p-2.5 bg-surface-card rounded-lg border border-border-light"
  >
    <p class="m-0 text-xs text-text-secondary truncate">{articleTitle}</p>
  </section>

  <!-- Progress bar (visible during playback or model download) -->
  {#if showProgress}
    <div class="mb-3">
      <div class="w-full h-1 bg-border-light rounded-full overflow-hidden">
        <div
          class="h-full rounded-full transition-[width] duration-200 ease-linear"
          class:bg-primary={!modelDownloading}
          class:bg-warning={modelDownloading}
          style="width: {modelDownloading ? modelLoadPct : progress.percent}%"
        ></div>
      </div>
      <div class="flex justify-between mt-1 text-[10px] text-muted">
        <span>{statusText}</span>
        {#if timeRemaining}
          <span>{timeRemaining} left</span>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Controls -->
  <section class="flex flex-col gap-3">
    <div class="flex justify-center gap-4">
      <!-- Play/Pause button -->
      <button
        class="flex items-center justify-center w-12 h-12 rounded-full border-none cursor-pointer transition-all duration-200 disabled:opacity-30 disabled:cursor-not-allowed shadow-lg"
        class:bg-primary={!isPlaying}
        class:bg-primary-hover={isPlaying}
        class:text-white={true}
        class:hover:bg-primary-hover={!isPlaying}
        class:hover:scale-105={!isPlaying}
        class:active:scale-95={true}
        onclick={togglePlay}
        disabled={!pageText && isIdle}
        aria-label={isPlaying ? "Pause" : isPaused ? "Resume" : "Play"}
      >
        {#if isLoading}
          <LoaderCircle size={22} class="animate-spin" />
        {:else if isPlaying}
          <Pause size={22} />
        {:else}
          <Play size={22} class="ml-0.5" />
        {/if}
      </button>

      <!-- Stop button -->
      <button
        class="flex items-center justify-center w-12 h-12 rounded-full border-none cursor-pointer transition-all duration-200 bg-btn-stop text-btn-stop-text hover:bg-btn-stop-hover hover:scale-105 active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed shadow-lg"
        onclick={handleStop}
        disabled={isIdle || isLoading}
        aria-label="Stop"
      >
        <Square size={18} />
      </button>
    </div>

    <!-- Speed slider -->
    <div class="flex flex-col gap-1.5">
      <div class="flex justify-between items-center">
        <label for="speed-slider" class="text-xs text-muted"
          >Speed</label
        >
        <span class="text-xs font-medium text-text-secondary"
          >{speed.toFixed(1)}x</span
        >
      </div>
      <div class="relative">
        <input
          id="speed-slider"
          type="range"
          min="0.5"
          max="2.0"
          step="0.1"
          bind:value={speed}
          class="w-full accent-primary appearance-none h-1 rounded-full bg-border-light outline-none cursor-pointer
            [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow-md
            [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-none [&::-moz-range-thumb]:bg-primary [&::-moz-range-thumb]:shadow-md"
        />
      </div>
    </div>

    <!-- Error display -->
    {#if error}
      <div class="p-2 rounded-md bg-primary-subtle border border-error/20">
        <p class="m-0 text-xs text-error">{error}</p>
      </div>
    {/if}
  </section>
</main>
