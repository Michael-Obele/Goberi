<script lang="ts">
  import { Play, Pause, Square, LoaderCircle } from "@lucide/svelte";
  import {
    onStateChange,
    onProgress,
    onModelLoadProgress,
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
  let speed = $state(1.0);
  let articleTitle = $state("Loading…");
  let pageText = $state("");
  let error = $state("");

  // ── On mount: fetch page content ────────────────────────
  $effect(() => {
    loadPageContent();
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

<main class="w-70 p-4 font-sans text-text bg-surface select-none">
  <!-- Header -->
  <header class="flex items-baseline gap-2 mb-3">
    <h1 class="m-0 text-xl font-bold text-text">Goberi</h1>
    <span class="text-xs italic text-muted">The ear that reads</span>
  </header>

  <!-- Article title -->
  <section
    class="mb-3 p-2 bg-surface-card rounded-md border border-border-light"
  >
    <p class="m-0 text-xs text-text-secondary truncate">{articleTitle}</p>
  </section>

  <!-- Progress bar -->
  {#if !isIdle}
    <div class="mb-2">
      <div class="w-full h-1.5 bg-border-light rounded-full overflow-hidden">
        <div
          class="h-full rounded-full transition-[width] duration-200 ease-linear"
          class:bg-primary={isPlaying || isPaused}
          class:bg-muted={isLoading}
          style="width: {isLoading ? modelLoadPct : progress.percent}%"
        ></div>
      </div>
      <!-- Time display -->
      <div class="flex justify-between mt-1 text-xs text-muted">
        <span>{statusText}</span>
        {#if timeRemaining}
          <span>{timeRemaining} left</span>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Controls -->
  <section class="flex flex-col gap-3">
    <div class="flex justify-center gap-3">
      <!-- Play/Pause button -->
      <button
        class="flex items-center justify-center w-12 h-12 rounded-full border-none cursor-pointer text-xl transition-colors duration-200 disabled:opacity-40 disabled:cursor-not-allowed"
        class:bg-primary={!isPlaying}
        class:bg-primary-hover={isPlaying}
        class:text-white={true}
        class:hover:bg-primary-hover={!isPlaying}
        onclick={togglePlay}
        disabled={!pageText && isIdle}
        aria-label={isPlaying ? "Pause" : isPaused ? "Resume" : "Play"}
      >
        {#if isLoading}
          <LoaderCircle size={22} class="animate-spin" />
        {:else if isPlaying}
          <Pause size={22} />
        {:else}
          <Play size={22} />
        {/if}
      </button>

      <!-- Stop button -->
      <button
        class="flex items-center justify-center w-12 h-12 rounded-full border-none cursor-pointer text-xl transition-colors duration-200 bg-btn-stop text-btn-stop-text hover:bg-btn-stop-hover disabled:opacity-40 disabled:cursor-not-allowed"
        onclick={handleStop}
        disabled={isIdle || isLoading}
        aria-label="Stop"
      >
        <Square size={20} />
      </button>
    </div>

    <!-- Speed slider -->
    <div class="flex flex-col gap-1">
      <label for="speed-slider" class="text-xs text-muted"
        >Speed: {speed.toFixed(1)}x</label
      >
      <input
        id="speed-slider"
        type="range"
        min="0.5"
        max="2.0"
        step="0.1"
        bind:value={speed}
        class="w-full accent-primary"
      />
    </div>

    <!-- Error display -->
    {#if error}
      <p class="m-0 text-xs text-red-500">{error}</p>
    {/if}
  </section>
</main>
