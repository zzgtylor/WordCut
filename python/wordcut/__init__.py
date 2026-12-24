"""Edit timed transcripts with the WordCut engine bundled in this wheel."""

import json
import os
from pathlib import Path
import shutil
import subprocess
from typing import Any, Iterable, Optional, Union

PathLike = Union[str, os.PathLike]
Job = dict[str, Any]
__all__ = ["WordCutError", "init", "plan", "validate", "rough_cut", "export", "render"]


class WordCutError(RuntimeError):
    """Invalid edit, missing local dependency or failed export."""


def _run(args: list[str], job: Optional[Job] = None) -> str:
    node = shutil.which("node")
    if node is None:
        raise WordCutError("Install Node.js 22.12 or newer and add node to PATH.")
    data = json.dumps(job, ensure_ascii=False, allow_nan=False) if job is not None else ""
    result = subprocess.run(
        [node, str(Path(__file__).with_name("engine.mjs")), *args],
        input=data, capture_output=True, encoding="utf-8", check=False,
    )
    if result.returncode:
        raise WordCutError(result.stderr.strip() or "The local WordCut process stopped.")
    return result.stdout


def _media(paths: Iterable[PathLike]) -> list[str]:
    if isinstance(paths, (str, os.PathLike)):
        paths = [paths]
    return [item for path in paths for item in ("--media", str(Path(path).resolve()))]


def _fps(fps: Optional[float]) -> list[str]:
    return [] if fps is None else ["--fps", str(fps)]


def init(script: PathLike, media: Iterable[PathLike], *, listen: bool = False) -> Job:
    """Read a local transcript or EDL and fingerprint the originals. Needs ffprobe.

    Use listen=True to mark pauses in which somebody may speak. rough_cut() shortens
    the other pauses only after this check. It needs FFmpeg.
    """
    args = ["init", str(Path(script).resolve()), *_media(media)]
    return json.loads(_run([*args, "--listen"] if listen else args))


def plan(job: Job) -> dict[str, Any]:
    """Inspect tokens (including pauses), edited clips, cues and suggestions."""
    return json.loads(_run(["plan", "-"], job))


def validate(job: Job) -> dict[str, Any]:
    """Return duration and counts, or raise WordCutError without touching media."""
    return json.loads(_run(["validate", "-"], job))


def rough_cut(job: Job) -> dict[str, Any]:
    """Apply the suggestions that need no listening. Return the job and what is left to review.

    Pauses are only shortened after init(..., listen=True).
    """
    return json.loads(_run(["rough", "-"], job))


def export(job: Job, format: str, *, fps: Optional[float] = None) -> str:
    """Return text, SRT, VTT, XML, FCPXML, plan or Studio EDL as a string."""
    return _run(["export", "-", "--format", format, *_fps(fps)], job)


def render(
    job: Job, media: Iterable[PathLike], output: PathLike, *, fps: Optional[float] = None, clean: bool = False
) -> dict[str, Any]:
    """Render verified media locally with FFmpeg. Existing files are never replaced.

    Use clean=True to lower steady background noise and set the loudness to -16 LUFS.
    """
    args = ["render", "-", *_media(media), "--out", str(Path(output).absolute()), *_fps(fps)]
    if clean:
        args.append("--clean")
    return json.loads(_run(args, job))
