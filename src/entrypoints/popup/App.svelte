<script lang="ts">
  import { Play, Pause, Square } from "@lucide/svelte";

  let isPlaying = $state(false);
  let isPaused = $state(false);
  let speed = $state(1.0);
  let articleTitle = $state("No page loaded");

  function togglePlay() {
    if (isPlaying && !isPaused) {
      isPaused = true;
    } else if (isPaused) {
      isPaused = false;
    } else {
      isPlaying = true;
    }
  }

  function stop() {
    isPlaying = false;
    isPaused = false;
  }
</script>

<main class="w-[280px] p-4 font-sans text-text bg-surface">
  <header class="flex items-baseline gap-2 mb-3">
    <h1 class="m-0 text-xl font-bold text-text">Goberi</h1>
    <span class="text-xs italic text-muted">The ear that reads</span>
  </header>

  <section class="mb-4 p-2 bg-surface-card rounded-md border border-border-light">
    <p class="m-0 text-xs text-text-secondary truncate">{articleTitle}</p>
  </section>

  <section class="flex flex-col gap-3">
    <div class="flex justify-center gap-3">
      <button
        class="flex items-center justify-center w-12 h-12 rounded-full border-none cursor-pointer text-xl transition-colors duration-200 bg-primary text-white hover:bg-primary-hover"
        onclick={togglePlay}
        aria-label={isPlaying && !isPaused ? "Pause" : "Play"}
      >
        {#if isPlaying && !isPaused}
          <Pause size={22} />
        {:else}
          <Play size={22} />
        {/if}
      </button>

      <button
        class="flex items-center justify-center w-12 h-12 rounded-full border-none cursor-pointer text-xl transition-colors duration-200 bg-btn-stop text-btn-stop-text hover:bg-btn-stop-hover"
        onclick={stop}
        aria-label="Stop"
      >
        <Square size={20} />
      </button>
    </div>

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
  </section>
</main>
