"""Check the two staged WordCut archives without executing their contents."""

import base64
import csv
import gzip
import hashlib
import io
import json
import sys
import tarfile
import zipfile
import zlib
from email.parser import BytesParser
from pathlib import Path


def verify_wheel(path: Path, version: str) -> None:
    prefix = f"wordcut_studio-{version}.dist-info/"
    required = {"wordcut/" + name for name in (
        "__init__.py", "engine.mjs", "ZOD-LICENSE.txt", "py.typed"
    )}
    required.update(prefix + name for name in ("METADATA", "WHEEL", "RECORD"))
    licenses = {prefix + "LICENSE", prefix + "licenses/LICENSE"}
    allowed = required | licenses | {prefix + "top_level.txt"}

    try:
        with zipfile.ZipFile(path) as wheel:
            names = set(wheel.namelist())
            if (len(wheel.infolist()) != len(names) or not required <= names <= allowed
                    or len(names & licenses) != 1):
                raise SystemExit("Unexpected wheel contents")
            meta = BytesParser().parsebytes(wheel.read(prefix + "METADATA"))
            if meta.get("Name") != "wordcut-studio" or meta.get("Version") != version:
                raise SystemExit("Wheel metadata does not match the release")
            record = prefix + "RECORD"
            rows = list(csv.reader(io.StringIO(wheel.read(record).decode("utf8"))))
            expected = [[record, "", ""]]
            for name in names - {record}:
                data = wheel.read(name)
                digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode().rstrip("=")
                expected.append([name, "sha256=" + digest, str(len(data))])
            if sorted(rows) != sorted(expected):
                raise SystemExit("Wheel RECORD mismatch")
            references = {
                "wordcut/engine.mjs": Path("build/toolkit-engine.mjs"),
                "wordcut/__init__.py": Path("python/wordcut/__init__.py"),
                "wordcut/ZOD-LICENSE.txt": Path("node_modules/zod/LICENSE"),
                next(iter(names & licenses)): Path("LICENSE"),
            }
            for name, source in references.items():
                if not source.is_file() or wheel.read(name) != source.read_bytes():
                    raise SystemExit(f"Wheel differs from the current build at {name}. Rebuild both packages.")
            if wheel.read("wordcut/py.typed"):
                raise SystemExit("Unexpected content in wordcut/py.typed")
    except (zipfile.BadZipFile, UnicodeError, csv.Error) as exc:
        raise SystemExit("Invalid wheel") from exc


def verify_npm(path: Path, version: str) -> None:
    files = {"package/" + name for name in (
        "LICENSE", "README.md", "index.d.ts", "index.js", "cli.js", "mcp.js",
        "package.json", "job-v1.schema.json", "edl-v5.schema.json"
    )}
    # Reading a tar member can leave the final gzip CRC and size unread.
    # Validate the complete stream first, with bounded memory on both Python versions.
    try:
        with gzip.open(path, "rb") as stream:
            while stream.read(64 * 1024):
                pass
    except (EOFError, OSError, zlib.error) as exc:
        raise SystemExit("Invalid gzip stream") from exc
    with tarfile.open(path, "r:gz") as tar:
        entries = tar.getmembers()
        if (len(entries) != len(files) or set(tar.getnames()) != files
                or any(not entry.isfile() for entry in entries)):
            raise SystemExit("Unexpected npm contents")
        pkg = json.load(tar.extractfile("package/package.json"))
        if pkg.get("name") != "@zzgtylor/wordcut" or pkg.get("version") != version:
            raise SystemExit("Incorrect npm package or version")
        for item in entries:
            source = Path("build/wordcut") / item.name.removeprefix("package/")
            if tar.extractfile(item).read() != source.read_bytes():
                raise SystemExit(f"npm archive differs from the build at {item.name}")


if __name__ == "__main__":
    version, wheel, tarball = sys.argv[1:]
    verify_wheel(Path(wheel), version)
    verify_npm(Path(tarball), version)
