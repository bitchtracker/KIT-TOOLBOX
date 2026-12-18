#!/usr/bin/env bash
# Download the bundled open-source engines into src-tauri/bin (run from the app folder, in git-bash).
#   ffmpeg/ffprobe: BtbN GPL shared build   yt-dlp: official release   qpdf: official MSVC build
set -euo pipefail
BIN="$(cd "$(dirname "$0")/.." && pwd)/src-tauri/bin"
TMP="${TMPDIR:-/tmp}/kit-engines"
mkdir -p "$BIN" "$TMP"
cd "$TMP"
curl -sSL -o ff.zip "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n9.1-latest-win64-gpl-shared-9.1.zip"
QPDF_URL=$(curl -sSL https://api.github.com/repos/qpdf/qpdf/releases/latest | grep -o 'https://[^"]*msvc64\.zip' | head -1)
curl -sSL -o qpdf.zip "$QPDF_URL"
rm -rf ffx qx && mkdir ffx qx && unzip -q ff.zip -d ffx && unzip -q qpdf.zip -d qx
cp ffx/*/bin/ffmpeg.exe ffx/*/bin/ffprobe.exe ffx/*/bin/*.dll "$BIN"/
cp qx/*/bin/qpdf.exe qx/*/bin/*.dll "$BIN"/
curl -sSL -o "$BIN/yt-dlp.exe" https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe
"$BIN/ffmpeg.exe" -hide_banner -version | head -1
"$BIN/qpdf.exe" --version | head -1
echo "yt-dlp $("$BIN/yt-dlp.exe" --version)"
