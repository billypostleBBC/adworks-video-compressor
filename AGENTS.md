# AGENTS.md

## App Context

AdWorks Video Compressor is a local-only macOS Electron app for creating aggressively compressed HTML5 banner video assets for AdWorks formats. It is designed for designers and producers who need reliable MP4, WebM, and JPG poster exports without using command-line ffmpeg or requiring admin access.

The production priority is CDN cost control and repeatable ad-unit output, not pristine master-video quality.

## Current Architecture

- `src/main.js` owns the Electron main process, IPC handlers, file/folder selection, queue execution, cancellation, notifications, and sleep-blocker lifecycle.
- `src/encoder.js` owns supported inputs, AdWorks unit definitions, output naming, ffmpeg argument generation, and export-plan construction.
- `src/tools.js` resolves `ffmpeg` from the packaged app first, then `ffmpeg-static`, then system/Homebrew paths.
- `src/preload.js` exposes a small safe API to the renderer with context isolation enabled.
- `src/renderer/index.html`, `src/renderer/styles.css`, and `src/renderer/renderer.js` implement the user interface.
- `src/sleep-blocker.js` prevents macOS sleep during an active compression run.
- `scripts/package-mac.js` builds the shareable macOS `.app` and bundles `ffmpeg`.
- `test/*.test.js` covers encoder behavior, tool resolution, and sleep-blocker behavior with `node --test`.

## Product Behavior To Preserve

- Inputs are `.mov` and `.mp4` only.
- A folder selection processes only top-level video files; subfolders are intentionally ignored.
- Exports are written to an `adworks-video-exports` folder beside the selected file(s) or inside the selected folder.
- Each selected AdWorks unit exports three files per source video: H.264 MP4, VP9 WebM, and a JPG poster.
- Output names include source basename, unit key, and dimensions, e.g. `launch-mpu-300x250.mp4`.
- Audio is retained in MP4 and WebM exports by default.
- Videos preserve source aspect ratio. Do not crop, pad, or distort unless the user explicitly accepts that production trade-off.
- Jobs run sequentially. This is deliberate: it keeps cancellation simple and avoids overloading designer machines.
- Completed exports are left in place when a run is cancelled.

## Encoding Policy

Current compression settings are intentionally aggressive:

- MP4: H.264, CRF `33`, `slow` preset, `yuv420p`, `+faststart`, AAC audio at `64k`.
- WebM: VP9, CRF `46`, constrained quality mode via `-b:v 0`, row multithreading enabled, Opus audio at `64k`.
- Poster: JPG from the start of the clip.

Changing these values affects production file size, visual quality, and delivery reliability. Treat such changes as product decisions and update tests plus `README.md` when behavior changes.

## Commands

```sh
npm start
npm test
npm run package:mac
```

`npm run package:mac` creates the distributable macOS app in `dist/AdWorks Video Compressor.app` and bundles `ffmpeg` under `Contents/Resources/bin`.

## Implementation Rules For Future Agents

- Keep changes scoped and explicit. This app is maintained by designers as well as engineers.
- Prefer modifying the existing CommonJS/Electron structure over introducing build tooling or framework changes.
- Do not add backend services, queues, caching, telemetry, or cloud dependencies unless the requirement clearly justifies it.
- Keep API keys and external services out of this app unless explicitly requested; the current app is local-only.
- Preserve `contextIsolation: true` and `nodeIntegration: false` in the renderer.
- Add or update focused `node --test` coverage for production behavior changes where practical.
- For UI changes, keep the tool direct and operational. This is a production utility, not a marketing site.
- Before finishing implementation work, run `npm test` at minimum. For packaging changes, also run `npm run package:mac` when practical.

## Known Distribution Notes

The packaged app bundles `ffmpeg-static`, which is GPL-licensed. Keep this visible if distribution expands beyond a small internal group.

Dropbox can show an incomplete placeholder `.app` while syncing. A tiny Finder size, such as 270 bytes, means the real bundle has not fully synced yet. For broader rollout, use Developer ID signing and notarization rather than relying on ad-hoc signing.
