# Kit

Free, offline file tools for Windows. It's a clean-room rebuild of the *functionality* of
"Toolbox for Windows": none of its code, assets or branding are used. See `../PLAN.md` for the roadmap.

## Status: Phase 1, 2, 2b, the Changes round and the improvements round done (128 tools)

Counts as shown in the app's sidebar (128 in total). Phase 2 tools are **bold**, Phase 2b tools *italic*, tools added in the 2026-12-19 improvements round are marked ★.

| Category | Tools |
|---|---|
| Video (29) | Compress, Convert, Trim, Resize, Crop, Rotate, Merge, Mute, Reverse, Change Speed, Video→GIF, Extract Audio, Extract Frames, Download Video, **Media Info, Replace Audio, Burn In Subtitles, Watermark Video, Record Screen**, *Compress to Size, Split, Stabilize, Loop, GIF→MP4, Add Text to Video, Photos to Slideshow, Subtitle Tools, YouTube Subtitles, YouTube Thumbnail* |
| Audio (14) | Convert, Trim, Merge, Clean Up (incl. *Smart RNNoise mode*), Normalize, Change Volume, Change Speed, **Record Audio**, *Change Pitch, Reverse, Fade In/Out, Make Ringtone, Tag Editor*, ★ Song Identifier (online) |
| Images (22) | Compress, Convert, Resize, Crop, Rotate, ★ Bulk Remove Metadata (formerly Remove Metadata), Images→GIF, Text from Images, **Watermark Images, Annotate Screenshot, Redact Image, Beautify Screenshot, Color Picker, Screenshot**, *GIF Tools, Collage / Join, Split into Grid, Image Adjust, Icon & Favicon Maker, SVG→PNG, Image→SVG, Metadata Viewer & Editor* |
| PDF (21) | Merge, Split, Compress, Rotate, Remove Pages, Add Password, Remove Password, Watermark, Page Numbers, Images→PDF, PDF→Images, Extract Text, **Organize, Crop, Sign, Fill Form, Redact**, *Repair, Optimize for Web, Remove PDF Metadata, Extract Images* |
| Documents (7) | **Office→PDF, Convert Documents, Markdown→PDF, Web Page→PDF, Word Counter, Case Converter**, *Excel ⇄ CSV/JSON* |
| Files (12) | Hash Files, QR Code, **Zip Files, Unzip Files, Batch Rename, Find Duplicates, Organize Folder**, *File Type Detector, Split File, Join Files, Archive Converter, Encrypt Files* |
| Developer (23) | JSON Formatter, Base64, UUID Generator, URL Encode/Decode, **JWT Decoder, Timestamp, Compare Text, Regex Tester, Clean Links, Unicode Inspector, Lorem Ipsum, Password Generator, CSV⇄JSON, Coordinate Picker**, *Text Lines, Extractor, Number Base, Cron Explainer, Subnet Calculator, Data Converter (JSON/YAML/XML/TOML), Code Formatter/Minifier, Color Tools, SQLite Viewer* |

Rules every tool follows:
- **Originals are never modified** unless you switch on an explicit overwrite option (Metadata Viewer & Editor, Bulk Remove Metadata; both keep ExifTool's `NAME.ext_original` backup). Results go to `Downloads\Kit\YYYY-MM-DD\`, and existing files are never overwritten (`name (2).ext`).
- **Everything runs locally.** Only Download Video, Web Page→PDF, Coordinate Picker (map + place search), **Song Identifier** (only when you click *Identify Song*; it sends an audio fingerprint, see below) and "Update yt-dlp" go online.
- **Tools that change files in place** (Batch Rename, Organize Folder) show a preview first and can be undone. Find Duplicates deletes to the Recycle Bin, or, if the Recycle Bin is turned off for that drive, moves files to `Removed duplicates` for review instead.
- Redact PDF really removes content: pages with redactions become images with the areas painted black; metadata is dropped.
- Redact Image offers **Censor**, **Pixelate** and **Blur** (the separate "Black box" option was removed; Censor is preselected). **Blur** is a real Gaussian blur of the pixels inside the area only (no grey overlay); **Censor** fills the area with the dominant colour just outside it. All of them are burned in before export, and the saved image has no metadata.
- **Metadata Viewer & Editor** edits tags with the bundled ExifTool, fully offline. It saves a copy to the output folder by default; "Overwrite the original" is opt-in and then ExifTool keeps a `NAME.ext_original` backup. Every change is re-read and reported after saving.
- **Bulk Remove Metadata** (images) removes metadata with ExifTool, never re-encoding pixels. Cleaned copies go to the output folder; "Overwrite original files" is opt-in and keeps ExifTool's `NAME.ext_original` backup. Every result is re-read and verified (see below).
- Jobs keep running when you switch tools (Jobs panel), and the PC is kept awake while they run.

## Changes round (2026-12-19)
- **Base64 and URL Encode/Decode** open again (a Svelte 5 `state_unsafe_mutation` in both tools aborted mounting). `scripts/open-all-tools.mjs` now opens every tool and fails on any console error.
- **Organize Downloads → Organize Folder** (the tool id `organize-downloads` is unchanged, so remembered options and recents still work). Its description now covers any folder, not only Downloads.
- **Watermark Images:** live preview under the file list. Drag the watermark or nudge it with the arrow keys (Shift = bigger steps), use the 3×3 snap buttons, and switch between files with ‹ ›. Position is stored relative to the image (`opts.fx`/`opts.fy`), so every image in a batch gets the same spot; preview and export share one renderer (`src/lib/watermark.ts`).
- **Annotate Screenshot / Redact Image:** arrows have a sharp filled head ending exactly at the drag's end point; any existing text can be dragged with any tool, double-clicked to edit and deleted with Delete; undo/redo (Ctrl+Z / Ctrl+Y) covers moves, edits, colour changes and deletions; the blur is real and opaque; new **Censor** fills a selected area with the colour around it (with a Fill colour picker and Auto). The "Black box" option was removed from both tool bars (Censor covers that use; pick black as its Fill colour for a black box). The selection outline is never drawn into the export. **Text rotation:** a selected text shows a round rotation handle above its box; dragging it turns the text freely around its centre (full 360°, live angle readout), and the row under the tool bar offers an exact Angle field and "Reset to 0°". Rotated text can still be moved, edited and deleted; each rotation gesture is one undo step; the export is drawn by the same renderer, without the handle. **Text resizing:** square handles on the selected text's outline (corners always, edge midpoints when there is room) scale it proportionally while you drag, in the text's own rotated frame: the opposite corner or edge stays put, the cursor shows the direction and a live "N px" readout follows the handle. The **Font** field next to Angle sets an exact size in image pixels (8–1000; it scales around the centre). Text is drawn again at the new font size, never stretched as a bitmap, and keeps its rotation, colour and content; its size is stored per text (`fontSize`, independent of the pen Size slider; older texts fall back to the size derived from their pen width). One undo step per drag or committed value.
- **Metadata Viewer & Editor** replaces the read-only exifr EXIF Viewer: grouped categories (EXIF, GPS, XMP, IPTC, MakerNotes, ICC, …), AI-generation detection (A1111, ComfyUI, NovelAI, IPTC `trainedAlgorithmicMedia`, C2PA), GPS + privacy findings, filter box, raw values, Copy as text, Save .json, binary tag extraction, staged edits with per-change undo, "Add a tag" with suggestions, Remove all metadata, and ✓/✗ verification after saving. If ExifTool cannot start, the old read-only viewer is shown with a notice.

## Bulk Remove Metadata (Session 6)
Former "Remove Metadata" (tool id `remove-metadata` unchanged, so favourites/recents/remembered options keep working). Add files, several at once, drag files or whole folders in, or use **Add folder…**; remove single files from the queue. Accepts every image format ExifTool 13.69 can write (JPEG, PNG, WebP, TIFF, HEIC/HEIF, AVIF, GIF, JXL, JPEG 2000, PSD, DNG and camera RAW). Three presets, each explained on its card:
- **All**: `-all=` (plus `-IFD0:<tag>=` for descriptive IFD0 tags, which `-all=` keeps in TIFF-based files). Removes EXIF, XMP, IPTC, GPS, MakerNotes, thumbnails, comments, PNG text chunks, AI data, C2PA. **Keep colour profile** (`--ICC_Profile:all`, on by default, with a warning that removing it can make wide-gamut photos look dull) and **Keep orientation** (`-tagsFromFile @ -EXIF:Orientation`, on by default, so portrait photos don't turn sideways).
- **Standard**: removes location (GPS IFD, XMP GPS, IPTC/XMP city/state/country, LocationCreated/Shown), camera & device (Make, Model, serial numbers, lens, exposure/ISO/aperture/shutter/focal length, owner, firmware, MakerNotes, XMP-aux, non-AI Software/CreatorTool) and dates/times (EXIF/XMP/IPTC/PNG dates, offsets, sub-seconds) tag by tag. Keeps copyright, author, descriptions/keywords, the colour profile (ICC dates included), orientation and AI-generation data.
- **AI Only**: removes only identified AI data: PNG text chunks of A1111/Forge/Fooocus/ComfyUI/InvokeAI/NovelAI (`parameters`, `prompt`, `workflow`, …; a built-in ExifTool config makes the undefined ones deletable), A1111 parameters in EXIF UserComment/ImageDescription, NovelAI Comment JSON + its prompt Description/Title, Midjourney descriptions with a Job ID, Software/CreatorTool naming a generator (Stable Diffusion, ComfyUI, Midjourney, DALL·E/ChatGPT, Firefly, FLUX, Ideogram, …), IPTC DigitalSourceType `trainedAlgorithmicMedia`, XMP namespaces that only hold AI data, and C2PA manifests that declare AI generation (as a whole). Photoshop, GIMP or Lightroom are not treated as AI. Keeps camera, GPS, dates, copyright, author, ICC and editing info.
- **Verification:** each output is re-read with ExifTool: every targeted tag must be gone, everything the preset keeps must still be there, and ExifTool's image-data hash (SHA-256 of the pixel/compressed image stream) must be unchanged. Files are **successful**, **partially successful** (with the fields that could not be removed and why) or **failed** (damaged/unsupported files, nothing removable, image data changed: the result is discarded). The completion summary lists processed/successful/partial/failed counts, removed fields, fields that could not be removed, what was kept on purpose, structure that can't be removed, the output folder and error messages. Cancel stops the running ExifTool process; half-written copies and `_exiftool_tmp` files are deleted.
- **Limitations:** data that belongs to the file format stays (PNG IHDR, JPEG Adobe APP14, HEIC item boxes, TIFF strip/tile tags); ExifTool drops EXIF housekeeping tags (ExifVersion, ColorSpace, …) together with an EXIF directory that becomes empty (reported as a note); a mixed XMP edit history (AI + other software) and unknown XMP fields inside standard namespaces can't be removed selectively (reported); C2PA manifests only go as a whole; invisible watermarks in the pixels (e.g. SynthID) can't be removed by any metadata tool; ExifTool can't add/remove an ICC profile in HEIC; formats ExifTool can't write (BMP, …) are not accepted.

## Song Identifier (Session 7)
Audio category, tool id `song-identifier`. Drop or choose an audio file (MP3, WAV, FLAC, AAC, M4A, OGG, Opus, WMA, AIFF, AMR, AC3, MKA, M4B… or a video's soundtrack). The bundled ffmpeg decodes it once for the waveform and its real length; the preview plays in the webview (formats WebView2 can't play, e.g. WMA/AIFF/ALAC, are converted to a temporary M4A that is deleted right after loading). Pick the part to identify by dragging the green section on the waveform (move it, or drag its edges; 3–12 s, default 10 s around the middle), with the arrow keys, or with the exact **Start**/**Length** fields; play/pause, **Play section**, **Use play position**. **Identify Song** shows the steps (decode → fingerprint → ask the service → extra details) with **Cancel**. The result card shows the cover art, title and artist, and only the fields the service actually returned: album, album artist, release date/year, genre, duration, label, ISRC, featured artists (only when named in the title/artist), plus Shazam / Apple Music links and Spotify / Deezer / YouTube / YouTube Music links (marked "search" when they are a title + artist search rather than a track page). Each field has a copy button; **Copy All Information** copies everything. **Reset**, **Identify another song**, or just drop another file. Recognition never looks at file names or tags.
- **Service: Shazam's public recognition endpoint (`amp.shazam.com`, unofficial, no account or API key, free).** Kit computes a Shazam-compatible audio fingerprint itself (`src/lib/songsig.ts`, written from scratch, byte-identical to an independent reference implementation; see `scripts/songsig-oracle.py`) from 16 kHz mono PCM of the selected seconds, and sends **only that fingerprint** (a few KB of spectral peaks that can't be turned back into audio), its length, the current time and the fixed time zone "UTC": no audio, file name, path, tags or location. HTTP goes through Windows' own `Windows.Web.Http.HttpClient` from Rust (system proxy/TLS, cookies and cache switched off, 20 s timeout, cancellable). Nothing is stored and there is no history.
- **Extra details:** when the answer names an Apple Music track, Kit asks Apple's public, keyless iTunes Search API (`itunes.apple.com/lookup?id=<track>,<album>`) for album artist, release date and duration. Those fields are marked "Apple Music". Cover images load from Apple's CDN. Shazam returns no confidence score, so none is shown; the card says where in the song the match was and how many catalogue recordings matched.
- **Errors** have their own messages: no internet, service unreachable, timeout, rate limit (HTTP 429), service unavailable (5xx / endpoint gone), request refused (401/403), unexpected response, no match, clip too short (< 3 s), silent section, unsupported file / no audio track, damaged file, cancelled.
- **Risks / limits:** the endpoint is not an official, documented API; Shazam may change or block it at any time (then the tool shows "service unavailable"/"refused" and needs an update). Shazam rate-limits bursts (a 429 page appeared after roughly 20–25 requests within a couple of minutes during testing; the exact limit is not published). Its catalogue sometimes returns a re-upload or cover instead of the original (heavily reused production music is the typical case); trying another section helps.
- **Alternatives evaluated:** AudD (works without a token for a few requests/day, then needs a paid token; returned re-uploads for both CC test songs where Shazam was right), ACRCloud (needs an account + access key/secret, i.e. credentials in the app; free trial, then paid), AcoustID/Chromaprint (free per-app key, but matches whole-file fingerprints from `fpcalc`, unsuited to short or partial clips), RapidAPI Shazam wrappers (per-user key, paid tiers). None meets "free, no per-user account/key" as well as the direct Shazam endpoint.

## Stack
Tauri 2 (Rust) + Svelte 5. The engines are bundled in `src-tauri/bin` (free/open source): FFmpeg 9.1 (GPL build), qpdf 12.4, yt-dlp, 7-Zip 26.06, ExifTool 13.69 (Perl Artistic/GPL; its `exiftool_files/` folder includes the Strawberry Perl runtime and its licences), and an RNNoise speech model (public-domain weights) for Smart noise reduction. `scripts/fetch-engines.sh` downloads all of them and verifies checksums where upstream publishes them.
HTML/Markdown/web pages are printed to PDF with WebView2's own engine (`ICoreWebView2_7::PrintToPdf` in a hidden, permission-less window). Office files use the installed LibreOffice (private profile per run).
Native Rust handles OCR (`Windows.Media.Ocr`), the Song Identifier's HTTPS requests (`Windows.Web.Http`), lossless metadata stripping, PNG optimisation (oxipng), hashing and PDF image recompression (lopdf).
pdf-lib (watermark, page numbers, images→PDF) and pdf.js (render, text) run in the UI.

## Develop
```bash
bash scripts/fetch-engines.sh        # once: download ffmpeg/ffprobe/qpdf/yt-dlp/7-Zip/ExifTool into src-tauri/bin
npm install
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 npx tauri dev
```

## Test (with `tauri dev` running as above)
```bash
node scripts/e2e.mjs [tool-id-filter]   # 137 checks: every tool on real fixtures, verified with ffprobe/qpdf/PIL/PyMuPDF
node scripts/ui-test.mjs                # 21 UI checks: search, palette, favorites, file tool flow, jobs, settings, 960×640
node scripts/download-test.mjs          # real yt-dlp download (needs internet)
node scripts/p2-tools-test.mjs          # 14 interactive tools (text/dev tools, batch rename, duplicates, organize)
node scripts/p2b-test.mjs               # 7 PDF/image editors: organize, crop, sign (incl. rotated pages), forms, redact, markup, beautify
node scripts/p2c-test.mjs [name]        # 6 checks: screenshot, screen/audio recording, web page→PDF, coordinates
                                        #   (captures your real screen/mic; the files are deleted right after checking)
node scripts/reveal-test.mjs            # 6 Show in folder / Open folder checks with awkward file names
node scripts/e2e-p2b.mjs                # Phase 2b engine tools only (subset of e2e.mjs)
node scripts/p2b-ui-test.mjs            # 13 Phase 2b interactive tools through the UI (YouTube checks need internet)
node scripts/open-all-tools.mjs         # opens all 128 tools; fails on any console error (catches broken mounts)
node scripts/changes-test.mjs           # 12 Changes-round checks: Base64/URL, Organize Folder, watermark preview, annotate/redact, ExifTool
node scripts/bulk-metadata-test.mjs     # 8 Bulk Remove Metadata checks: presets All/Standard/AI Only on JPEG/PNG/WebP/TIFF/HEIC + corrupt file,
                                        #   overwrite + backup, cancel, leftovers; verified with the ExifTool CLI and PIL
node scripts/song-id-test.mjs           # 25 Song Identifier checks; 10 REAL Shazam recognitions (mp3 with correct/wrong/no tags, 5 s clip,
                                        #   middle section of a WAV, FLAC/M4A/OGG/Opus, noise → no match) + local test server for
                                        #   429/503/403/garbage/timeout/unreachable/cancel and the exact request payload (needs internet)
node scripts/changes-shots.mjs          # review screenshots → test/shots/changes/ (no screen capture)
for t in scripts/unit/*.test.ts; do node $t; done   # pure-logic unit tests: batch-a 53, batch-b 120, batch-c 136, changes 151,
                                        #   metastrip 163, p2b-media 16, songid 122
(cd src-tauri && cargo test --lib)      # Rust unit tests (1)
python scripts/make-fixtures-p2b-media.py   # Phase 2b fixtures
python scripts/make-fixtures-p2.py && python scripts/make-fixtures-p2b.py   # Phase 2 fixtures
```
The CDP tests need `python` on PATH with Pillow, PyMuPDF and openpyxl, and internet for the YouTube/Download and Song Identifier checks.
Test output goes to `test/out` (git-ignored); your real output-folder setting is restored afterwards.

## Build the installer
```bash
npx tauri build      # → src-tauri/target/release/bundle/nsis/Kit_0.1.0_x64-setup.exe (≈93 MiB)
# smoke-test the release exe (no dev hooks): start it with CDP, then
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9334 src-tauri/target/release/kit.exe &
node scripts/release-smoke.mjs       # engines, a real conversion, print-to-PDF, ExifTool 13.69 read/write + Metadata Viewer UI,
                                     #   128 tools + sidebar counts, Song Identifier / Bulk Remove Metadata / Annotate Screenshot open
                                     #   without console errors, bin/exiftool.exe + exiftool_files/exiftool.pl bundled; restores settings
```
