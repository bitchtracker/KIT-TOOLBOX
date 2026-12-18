#!/usr/bin/env bash
# Download the bundled open-source engines into src-tauri/bin (run from the app folder, in git-bash).
#   ffmpeg/ffprobe: BtbN GPL shared build   yt-dlp: official release   qpdf: official MSVC build   7-Zip: official GitHub release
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
# 7-Zip: the official installer is itself a 7z archive; the tiny standalone 7zr.exe unpacks 7z.exe + 7z.dll
SEVEN_URL=$(curl -sSL https://api.github.com/repos/ip7z/7zip/releases/latest | grep -o 'https://[^"]*-x64\.exe' | head -1)
curl -sSL -o 7zr.exe https://www.7-zip.org/a/7zr.exe
curl -sSL -o 7z-inst.exe "$SEVEN_URL"
rm -rf 7zx && ./7zr.exe x -y -o7zx 7z-inst.exe >/dev/null
cp 7zx/7z.exe 7zx/7z.dll "$BIN"/ && cp 7zx/License.txt "$BIN/7-Zip-License.txt"
# RNNoise model for Clean Up Audio (speech recordings; the models are declared not copyrightable)
curl -sSL -o "$BIN/rnnoise-speech.rnnn" https://raw.githubusercontent.com/GregorR/rnnoise-models/master/somnolent-hogwash-2018-09-01/sh.rnnn
"$BIN/ffmpeg.exe" -hide_banner -version | head -1
"$BIN/qpdf.exe" --version | head -1
echo "yt-dlp $("$BIN/yt-dlp.exe" --version)"
"$BIN/7z.exe" i | sed -n 2p
