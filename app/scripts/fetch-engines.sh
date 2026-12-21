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
# yt-dlp is not in the installer (Kit downloads it on first use); `--with-yt-dlp` fetches it for development and tests that run it
if [ "${1:-}" = "--with-yt-dlp" ]; then curl -sSL -o "$BIN/yt-dlp.exe" https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe; fi
# 7-Zip: the official installer is itself a 7z archive; the tiny standalone 7zr.exe unpacks 7z.exe + 7z.dll
SEVEN_URL=$(curl -sSL https://api.github.com/repos/ip7z/7zip/releases/latest | grep -o 'https://[^"]*-x64\.exe' | head -1)
curl -sSL -o 7zr.exe https://www.7-zip.org/a/7zr.exe
curl -sSL -o 7z-inst.exe "$SEVEN_URL"
rm -rf 7zx && ./7zr.exe x -y -o7zx 7z-inst.exe >/dev/null
cp 7zx/7z.exe 7zx/7z.dll "$BIN"/ && cp 7zx/License.txt "$BIN/7-Zip-License.txt"
# ExifTool (Phil Harvey): official Windows 64-bit package from SourceForge, checked against exiftool.org's checksums.
# exiftool(-k).exe is renamed to exiftool.exe (no "press a key" pause); it needs its exiftool_files folder next to it.
ET_VER=$(curl -sSL https://exiftool.org/ver.txt | tr -d '[:space:]')
curl -sSL -o et.zip "https://sourceforge.net/projects/exiftool/files/exiftool-${ET_VER}_64.zip/download"
ET_SUM=$(curl -sSL https://exiftool.org/checksums.txt | grep "SHA2-256(exiftool-${ET_VER}_64.zip)" | sed 's/.*= *//' | tr -d '[:space:]')
echo "$ET_SUM *et.zip" | sha256sum -c -
rm -rf etx && mkdir etx && unzip -q et.zip -d etx
cp etx/*/"exiftool(-k).exe" "$BIN/exiftool.exe" && rm -rf "$BIN/exiftool_files" && cp -r etx/*/exiftool_files "$BIN/" && chmod -R u+w "$BIN/exiftool_files"  # the zip marks files read-only; Tauri must be able to overwrite its copies
# Trim what ExifTool never loads (6D): other languages (`-lang`, unused), the tag-name manuals, and Perl's own test/build modules.
EXL="$BIN/exiftool_files/lib"
rm -rf "$EXL/Image/ExifTool/Lang" "$EXL/Image/ExifTool/TagNames.pod" "$EXL/Image/ExifTool/MIEUnits.pod" "$EXL/Test" "$EXL/TAP" "$EXL/ExtUtils" "$EXL/CPAN" "$EXL/Benchmark.pm"
# RNNoise model for Clean Up Audio (speech recordings; the models are declared not copyrightable)
curl -sSL -o "$BIN/rnnoise-speech.rnnn" https://raw.githubusercontent.com/GregorR/rnnoise-models/master/somnolent-hogwash-2018-09-01/sh.rnnn
"$BIN/ffmpeg.exe" -hide_banner -version | head -1
"$BIN/qpdf.exe" --version | head -1
[ -f "$BIN/yt-dlp.exe" ] && echo "yt-dlp $("$BIN/yt-dlp.exe" --version)"
"$BIN/7z.exe" i | sed -n 2p
echo "ExifTool $("$BIN/exiftool.exe" -ver)"
