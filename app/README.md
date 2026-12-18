# Kit

Free, offline file tools for Windows. It's a clean-room rebuild of the *functionality* of
"Toolbox for Windows": none of its code, assets or branding are used. See `../PLAN.md` for the roadmap.

## Status: Phase 1, 2 and 2b done (127 tools)

| Category | Tools |
|---|---|
| Video (19) | Compress, Convert, Trim, Resize, Crop, Rotate/Flip, Merge, Mute, Reverse, Change Speed, Video→GIF, Extract Audio, Extract Frames, Download Video, **Media Info, Replace Audio, Burn In Subtitles, Watermark Video, Record Screen** |
| Audio (8) | Convert, Trim, Merge, Clean Up, Normalize, Change Volume, Change Speed, **Record Audio** |
| Images (14) | Compress, Convert, Resize, Crop, Rotate, Remove Metadata, Images→GIF, Text from Images, **Watermark Images, Annotate Screenshot, Redact Image, Beautify Screenshot, Color Picker, Screenshot** |
| PDF (17) | Merge, Split, Compress, Rotate, Remove Pages, Add/Remove Password, Watermark, Page Numbers, Images→PDF, PDF→Images, Extract Text, **Organize, Crop, Sign, Fill Form, Redact** |
| Documents (6) | **Office→PDF, Convert Documents, Markdown→PDF, Web Page→PDF, Word Counter, Case Converter** |
| Files (7) | Hash Files, QR Code, **Zip Files, Unzip Files, Batch Rename, Find Duplicates, Organize Downloads** |
| **Phase 2b** (42) | Compress to Size, Split/Stabilize/Loop Video, GIF→MP4, Add Text to Video, Photos to Slideshow, Subtitle Tools, YouTube Subtitles & Thumbnail · Change Pitch, Reverse, Fade, Ringtone, Tag Editor, Smart (RNNoise) Clean Up · GIF Tools, Collage, Split into Grid, Image Adjust, Icon & Favicon Maker, SVG→PNG, Image→SVG, EXIF Viewer · Repair / Web-optimize / Remove Metadata / Extract Images (PDF) · File Type Detector, Split & Join Files, Archive Converter, Encrypt Files, SQLite Viewer · Excel⇄CSV/JSON · Text Lines, Extractor, Number Base, Cron, Subnet, Data Converter (JSON/YAML/XML/TOML), Code Formatter/Minifier, Color Tools |
| Developer (14) | JSON Formatter, Base64, UUID, URL Encode/Decode, **JWT Decoder, Timestamp, Compare Text, Regex Tester, Clean Links, Unicode Inspector, Lorem Ipsum, Password Generator, CSV⇄JSON, Coordinate Picker** |

Rules every tool follows:
- **Originals are never modified.** Results go to `Downloads\Kit\YYYY-MM-DD\`, and existing files are never overwritten (`name (2).ext`).
- **Everything runs locally.** Only Download Video, Web Page→PDF, Coordinate Picker (map + place search) and "Update yt-dlp" go online.
- **Tools that change files in place** (Batch Rename, Organize Downloads) show a preview first and can be undone. Find Duplicates deletes to the Recycle Bin, or, if the Recycle Bin is turned off for that drive, moves files to `Removed duplicates` for review instead.
- Redact PDF really removes content: pages with redactions become images with the areas painted black; metadata is dropped.
- Jobs keep running when you switch tools (Jobs panel), and the PC is kept awake while they run.

## Stack
Tauri 2 (Rust) + Svelte 5. The engines are bundled in `src-tauri/bin` (free/open source): FFmpeg 9.1 (GPL build), qpdf 12.4, yt-dlp, 7-Zip 26.06, and an RNNoise speech model (public-domain weights) for Smart noise reduction.
HTML/Markdown/web pages are printed to PDF with WebView2's own engine (`ICoreWebView2_7::PrintToPdf` in a hidden, permission-less window). Office files use the installed LibreOffice (private profile per run).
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
node scripts/e2e.mjs [tool-id-filter]   # 90 checks: every tool on real fixtures, verified with ffprobe/qpdf/PIL/PyMuPDF
node scripts/ui-test.mjs                # 21 UI checks: search, palette, favorites, file tool flow, jobs, settings, 960×640
node scripts/download-test.mjs          # real yt-dlp download (needs internet)
node scripts/p2-tools-test.mjs          # 14 interactive tools (text/dev tools, batch rename, duplicates, organize)
node scripts/p2b-test.mjs               # PDF/image editors: organize, crop, sign (incl. rotated pages), forms, redact, markup, beautify
node scripts/p2c-test.mjs [name]        # screenshot, screen/audio recording, web page→PDF, coordinates
                                        #   (captures your real screen/mic; the files are deleted right after checking)
node scripts/reveal-test.mjs            # Show in folder with awkward file names
node scripts/e2e-p2b.mjs                # Phase 2b engine tools only (subset of e2e.mjs)
node scripts/p2b-ui-test.mjs            # Phase 2b interactive tools through the UI (YouTube checks need internet)
for t in scripts/unit/*.test.ts; do node $t; done   # pure-logic unit tests (subtitles, file types, cron, cidr, colors, …)
python scripts/make-fixtures-p2b-media.py   # Phase 2b fixtures
python scripts/make-fixtures-p2.py && python scripts/make-fixtures-p2b.py   # Phase 2 fixtures
```
Test output goes to `test/out` (git-ignored); your real output-folder setting is restored afterwards.

## Build the installer
```bash
npx tauri build      # → src-tauri/target/release/bundle/nsis/Kit_0.1.0_x64-setup.exe
```
