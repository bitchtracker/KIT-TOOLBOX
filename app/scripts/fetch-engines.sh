#!/usr/bin/env bash
# Download the bundled open-source engines into src-tauri/bin (run from the app folder, in git-bash).
#   ffmpeg/ffprobe: BtbN GPL shared build   qpdf: official MSVC build   7-Zip: official GitHub release
#   ExifTool: official Windows package      RNNoise speech model: GregorR/rnnoise-models
#   yt-dlp (only with --with-yt-dlp; Kit downloads it on first use): official release
#
# Every download is pinned to an exact version (URLs below) and checked against scripts/engines.sha256 before it is
# unpacked; the files that land in src-tauri/bin are checked again. Any difference stops the script and nothing is
# copied. To move to a newer version: change the pins below, then run
#     bash scripts/fetch-engines.sh --update-manifest [--with-yt-dlp]
# which downloads WITHOUT verification and rewrites scripts/engines.sha256. Review the new downloads (release notes,
# the publisher's own checksums) and commit the manifest together with this script.
set -euo pipefail

FFMPEG_TAG="autobuild-2026-12-18-12-47"
FFMPEG_FILE="ffmpeg-n9.1-55-g7b14643730-win64-gpl-shared-9.1.zip"
QPDF_VER="12.4.3"
SEVENZIP_VER="26.06" # release tag; the installer is named 7z2606-x64.exe
EXIFTOOL_VER="13.69"
RNNOISE_COMMIT="3eee541a283fd3b8f81b85b1748e3b9ccbefa04d"
YTDLP_VER="2026.12.12"

APP="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$APP/src-tauri/bin"
MANIFEST="$APP/scripts/engines.sha256"
TMP="${TMPDIR:-/tmp}/kit-engines"
UPDATE=0
WITH_YTDLP=0
for a in "$@"; do
  case "$a" in
    --update-manifest) UPDATE=1 ;;
    --with-yt-dlp) WITH_YTDLP=1 ;;
    *) echo "usage: fetch-engines.sh [--with-yt-dlp] [--update-manifest]" >&2; exit 2 ;;
  esac
done
export LC_ALL=C

if [ "$UPDATE" = 0 ] && [ ! -s "$MANIFEST" ]; then
  echo "fetch-engines: $MANIFEST is missing. It lists the expected SHA-256 of every download; refusing to fetch unverified engines." >&2
  echo "Restore it from git, or create it deliberately with: bash scripts/fetch-engines.sh --update-manifest" >&2
  exit 1
fi

DL="$TMP/download"
WORK="$TMP/work"
STAGE="$TMP/stage"
rm -rf "$DL" "$WORK" "$STAGE"
mkdir -p "$DL" "$WORK" "$STAGE" "$BIN"

get() { curl -fSL --retry 3 --retry-delay 2 --retry-connrefused -o "$DL/$2" "$1"; }

# ---- 1. download (pinned URLs)
get "https://github.com/BtbN/FFmpeg-Builds/releases/download/$FFMPEG_TAG/$FFMPEG_FILE" "$FFMPEG_FILE"
get "https://github.com/qpdf/qpdf/releases/download/v$QPDF_VER/qpdf-$QPDF_VER-msvc64.zip" "qpdf-$QPDF_VER-msvc64.zip"
SEVEN_INST="7z${SEVENZIP_VER//./}-x64.exe"
# 7zr.exe is the tiny standalone 7-Zip that unpacks the official installer (itself a 7z archive)
get "https://github.com/ip7z/7zip/releases/download/$SEVENZIP_VER/7zr.exe" "7zr.exe"
get "https://github.com/ip7z/7zip/releases/download/$SEVENZIP_VER/$SEVEN_INST" "$SEVEN_INST"
get "https://sourceforge.net/projects/exiftool/files/exiftool-${EXIFTOOL_VER}_64.zip/download" "exiftool-${EXIFTOOL_VER}_64.zip"
# RNNoise model for Clean Up Audio (speech recordings; the models are declared not copyrightable), pinned to a commit
get "https://raw.githubusercontent.com/GregorR/rnnoise-models/$RNNOISE_COMMIT/somnolent-hogwash-2018-09-01/sh.rnnn" "sh.rnnn"
# yt-dlp is not in the installer; `--with-yt-dlp` fetches it for development and tests that run it
if [ "$WITH_YTDLP" = 1 ]; then get "https://github.com/yt-dlp/yt-dlp/releases/download/$YTDLP_VER/yt-dlp.exe" "yt-dlp.exe"; fi

# ---- 2. verify the downloads before anything is unpacked or run
manifest_text() { tr -d "\r" < "$MANIFEST"; } # tolerant of a CRLF checkout
manifest_lines() { manifest_text | grep -E "^[0-9a-f]{64}  $1/" || true; }
if [ "$UPDATE" = 0 ]; then
  if [ "$WITH_YTDLP" = 1 ]; then manifest_lines download; else manifest_lines download | grep -v ' download/yt-dlp\.exe$' || true; fi | sed 's| download/|  |' > "$WORK/dl.sha"
  expected=$(wc -l < "$WORK/dl.sha")
  listed=$(ls "$DL" | wc -l)
  if [ "$expected" != "$listed" ]; then
    echo "fetch-engines: scripts/engines.sha256 does not list exactly the downloaded files ($listed downloaded, $expected listed)." >&2
    echo "If you changed a pin in this script, run: bash scripts/fetch-engines.sh --update-manifest" >&2
    exit 1
  fi
  if ! (cd "$DL" && sha256sum -c "$WORK/dl.sha"); then
    echo "fetch-engines: a download does not match scripts/engines.sha256. Nothing was installed." >&2
    echo "An upstream file changed or the download was tampered with. Do not release this build. If the change is expected, review it and run: bash scripts/fetch-engines.sh --update-manifest" >&2
    exit 1
  fi
fi

# ---- 3. unpack into a staging folder that has the layout of src-tauri/bin
(cd "$WORK" && unzip -q "$DL/$FFMPEG_FILE" -d ffx && unzip -q "$DL/qpdf-$QPDF_VER-msvc64.zip" -d qx && unzip -q "$DL/exiftool-${EXIFTOOL_VER}_64.zip" -d etx)
cp "$WORK"/ffx/*/bin/ffmpeg.exe "$WORK"/ffx/*/bin/ffprobe.exe "$WORK"/ffx/*/bin/*.dll "$STAGE"/
cp "$WORK"/qx/*/bin/qpdf.exe "$WORK"/qx/*/bin/*.dll "$STAGE"/
# 7-Zip: the official installer is itself a 7z archive; 7zr.exe unpacks 7z.exe + 7z.dll
"$DL/7zr.exe" x -y -o"$WORK/7zx" "$DL/$SEVEN_INST" >/dev/null
cp "$WORK/7zx/7z.exe" "$WORK/7zx/7z.dll" "$STAGE"/ && cp "$WORK/7zx/License.txt" "$STAGE/7-Zip-License.txt"
# ExifTool (Phil Harvey): exiftool(-k).exe is renamed to exiftool.exe (no "press a key" pause); it needs its exiftool_files folder next to it.
cp "$WORK"/etx/*/"exiftool(-k).exe" "$STAGE/exiftool.exe" && cp -r "$WORK"/etx/*/exiftool_files "$STAGE/"
chmod -R u+w "$STAGE/exiftool_files" # the zip marks files read-only; Tauri must be able to overwrite its copies
# Trim what ExifTool never loads (6D): other languages (`-lang`, unused), the tag-name manuals, and Perl's own test/build modules.
EXL="$STAGE/exiftool_files/lib"
rm -rf "$EXL/Image/ExifTool/Lang" "$EXL/Image/ExifTool/TagNames.pod" "$EXL/Image/ExifTool/MIEUnits.pod" "$EXL/Test" "$EXL/TAP" "$EXL/ExtUtils" "$EXL/CPAN" "$EXL/Benchmark.pm"
cp "$DL/sh.rnnn" "$STAGE/rnnoise-speech.rnnn"

# ---- 4. verify (or, with --update-manifest, record) what will be installed
staged_files() { (cd "$STAGE" && find . -type f | sed 's|^\./||' | sort); }
if [ "$UPDATE" = 1 ]; then
  {
    { [ -f "$MANIFEST" ] && manifest_text | grep -E '^#'; } 2>/dev/null | grep -v '^# download only checked' || cat <<'EOF'
# SHA-256 of everything scripts/fetch-engines.sh downloads and installs into src-tauri/bin (sha256sum format).
# `download/` = the archives as published (checked before anything is unpacked); `bin/` = the files placed in src-tauri/bin.
# The script fails when any entry differs. After deliberately changing a pinned version in the script, review the new
# downloads and run `bash scripts/fetch-engines.sh --update-manifest` to rewrite this file (keep it in the same commit).
EOF
    (cd "$DL" && ls | grep -v '^yt-dlp\.exe$' | sort | while IFS= read -r f; do echo "$(sha256sum "$f" | cut -d' ' -f1)  download/$f"; done)
    echo "# download only checked with --with-yt-dlp (development and tests; not part of the installer)"
    if [ "$WITH_YTDLP" = 1 ]; then echo "$(sha256sum "$DL/yt-dlp.exe" | cut -d' ' -f1)  download/yt-dlp.exe"; else manifest_lines download | grep ' download/yt-dlp\.exe$' || true; fi
    staged_files | while IFS= read -r f; do echo "$(sha256sum "$STAGE/$f" | cut -d' ' -f1)  bin/$f"; done
  } > "$WORK/new.sha"
  mv "$WORK/new.sha" "$MANIFEST"
  echo "fetch-engines: wrote $MANIFEST. Review it (git diff) before committing."
else
  manifest_lines bin | sed 's| bin/|  |' > "$WORK/bin.sha"
  if ! diff <(staged_files) <(sed 's/^[0-9a-f]*  //' "$WORK/bin.sha" | sort) >/dev/null; then
    echo "fetch-engines: the unpacked files are not the files listed in scripts/engines.sha256. Nothing was installed." >&2
    exit 1
  fi
  if ! (cd "$STAGE" && sha256sum --quiet -c "$WORK/bin.sha"); then
    echo "fetch-engines: an unpacked file does not match scripts/engines.sha256. Nothing was installed." >&2
    exit 1
  fi
fi
if [ "$WITH_YTDLP" = 1 ]; then cp "$DL/yt-dlp.exe" "$STAGE/yt-dlp.exe"; fi

# ---- 5. install (only reached when everything above passed)
rm -rf "$BIN/exiftool_files"
cp -r "$STAGE"/. "$BIN"/
chmod -R u+w "$BIN/exiftool_files"
"$BIN/ffmpeg.exe" -hide_banner -version | head -1
"$BIN/qpdf.exe" --version | head -1
[ -f "$BIN/yt-dlp.exe" ] && echo "yt-dlp $("$BIN/yt-dlp.exe" --version)"
"$BIN/7z.exe" i | sed -n 2p
echo "ExifTool $("$BIN/exiftool.exe" -ver)"
