"""Builds the avatar frame files the mod plays, from four clips of your own.

    python scripts/build-avatar.py <folder with idle/working/making/levelup .mp4> [name]

Writes plugins/muse-avatar/assets/<name>/<set>/<clip>.json, <name> being the
folder's name unless given, for two sets:

  small  the pane's normal view and the mini avatar: one picture each
  large  the large view: sharper frames, split over several pictures

The desktop app takes an Svg of at most 131072 characters, too few for a sharp
clip. So the frames of a clip are cut into segments that each fit one Svg; the
mod stacks the segments and each shows its frames in its own time.

The looping clips (idle, working, making) get their last half second blended
into their first, so the loop has no jump, unless the clip already ends
where it starts. Needs ffmpeg and Pillow.
"""

import base64
import io
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

from PIL import Image

CLIPS = ["idle", "working", "making", "levelup"]
LOOPS = {"idle", "working", "making"}
FADE = 0.5
# First and last frame this alike (SSIM) count as a clip that loops as made.
SAME = 0.95
# Base64 characters a segment may hold: the Svg's limit less room for markup.
BUDGET = 131072 - 12000
SETS = {
    # name: (pixels a side, frames a second, JPEG quality, most segments)
    "small": (120, 8, 70, 3),
    "large": (320, 12, 78, 12),
}

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "plugins" / "muse-avatar" / "assets"


def loops_already(clip: pathlib.Path) -> bool:
    """Whether the clip's last frame is its first again (SSIM): then it loops as made."""
    ran = subprocess.run(
        ["ffmpeg", "-i", str(clip), "-sseof", "-0.05", "-i", str(clip),
         "-lavfi", "[0:v]trim=end_frame=1[a];[1:v]trim=end_frame=1[b];[a][b]ssim", "-f", "null", "-"],
        capture_output=True, text=True,
    )
    found = re.search(r"All:([0-9.]+)", ran.stderr)
    return found is not None and float(found.group(1)) >= SAME


def duration(clip: pathlib.Path) -> float:
    ran = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(clip)],
        capture_output=True, text=True, check=True,
    )
    return float(ran.stdout.strip())


def frames_of(clip: pathlib.Path, name: str, px: int, fps: float, work: pathlib.Path) -> list[pathlib.Path]:
    """The clip's frames as PNG files, the loop's seam blended for a loop."""
    folder = pathlib.Path(tempfile.mkdtemp(prefix=f"{name}-{px}-{fps}-", dir=work))
    scale = f"fps={fps},scale={px}:{px}:flags=lanczos"
    if name in LOOPS and not loops_already(clip):
        d = duration(clip)
        graph = (
            f"[0:v]trim={FADE}:{d},setpts=PTS-STARTPTS[a];"
            f"[0:v]trim=0:{FADE},setpts=PTS-STARTPTS[b];"
            f"[a][b]xfade=transition=fade:duration={FADE}:offset={d - 2 * FADE},{scale}[v]"
        )
        args = ["-filter_complex", graph, "-map", "[v]"]
    else:
        args = ["-vf", scale]
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-i", str(clip), *args, str(folder / "%04d.png")],
        check=True,
    )
    return sorted(folder.glob("*.png"))


def jpeg(path: pathlib.Path, quality: int) -> str:
    buffer = io.BytesIO()
    Image.open(path).convert("RGB").save(buffer, "JPEG", quality=quality, optimize=True, progressive=False)
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def pack(frames: list[str]) -> list[list[str]]:
    """Consecutive frames into segments of at most BUDGET characters."""
    segments: list[list[str]] = [[]]
    used = 0
    for frame in frames:
        cost = len(frame) + 200
        if segments[-1] and used + cost > BUDGET:
            segments.append([])
            used = 0
        segments[-1].append(frame)
        used += cost
    return segments


def build(clip: pathlib.Path, name: str, set_name: str, work: pathlib.Path, out: pathlib.Path) -> None:
    px, fps, quality, most = SETS[set_name]
    while True:
        frames = [jpeg(p, quality) for p in frames_of(clip, name, px, fps, work)]
        segments = pack(frames)
        if len(segments) <= most:
            break
        # Too much for the segments allowed: fewer frames, then plainer ones.
        if fps > 6:
            fps -= 2
        elif quality > 50:
            quality -= 8
        else:
            raise SystemExit(f"{name} ({set_name}) does not fit in {most} segments")
    (out / set_name).mkdir(parents=True, exist_ok=True)
    data = {"fps": fps, "px": px, "count": len(frames), "loop": name in LOOPS, "segments": segments}
    (out / set_name / f"{name}.json").write_text(json.dumps(data), encoding="utf-8")
    sizes = ", ".join(str(sum(len(f) for f in s) // 1024) + "K" for s in segments)
    print(f"{out.name}/{set_name}/{name}: {px}px {fps}fps q{quality}, {len(frames)} frames, segments {sizes}")


def main() -> None:
    if len(sys.argv) not in (2, 3):
        raise SystemExit(__doc__)
    source = pathlib.Path(sys.argv[1])
    # One folder per avatar: the pane switches between them.
    out = OUT / (sys.argv[2] if len(sys.argv) == 3 else source.resolve().name)
    work = pathlib.Path(tempfile.mkdtemp())
    try:
        for name in CLIPS:
            clip = source / f"{name}.mp4"
            if not clip.exists():
                raise SystemExit(f"missing {clip}")
            for set_name in SETS:
                build(clip, name, set_name, work, out)
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
