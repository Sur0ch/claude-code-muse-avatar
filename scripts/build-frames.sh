#!/usr/bin/env bash
# Builds the four frame files the mod plays, one from each of your own clips.
# Each clip becomes a strip of 77 frames, 92 px square, stored as base64 JPEG.
#
#   scripts/build-frames.sh idle.mp4 working.mp4 making.mp4 levelup.mp4
#
# Needs ffmpeg. Square clips of about 8 seconds work best. Keep each output
# under 128 KB: the desktop app refuses an SVG longer than 131072 characters.
set -euo pipefail

if [ "$#" -ne 4 ]; then
  echo "usage: $0 idle.mp4 working.mp4 making.mp4 levelup.mp4" >&2
  exit 1
fi

out="$(cd "$(dirname "$0")/.." && pwd)/plugins/muse-avatar/assets"
names=(idle working making levelup)
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

for i in 0 1 2 3; do
  clip="${@:$((i + 1)):1}"
  name="${names[$i]}"
  ffmpeg -v error -y -i "$clip" \
    -vf "fps=77/8,scale=92:92:flags=lanczos,tile=77x1" -frames:v 1 -q:v 11 "$tmp/$name.jpg"
  base64 -w 0 "$tmp/$name.jpg" > "$out/$name.txt"
  echo "$name: $(wc -c < "$out/$name.txt") characters"
done
