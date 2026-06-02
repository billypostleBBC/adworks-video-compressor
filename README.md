# AdWorks Video Compressor

Local-only Electron app for creating compact HTML5 banner video exports with bundled `ffmpeg`.

## Requirements

- macOS
- Node.js 22+

## Run

```sh
npm install
npm start
```

## Create a Mac App

```sh
npm run package:mac
```

The app is created at `dist/AdWorks Video Compressor.app`. The packaged app includes `ffmpeg` in `Contents/Resources/bin`, so colleagues do not need Homebrew or admin access to use it.

The packaging script also ad-hoc signs the finished `.app` after modifying the Electron bundle. This keeps the bundle internally valid if it is copied out of the repo folder, as long as the whole `.app` has fully synced first.

For Dropbox sharing, users should run the app from a fully synced Dropbox desktop folder or copy the fully synced `.app` with Finder. A 270-byte app in Finder is a Dropbox placeholder, not the real app. Downloading the app from Dropbox in a browser may add macOS quarantine; for a frictionless wider rollout, use a Developer ID certificate and notarize the app.

## What It Exports

For each selected `.mov` or `.mp4`, the app writes to an `adworks-video-exports` folder.
Users can select one or more files directly, drag one or more files into the app, or choose a folder of videos.

The user selects one or more AdWorks units:

- MPU: `300x250`
- HPU: `300x600`
- Billboard: `970x250`
- Wide 1024x400: `1024x400`
- Interscroller: `320x480`

Each selected unit exports:

- MP4 using H.264
- WebM using VP9
- Matching JPG poster

Output files include the unit and dimensions, for example:

- `launch-mpu-300x250.mp4`
- `launch-mpu-300x250.webm`
- `launch-mpu-300x250-poster.jpg`

Folder selection only processes top-level `.mov` and `.mp4` files. Subfolders are ignored.

## Compression Policy

This app is tuned for CDN cost control, not pristine master exports. The default CRF values were lowered by 7 steps from the original aggressive settings after real 30-second billboard exports landed well below the 1 MB planning target.

- MP4 uses CRF `28`, H.264, `slow` preset, `yuv420p`, and `+faststart`.
- WebM uses CRF `41`, VP9, row multi-threading, and constrained quality mode.
- MP4 audio is retained and encoded as AAC at 64 kbps.
- WebM audio is retained and encoded as Opus at 64 kbps.
- Videos keep their original aspect ratio. Vertical and square units constrain width; horizontal units constrain height.
- The queue estimates MP4 and WebM output sizes separately before encoding. These are planning estimates because CRF encoding does not guarantee a fixed byte size.
- After each run, any MP4 or WebM output over 1 MB is flagged with a calculated higher CRF value and can be rerun in place. The app also recommends a shorter clip when the output is too far over target.

The main production trade-off is deliberate: the encoded video may not match the full ad-unit canvas exactly, because preserving source aspect ratio is prioritised over cropping or distortion. The Figma ad layout should position the returned video asset inside the unit.

## Trade-Offs

The packaged app bundles a static `ffmpeg` binary. This makes the app easier to share on managed machines, but it increases the app size and means binary updates need to happen through app releases.

The bundled `ffmpeg-static` package is GPL-licensed. Keep that visible if the app is distributed beyond a small internal group.

All exports run sequentially. That is slower than parallel processing, but easier to cancel and less likely to overload a machine during the MVP stage.
