<script lang="ts">
  import { Play, Pause, Square, LoaderCircle, RefreshCw } from "@lucide/svelte";
  import { onDestroy } from "svelte";
  import { TTSClient, type ClientState } from "../../lib/tts-client";

  // ── State ────────────────────────────────────────────────
  // Note: we deliberately do NOT name this `state` — that would shadow
  // the Svelte 5 `$state` rune and the compiler treats the variable
  // itself as a store, which breaks reactivity.
  // The `as ClientState` cast widens the inferred literal type to the
  // full union so `kind === "playing"` etc. type-check in derived
  // expressions. Svelte 5's $state rune does not accept type args.
  let ttsState: ClientState = $state({ kind: "idle" } as ClientState);
  let articleTitle = $state("Loading…");
  let pageText = $state("");
  let speed = $state(1.0);
  let error = $state("");

  // The single TTS client for this popup lifetime. The underlying port
  // connection keeps the service worker alive during generation.
  const client = new TTSClient({
    onState: (s) => {
      ttsState = s;
      error = s.kind === "error" ? s.message : "";
    },
  });

  onDestroy(() => client.destroy());

  // ── Page content ─────────────────────────────────────────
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
      articleTitle = (resp as { title?: string })?.title ?? "Unknown page";
      pageText = (resp as { text?: string })?.text ?? "";
    } catch {
      articleTitle = "Cannot access this page";
      pageText = "";
    }
  }

  // ── Derived UI bits ──────────────────────────────────────
  let isPlaying = $derived(ttsState.kind === "playing");
  let isPaused = $derived(ttsState.kind === "paused");
  let isGenerating = $derived(ttsState.kind === "generating");
  let isLoadingModel = $derived(ttsState.kind === "loading-model");
  let isBusy = $derived(
    isLoadingModel || isGenerating || ttsState.kind === "connecting",
  );
  let modelReady = $derived(
    ttsState.kind === "model-ready" ||
      isPlaying ||
      isPaused ||
      isGenerating ||
      ttsState.kind === "done",
  );

  /** "Downloading 42%", "Playing 5 / 27", etc. */
  let progressLabel = $derived.by(() => {
    switch (ttsState.kind) {
      case "loading-model":
        return `Downloading model… ${Math.round(ttsState.percent)}%`;
      case "generating":
        return `Generating ${ttsState.current} / ${ttsState.total}…`;
      case "playing":
        return `Playing ${ttsState.current} / ${ttsState.total}`;
      case "paused":
        return `Paused at ${ttsState.current} / ${ttsState.total}`;
      case "done":
        return "Done";
      default:
        return "";
    }
  });

  let progressSentence = $derived.by(() => {
    if (
      ttsState.kind === "generating" ||
      ttsState.kind === "playing" ||
      ttsState.kind === "paused"
    ) {
      return ttsState.sentence;
    }
    return "";
  });

  let progressPct = $derived.by(() => {
    if (ttsState.kind === "loading-model") return ttsState.percent;
    if (
      ttsState.kind === "playing" ||
      ttsState.kind === "paused" ||
      ttsState.kind === "generating"
    ) {
      return (ttsState.current / Math.max(1, ttsState.total)) * 100;
    }
    return 0;
  });

  let isProgressBarModel = $derived(ttsState.kind === "loading-model");

  // ── Actions ──────────────────────────────────────────────
  function handlePlay() {
    if (isPlaying) {
      client.pause();
    } else if (isPaused) {
      client.resume();
    } else if (pageText) {
      client.speak(pageText, "af_heart", speed);
    }
  }

  function handleStop() {
    client.stop();
  }

  function handleRetry() {
    if (pageText) client.speak(pageText, "af_heart", speed);
  }
</script>

<main class="w-70 p-4 font-sans text-text bg-surface">
  <!-- Header -->
  <header class="flex items-center justify-between mb-3">
    <div class="flex items-baseline gap-2">
      <h1 class="m-0 text-lg font-bold text-text">Goberi</h1>
      <span class="text-[10px] italic text-muted">The ear that reads</span>
    </div>
    {#if isLoadingModel}
      <span
        class="text-[10px] px-1.5 py-0.5 rounded-full bg-primary-subtle text-warning font-medium"
      >
        {Math.round(ttsState.kind === "loading-model" ? ttsState.percent : 0)}%
      </span>
    {:else if modelReady}
      <span
        class="text-[10px] px-1.5 py-0.5 rounded-full bg-primary-subtle text-primary font-medium"
      >
        Ready
      </span>
    {/if}
  </header>

  <!-- Article title -->
  <section
    class="mb-3 p-2.5 bg-surface-card rounded-lg border border-border-light"
  >
    <p class="m-0 text-xs text-text-secondary truncate">{articleTitle}</p>
  </section>

  <!-- Progress bar -->
  {#if isLoadingModel || isGenerating || isPlaying || isPaused}
    <div class="mb-3">
      <div class="w-full h-1 bg-border-light rounded-full overflow-hidden">
        <div
          class="h-full rounded-full transition-[width] duration-200 ease-linear"
          class:bg-primary={!isProgressBarModel}
          class:bg-warning={isProgressBarModel}
          style="width: {progressPct}%"
        ></div>
      </div>
      <div class="mt-1 text-[10px] text-muted truncate">
        <span>{progressLabel}</span>
        {#if progressSentence}
          <span class="text-text-secondary">— "{progressSentence}"</span>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Controls -->
  <section class="flex flex-col gap-3">
    <div class="flex justify-center gap-4">
      <button
        class="flex items-center justify-center w-12 h-12 rounded-full border-none cursor-pointer transition-all duration-200 disabled:opacity-30 disabled:cursor-not-allowed shadow-lg"
        class:bg-primary={!isPlaying}
        class:bg-primary-hover={isPlaying}
        class:text-white={true}
        class:hover:bg-primary-hover={!isPlaying}
        class:hover:scale-105={!isPlaying}
        class:active:scale-95={true}
        onclick={handlePlay}
        disabled={(!pageText && !isPaused && !isPlaying) || isBusy}
        aria-label={isPlaying ? "Pause" : isPaused ? "Resume" : "Play"}
      >
        {#if isBusy}
          <LoaderCircle size={22} class="animate-spin" />
        {:else if isPlaying}
          <Pause size={22} />
        {:else}
          <Play size={22} class="ml-0.5" />
        {/if}
      </button>

      <button
        class="flex items-center justify-center w-12 h-12 rounded-full border-none cursor-pointer transition-all duration-200 bg-btn-stop text-btn-stop-text hover:bg-btn-stop-hover hover:scale-105 active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed shadow-lg"
        onclick={handleStop}
        disabled={!isPlaying && !isPaused && !isGenerating}
        aria-label="Stop"
      >
        <Square size={18} />
      </button>
    </div>

    <!-- Speed slider -->
    <div class="flex flex-col gap-1.5">
      <div class="flex justify-between items-center">
        <label for="speed-slider" class="text-xs text-muted">Speed</label>
        <span class="text-xs font-medium text-text-secondary"
          >{speed.toFixed(1)}x</span
        >
      </div>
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

    {#if error}
      <div
        class="p-2 rounded-md bg-primary-subtle border border-error/20 flex flex-col gap-1.5"
      >
        <p class="m-0 text-xs text-error">{error}</p>
        <button
          class="self-start flex items-center gap-1 text-[10px] text-primary hover:text-primary-hover cursor-pointer bg-transparent border-none p-0"
          onclick={handleRetry}
        >
          <RefreshCw size={10} /> Retry
        </button>
      </div>
    {/if}
  </section>
</main>
