# Design brief: offline file-tools desktop app for Windows (clickable HTML prototype)

## Goal
Design a clickable, high-fidelity HTML prototype of a Windows 10/11 desktop app: a single window with ~100 small offline file tools (video, audio, images, PDF, documents, files, developer, system). It will later be built with Tauri (Rust + web UI), so the HTML/CSS should be realistic to implement.

Product name: **"Kit"** (placeholder; keep it easy to change in one place).

Workflow inspiration (do NOT copy branding, logo, copy or exact layout): "Toolbox" apps where you search for a tool, drop files in, adjust a few options, press Start, and results go to a new dated folder in Downloads. Originals are never changed.

## Visual direction (from the user)
- **Dark and minimalistic.** Darker and quieter than typical apps. Near-black neutral surfaces with subtle elevation steps, hairline borders, and lots of restraint.
- One accent colour only, used sparingly (primary button, focus, progress). Not indigo or violet, and no gradients, glassmorphism, glow, emoji or icon-topper cards.
- Large text should not be bright white. Use a soft ink (around #a9a7a1 to #c8c5be) for headings, and keep body text at a contrast of at least 4.5:1.
- Choose a deliberate, less common sans typeface (Google Font is fine, e.g. "Hanken Grotesk", "Onest", "Schibsted Grotesk", "Instrument Sans" — your call; not Inter, Geist or IBM Plex). Use tabular numerals for sizes and percentages.
- Use small, monochrome line icons only where they help scanning. Inline SVG is fine, no icon fonts from a CDN.
- Make it feel like a native desktop tool: a custom title bar with the Windows min/max/close controls at the top right, compact density, and keyboard first.

## Surfaces to design (all in ONE self-contained HTML file, switchable by clicking)
1. **Home / tool browser:** a left sidebar with categories (All, Recent, Favorites, Video, Audio, Images, PDF, Documents, Files, Developer, System) and counts. The main area shows a compact tool list or grid with each tool's name and a one-line description. A prominent search field is focused with Ctrl+K and filters live. Dropping a file on the window suggests matching tools (show this as a state).
2. **Command palette** (Ctrl+K overlay): fuzzy search across tools, with arrow keys and Enter to open a tool.
3. **Tool screen, "Compress Video"** (the canonical layout every file tool will reuse):
   - Header: tool name, a back arrow, and a favorite toggle.
   - A drop zone, then a file list with name, size, duration and a remove (x) button.
   - An options panel with only the needed settings: a quality preset segmented control (Small / Balanced / High), max resolution, a "Remove audio" toggle, and an estimated output size.
   - Footer: the output folder ("Downloads › Kit › 2026-12-18") with a Change button, and a primary **Start** button.
   - States you can click through: empty, files added, running (per-file progress, overall progress, Cancel), and done (size saved, Open folder, Show in Explorer).
4. **Tool screen, "Download Video"**: paste a URL, show the fetched title, duration and thumbnail placeholder, then quality options (Best, 1080p, 720p, Audio only), a format choice, and a Start button.
5. **Tool screen, "JSON Formatter"** (a text tool layout): two panes for input and output, Pretty / Minify / Validate actions, an error line and column, and Copy.
6. **Jobs panel**: a small drawer or popover with running and finished jobs, so the user can switch tools while a job keeps running. Add a small indicator in the title bar.
7. **Settings**: General (output folder, open folder when done, keep originals note), Appearance (accent colour from 5 swatches, density Compact/Comfortable), Tools (bundled ffmpeg / yt-dlp / qpdf versions + "Update yt-dlp" button; LibreOffice detected at C:\Program Files\LibreOffice), and an "AI tools" section that is disabled with a "coming later" label.

## Tool list (use these real names in the browser; descriptions one line each)
Video: Compress Video, Convert Video, Trim Video, Resize Video, Crop & Rotate Video, Merge Videos, Mute Video, Reverse Video, Change Speed, Video to GIF, Extract Audio, Extract Frames, Media Info, Replace Audio, Burn In Subtitles, Watermark Video, Record Screen, Download Video
Audio: Convert Audio, Trim Audio, Merge Audio, Clean Up Audio, Normalize Volume, Change Volume, Change Audio Speed, Record Audio, Song Identifier (online, added later)
Images: Compress Images, Convert Images, Resize Images, Crop Images, Rotate Images, Bulk Remove Metadata, Images to GIF, Extract Text (OCR), Watermark Images, Redact Image, Annotate Screenshot, Beautify Screenshot, Screenshot, Color Picker
PDF: Merge PDFs, Split PDF, Compress PDF, Rotate PDF, Delete Pages, Extract Pages, Organize PDF, Crop PDF, Add Password, Remove Password, Watermark PDF, Page Numbers, Images to PDF, PDF to Images, Extract Text from PDF, Sign PDF, Fill & Flatten Forms, Redact PDF
Documents: Word to PDF, PowerPoint to PDF, Excel to PDF, Convert Documents, Markdown to PDF, Web Page to PDF, Word Counter, Case Converter
Files: Batch Rename, Find Duplicates, Zip & Unzip, Organize Downloads, QR Code, Hash Files
Developer: JSON Formatter, Base64, URL Encode/Decode, UUID Generator, JWT Decoder, Timestamp Converter, Diff Checker, Regex Tester, Clean Links, Unicode Inspector, Lorem Ipsum, Password Generator, CSV ↔ JSON, Coordinate Picker
System: Keep Awake, Presentation Mode, Clean Keyboard, Dead Pixel Test, Wi-Fi Passwords, Storage Explorer, Disk Speed Test, Network Speed Test, Clipboard History, Startup Items, Eject All Drives, Uninstall App, Unblock Downloaded File, Windows Tweaks, Display Control, Mouse Settings

## Technical constraints
- One self-contained HTML file with embedded CSS and JS. No frameworks, and no remote dependencies except one Google Fonts link.
- Design for a 1280×800 window and make it resize sensibly down to 960×640.
- Use CSS variables for every token (colours, radii, spacing, type) at the top of the file, so they can be lifted straight into the real app.
- Include real hover and focus-visible states and `prefers-reduced-motion`. Motion should be subtle and fast (120–180ms).
- Don't invent fake metrics or marketing copy. This is a utility.

## Deliverable
Write the file to: design\Kit Design Preview.html
Also write design\DESIGN-NOTES.md: tokens, type choice and why, layout rules, component list.
Before finishing, open the HTML file in a browser if you can, check it renders without console errors, and fix any issues.
