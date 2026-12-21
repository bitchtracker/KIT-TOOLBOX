# Kit-Toolbox - The Vibecoded Multi-Toolbox

Free, offline file tools for Windows: 160 tools for video, audio, images, PDFs, documents, files, AI (transcribe, summarize, remove background, auto blur, text to speech), converters, developer helpers and system utilities. Files stay on your PC; tools that need the internet are clearly marked **Uses Internet**. The full list is in [TOOLS.md](TOOLS.md).

Kit is a Tauri 2 app (Rust backend, Svelte 5 + TypeScript + Vite frontend). Details for developers are in [app/README.md](app/README.md).

**Platform:** Windows 10/11 only (several tools use Windows-specific features).

## Install

Requirements (Windows 10/11): [Node.js](https://nodejs.org) 22 or newer, the [Rust toolchain](https://rustup.rs) with the MSVC build tools, and the WebView2 runtime (included in current Windows).

```bash
cd app
npm install
bash scripts/fetch-engines.sh   # downloads FFmpeg, qpdf, 7-Zip, ExifTool into src-tauri/bin (git-bash); add --with-yt-dlp for the tests that run it
```

`fetch-engines.sh` downloads separate programs under their own licenses (for example a GPL build of FFmpeg). They are not part of this repository. yt-dlp is not in the installer: Kit downloads it the first time a link tool needs it.

## Run

```bash
cd app
npm run tauri dev      # development window
npm run tauri build    # installer in src-tauri/target/release/bundle
node scripts/build-portable.mjs   # after the build: Kit_<version>_x64-portable.zip (unzip anywhere, nothing is installed; data stays in its data\ folder)
npm run check          # type check
```

## License

Kit is released under the [MIT License](LICENSE), copyright (c) 2026 purrple.

### Third-party notices

- **EFF Long Wordlist** (Password Generator passphrases): copyright Electronic Frontier Foundation, licensed under [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/). <https://www.eff.org/dice>
- **Hanken Grotesk** (interface font, via `@fontsource/hanken-grotesk`): copyright 2021 The Hanken Grotesk Project Authors (<https://github.com/marcologous/hanken-grotesk>), licensed under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL).
- Dependencies keep their own licenses (mostly MIT or Apache-2.0). The AI models and engines Kit downloads, with their licenses, are listed in the app under Settings.
- Test-only media in `app/test/fixtures` has its own credits in the `SOURCE.md` files next to it.
