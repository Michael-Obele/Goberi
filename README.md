<p align="center">
  <img src="./public/icon/128.png" alt="Goberi icon" width="96" height="96" />
</p>

<h1 align="center">Goberi</h1>
<p align="center"><em>The ear that reads.</em></p>

<p align="center">
  <strong>Natural text-to-speech for Firefox — free, offline, and private.</strong>
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#why-goberi">Why Goberi</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#development">Development</a> ·
  <a href="#architecture">Architecture</a>
</p>

---

## What It Is

Goberi is a browser extension that reads web pages aloud with natural, human-like speech — running entirely in your browser. No cloud servers. No API keys. No accounts. No data ever leaves your machine.

It solves a specific, long-standing problem: **Firefox on Linux sounds robotic** when reading aloud. The built-in `speech-dispatcher` / `espeak-ng` pipeline produces unpleasant, unnatural speech. Goberi bypasses it entirely.

## Features

- **Natural neural voices** — Kokoro-82M model runs in-browser via ONNX (WebAssembly / WebGPU). Quality that rivals cloud TTS, without sending text anywhere.
- **Works offline** — Download the model once (~86MB), then Goberi works without internet. Your reading habits stay on your machine.
- **Click or right-click** — Open the popup to read the current page, or select any text, right-click, and choose "Read Aloud with Goberi."
- **Playback controls** — Play, pause, stop. Adjust reading speed from 0.5x to 2.0x.
- **Privacy by design** — Zero data leaves your browser. No telemetry, no analytics, no tracking.
- **Free and open source** — Apache 2.0 license. No subscriptions, no tiers, no "pro" version.

## Why Goberi

| Feature       | Goberi               | Speechify       | Read Aloud      | Firefox Built-in |
| ------------- | -------------------- | --------------- | --------------- | ---------------- |
| Price         | **Free**             | $139/yr         | Free\*          | Free             |
| Offline       | **Yes**              | No              | No              | Yes^             |
| Voice quality | **Natural (neural)** | Natural (cloud) | Varies          | Robotic (Linux)  |
| Privacy       | **100% local**       | Cloud-processed | Cloud-processed | Local            |
| Open source   | **Yes**              | No              | Yes             | N/A              |

_\* Read Aloud's free tier uses OS voices (robotic on Linux). Premium cloud voices cost extra._
_^ Firefox built-in uses espeak-ng on Linux — technically works, sounds unacceptable._

On macOS and Windows, Goberi can also use the platform's built-in Web Speech voices (which are actually good there). On Linux, it uses Kokoro directly — the OS speech pipeline is never touched.

## Quick Start

### Install from Firefox Add-ons

_Coming soon — Goberi is in development._

### Build from Source

```sh
git clone https://github.com/michaelobele/goberi.git
cd goberi
bun install
bun run dev:firefox
```

This launches Firefox with the extension loaded in watch mode. Changes to source files reload automatically.

### Package for Distribution

```sh
bun run build:firefox     # Production build
bun run zip:firefox       # Create AMO-ready zip
```

## Development

### Prerequisites

- [Bun](https://bun.sh) 1.2+
- Firefox 121+ (for development)

### Scripts

| Command                 | Purpose                           |
| ----------------------- | --------------------------------- |
| `bun run dev`           | Chrome dev mode with HMR          |
| `bun run dev:firefox`   | Firefox dev mode with HMR         |
| `bun run build:firefox` | Production build for Firefox      |
| `bun run zip:firefox`   | Package for AMO submission        |
| `bun run check`         | TypeScript check via svelte-check |

### Stack

- **Framework**: [WXT](https://wxt.dev) — cross-browser extension toolkit (Vite-powered)
- **UI**: [Svelte 5](https://svelte.dev) — reactive popup and settings
- **TTS Engine**: Kokoro-82M via [`kokoro-js`](https://www.npmjs.com/package/kokoro-js) — ONNX runtime in-browser
- **Content Extraction**: [@mozilla/readability](https://github.com/mozilla/readability) — the library behind Firefox Reader Mode
- **Target**: Firefox (primary), Chrome (secondary)

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│  Goberi Extension                                        │
│                                                          │
│  Popup (Svelte 5)          ──── messaging ───►  Content  │
│  • Play/pause/stop                           Script      │
│  • Speed control                   │          │          │
│  • Voice selector                  │     Extracts text   │
│                                    │     via Readability │
│  Background (SW)                   │                     │
│  • Context menu handler            │                     │
│  • State management                ▼                     │
│                          ┌──────────────────┐            │
│                          │  TTS Engine       │            │
│                          │  kokoro-js ONNX   │            │
│                          │  or Web Speech API│            │
│                          └──────────────────┘            │
│                                   │                      │
│                                   ▼                      │
│                          Audio output                    │
└─────────────────────────────────────────────────────────┘
```

### Why WXT + Svelte (Not SvelteKit)

This is a browser extension, not a web app. SvelteKit is designed for full web applications with SSR, routing, and server endpoints — none of which apply here. **WXT** provides the extension framework (manifest generation, cross-browser builds, HMR), and **Svelte 5** provides the reactive UI layer. It's the same pattern as using Svelte with Vite, not SvelteKit.

### TTS Engine Layers

| Layer             | Quality                       | Download | Offline | When Used                              |
| ----------------- | ----------------------------- | -------- | ------- | -------------------------------------- |
| Kokoro-82M (ONNX) | ⭐⭐⭐⭐⭐                    | ~86MB    | ✅      | Default on Linux, available everywhere |
| Web Speech API    | ⭐ (Linux) / ⭐⭐⭐⭐ (macOS) | 0MB      | ✅      | Fallback / macOS preferred             |

The extension uses Kokoro by default on Linux (bypassing speech-dispatcher) and offers Web Speech as a lighter alternative on platforms where it sounds good.

## The Name

**Goberi** (pronounced /ɡoʊ-bɛ-ri/) is a compound from the **Kalabari language** (Ijaw language group, Nigeria):

| Root   | Meaning  |
| ------ | -------- |
| `goo`  | **read** |
| `beri` | **ear**  |

_Goberi_ = "the reading ear" — the ear that reads.

## License

Apache 2.0. See [LICENSE](./LICENSE).

---

<p align="center">
  Built with <a href="https://wxt.dev">WXT</a> + <a href="https://svelte.dev">Svelte 5</a><br>
  TTS by <a href="https://github.com/hexgrad/kokoro">Kokoro-82M</a> · Text extraction by <a href="https://github.com/mozilla/readability">Mozilla Readability</a>
</p>
