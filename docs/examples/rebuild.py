"""Regenerate the fixture from the WordCut source tree and verify the cuts."""
import argparse
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import subprocess as sp
import sys
import xml.etree.ElementTree as ET

import numpy as np

HERE = Path("public/examples")
SOURCE = HERE / "before.mp4"
AFTER = HERE / "after.mp4"
FF = ["ffmpeg", "-nostdin", "-v", "error", "-y"]
CODEC = [
    "-c:v", "libx264", "-threads", "4", "-preset", "medium",
    "-crf", "27", "-tune", "animation", "-g", "250", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-ar", "48000", "-b:a", "64k", "-movflags", "+faststart",
]


def illustrate():
    draw = [sys.executable, "docs/examples/illustrate.py"]
    with sp.Popen(draw, stdout=sp.PIPE) as proc:
        sp.run(FF + [
            "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "960x540", "-r", "25",
            "-i", "-", "-i", "public/demo-en.mp3", "-map", "0:v", "-map", "1:a",
            "-t", "30", *CODEC, SOURCE,
        ], stdin=proc.stdout, check=True)
        assert proc.wait() == 0


def spans():
    # Minimal parser for this project's own exported 25 fps, one-source timeline.
    def frames(seconds):
        value = Fraction(seconds.removesuffix("s")) * 25
        assert value.denominator == 1
        return int(value)

    xml = ET.parse(HERE / "after.fcpxml")
    assert xml.find(".//media-rep").attrib["src"] == "file:///" + SOURCE.name
    assert xml.find(".//format").attrib["frameDuration"] == "1/25s"
    rows = []
    output_frame = 0
    for clip in xml.findall(".//spine/asset-clip"):
        start = frames(clip.attrib["start"])
        length = frames(clip.attrib["duration"])
        offset = frames(clip.attrib["offset"])
        assert offset == output_frame and 0 <= start < start + length <= 750
        output_frame += length
        rows.append((start, start + length, offset, output_frame))
    assert output_frame == frames(xml.find(".//sequence").attrib["duration"]) == 559

    # Independently compare the legacy interchange file, including its audio track.
    fcp7 = ET.parse(HERE / "after.xml")
    for kind in ("audio", "video"):
        items = fcp7.findall(f".//media/{kind}/track/clipitem")
        assert rows == [tuple(int(item.findtext(k)) for k in ("in", "out", "start", "end"))
                        for item in items]
    print("Source in/out and output in/out, exclusive ends", rows)
    return rows


def conform(rows, wav):
    # A select expression cannot repeat a safe boundary frame. Concatenate
    # the XML ranges in order, including one-frame holds at fractional cuts.
    inputs = "".join(f"[s{i}]" for i in range(len(rows)))
    outputs = "".join(f"[v{i}]" for i in range(len(rows)))
    filters = [f"[0:v]split={len(rows)}{inputs}"]
    for i, (a, b, _, _) in enumerate(rows):
        filters.append(f"[s{i}]trim=start_frame={a}:end_frame={b},setpts=PTS-STARTPTS[v{i}]")
    filters.append(f"{outputs}concat=n={len(rows)}:v=1:a=0,settb=1/25,setpts=N[out]")
    sp.run(FF + ["-i", SOURCE, "-i", wav, "-filter_complex", ";".join(filters),
                 "-map", "[out]", "-map", "1:a", "-r", "25", "-fps_mode", "cfr",
                 *CODEC, AFTER], check=True)


def timing(path, count):
    streams = json.loads(sp.check_output([
        "ffprobe", "-v", "error", "-show_streams", "-of", "json", path
    ]))["streams"]
    video, audio = streams
    assert video["codec_name"] == "h264" and video["avg_frame_rate"] == "25/1"
    assert int(video["nb_frames"]) == count and float(video["duration"]) == count / 25
    assert audio["codec_name"] == "aac" and audio["sample_rate"] == "48000"
    assert abs(float(audio["duration"]) - count / 25) < 1 / 25
    assert float(video["start_time"]) == float(audio["start_time"]) == 0


def timecodes(path):
    # The visible source counter in the lower left panel changes every frame.
    pixels = sp.check_output(FF + [
        "-i", path, "-vf", "crop=100:30:354:448,format=gray", "-f", "rawvideo", "-"
    ])
    return np.frombuffer(pixels, np.uint8).reshape(-1, 3000).astype(np.int16)


def verify(rows, video=AFTER):
    timing(SOURCE, 750)
    timing(video, 559)
    source = timecodes(SOURCE)
    actual = timecodes(video)
    expected = np.concatenate([np.arange(a, b) for a, b, _, _ in rows])
    # Match against every source timecode by normalized pixel correlation.
    def normalized(v):
        v = v.astype(np.float32)
        v -= v.mean(axis=1, keepdims=True)
        return v / np.linalg.norm(v, axis=1, keepdims=True)
    scores = np.einsum("ik,jk->ij", normalized(actual), normalized(source))
    assert np.isfinite(scores).all()
    found = np.argmax(scores, axis=1)
    assert np.array_equal(found, expected), np.flatnonzero(found != expected)
    print("Verified both XML files and all", len(found), "retained timecodes.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--reuse-video", action="store_true", help="keep the original MP4")
    mode.add_argument("--verify-export", type=Path, metavar="MP4",
                      help="check an exported City Walks edit without regenerating the example")
    args = parser.parse_args()
    if args.verify_export is not None:
        verify(spans(), args.verify_export.resolve(strict=True))
        sys.exit(0)

    HERE.mkdir(exist_ok=True)
    with TemporaryDirectory() as temp:
        sp.run(["node", "--import", "tsx", "docs/examples/export.mjs", temp], check=True)
        if not args.reuse_video:
            illustrate()
        rows = spans()
        conform(rows, Path(temp) / "edited.wav")
        verify(rows)
