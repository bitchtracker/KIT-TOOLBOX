# Kit

Free, offline file tools for Windows. It's a clean-room rebuild of the *functionality* of
"Toolbox for Windows": none of its code, assets or branding are used. See `../PLAN.md` for the roadmap.

## Status: Phase 1 done (47 tools)

| Category | Tools |
|---|---|
| Video (14) | Compress, Convert, Trim, Resize, Crop, Rotate/Flip, Merge, Mute, Reverse, Change Speed, Video→GIF, Extract Audio, Extract Frames, Download Video |
| Audio (7) | Convert, Trim, Merge, Clean Up (noise/rumble/hum), Normalize (EBU R128, 2-pass), Change Volume, Change Speed (keep/shift pitch) |
| Images (8) | Compress, Convert (incl. HEIC/AVIF), Resize, Crop, Rotate, Remove Metadata (lossless), Images→GIF, Text from Images (Windows OCR) |
| PDF (12) | Merge, Split, Compress (recompresses images), Rotate, Remove Pages, Add/Remove Password, Watermark, Page Numbers, Images→PDF, PDF→Images, Extract Text |
| Files (2) | Hash Files (MD5/SHA-1/SHA-256/SHA-512/CRC32 + compare), QR Code (make + read, Wi-Fi) |
| Developer (4) | JSON Formatter, Base64, UUID Generator (v4/v7), URL Encode/Decode |

Rules every tool follows:
- **Originals are never modified.** Results go to `Downloads\Kit\YYYY-MM-DD\`, and existing files are never overwritten (`name (2).ext`).
- **Everything runs locally.** Only Download Video and "Update yt-dlp" go online.
- Jobs keep running when you switch tools (Jobs panel), and the PC is kept awake while they run.

## Stack
Tauri 2 (Rust) + Svelte 5. The engines are bundled in `src-tauri/bin` (free/open source): FFmpeg 9.1 (GPL build), qpdf 12.4, yt-dlp.
Native Rust handles OCR (`Windows.Media.Ocr`), lossless metadata stripping, PNG optimisation (oxipng), hashing and PDF image recompression (lopdf).
pdf-lib (watermark, page numbers, images→PDF) and pdf.js (render, text) run in the UI.

## Develop
```bash
bash scripts/fetch-engines.sh        # once: download ffmpeg/ffprobe/qpdf/yt-dlp into src-tauri/bin
npm install
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 npx tauri dev
```

## Test (with `tauri dev` running as above)
```bash
node scripts/e2e.mjs [tool-id-filter]   # 68 checks: every tool on real fixtures, verified with ffprobe/qpdf/PIL/PyMuPDF
node scripts/ui-test.mjs                # 21 UI checks: search, palette, favorites, file tool flow, jobs, settings, 960×640
node scripts/download-test.mjs          # real yt-dlp download (needs internet)
```
Test output goes to `test/out` (git-ignored); your real output-folder setting is restored afterwards.

## Build the installer
```bash
npx tauri build      # → src-tauri/target/release/bundle/nsis/Kit_0.1.0_x64-setup.exe
```
