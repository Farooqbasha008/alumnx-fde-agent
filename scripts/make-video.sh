#!/usr/bin/env bash
# Assemble the explanation video from the captured screens plus narration.
#
#   bash scripts/make-video.sh [output.mp4]
#
# Narration: drop video/narration-1.wav ... narration-4.wav in place first (the
# text for each is in video/narration-N.txt, and `tools speak` generates the
# audio from it). Each slide then lasts its narration plus a one second tail.
# With no narration the script still builds a silent cut, which is useful for
# checking the visuals and the timing.
set -euo pipefail
cd "$(dirname "$0")/.."

OUT=${1:-video/alumnx-demo.mp4}
FPS=30
WIDTH=1600
# Every slide is padded onto one fixed canvas. The screens are 1600x813 and the
# architecture diagram is 1748x975; without a fixed canvas the last segment is a
# different size from the others and the concat produces a stream whose
# resolution changes partway through.
HEIGHT=814

SLIDES=(video/01-chat.png video/02-dashboard.png video/03-dashboard-lower.png video/04-architecture.png)
SILENT_LENGTH=22
TMP=$(mktemp -d)
LIST="$TMP/list.txt"
: > "$LIST"

for i in "${!SLIDES[@]}"; do
  n=$((i + 1))
  slide="${SLIDES[$i]}"
  audio="video/narration-${n}.wav"
  seg="$TMP/seg-${n}.mp4"

  if [ -f "$audio" ]; then
    dur=$(ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$audio")
    dur=$(awk -v d="$dur" 'BEGIN{printf "%.2f", d + 1.0}')
    echo "slide ${n}: ${slide} with ${audio} (${dur}s)"
    ffmpeg -y -v error -loop 1 -i "$slide" -i "$audio" \
      -filter_complex "[0:v]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=white,format=yuv420p[v];[1:a]apad=pad_dur=0.5,atrim=0:${dur},asetpts=N/SR/TB[a]" \
      -map "[v]" -map "[a]" -t "$dur" -r "$FPS" -c:v libx264 -preset medium -crf 20 -c:a aac -b:a 128k "$seg"
  else
    echo "slide ${n}: ${slide} silent (${SILENT_LENGTH}s)"
    ffmpeg -y -v error -loop 1 -i "$slide" \
      -f lavfi -t "$SILENT_LENGTH" -i anullsrc=channel_layout=stereo:sample_rate=44100 \
      -filter_complex "[0:v]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=white,format=yuv420p[v]" \
      -map "[v]" -map 1:a -t "$SILENT_LENGTH" -r "$FPS" -c:v libx264 -preset medium -crf 20 -c:a aac -b:a 128k "$seg"
  fi
  echo "file '$seg'" >> "$LIST"
done

ffmpeg -y -v error -f concat -safe 0 -i "$LIST" -c copy "$OUT"
echo "wrote $OUT"
ffprobe -v error -show_entries format=duration:stream=width,height -of default=nw=1 "$OUT"
rm -rf "$TMP"
