#!/usr/bin/env bash
# Downloads static ffmpeg and ffprobe for Linux (x64, GPL build with x264,
# libvpx (VP9), zscale for HDR and libass for subtitles) into vendor/ffmpeg, from
# the latest release build of BtbN/FFmpeg-Builds (the same source as the Windows
# one). The .deb ships them in resources/ffmpeg (see "extraResources" in package.json).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$root/vendor/ffmpeg"

if [ -x "$out/ffmpeg" ] && [ -x "$out/ffprobe" ]; then
  echo "ffmpeg is already in $out"
  exit 0
fi
[ "$(uname -s)" = "Linux" ] || echo "warning: this ffmpeg is for Linux x64; it does not run here" >&2

auth=()
if [ -n "${GITHUB_TOKEN:-}" ]; then auth=(-H "Authorization: Bearer $GITHUB_TOKEN"); fi
get() { curl -fsSL --retry 5 --retry-delay 3 --retry-all-errors -A "chriscut-build" "$@"; }

# Release branch builds (e.g. ffmpeg-n7.1-latest-linux64-gpl-7.1.tar.xz), newest first.
url="$(get "${auth[@]}" "https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/tags/latest" |
  grep -o -E '"browser_download_url": *"[^"]+"' |
  grep -o -E 'https://[^"]+/ffmpeg-n[0-9]+\.[0-9]+-latest-linux64-gpl-[0-9]+\.[0-9]+\.tar\.xz' |
  sort -V -r | head -n 1)"
[ -n "$url" ] || { echo "error: no linux64-gpl build found in BtbN/FFmpeg-Builds" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "Downloading ${url##*/}"
get -o "$tmp/ffmpeg.tar.xz" "$url"
tar -xJf "$tmp/ffmpeg.tar.xz" -C "$tmp"
dir="$(dirname "$(dirname "$(find "$tmp" -type f -path '*/bin/ffmpeg' | head -n 1)")")"
[ -x "$dir/bin/ffmpeg" ] && [ -x "$dir/bin/ffprobe" ] || { echo "error: ffmpeg not found in the archive" >&2; exit 1; }

mkdir -p "$out"
cp "$dir/bin/ffmpeg" "$dir/bin/ffprobe" "$out/"
chmod 755 "$out/ffmpeg" "$out/ffprobe"
cp "$dir/LICENSE.txt" "$out/LICENSE-ffmpeg.txt" 2>/dev/null || true
"$out/ffmpeg" -hide_banner -version | head -n 1
