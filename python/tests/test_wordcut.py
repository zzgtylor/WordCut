import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from wordcut import WordCutError, export, init, plan, render, rough_cut, validate

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = json.loads((ROOT / "examples/two-takes.json").read_text(encoding="utf-8"))


class WordCutTests(unittest.TestCase):
    def test_round_trip_matches_standalone_sdk(self):
        result = plan(EXAMPLE)
        self.assertEqual(result["duration"], 3)
        self.assertEqual(validate(EXAMPLE)["duration"], 3)
        cli = ROOT / "build/wordcut/cli.js"
        expected = subprocess.check_output(
            ["node", str(cli), "plan", str(ROOT / "examples/two-takes.json")]
        )
        self.assertEqual(result, json.loads(expected))
        self.assertEqual(export(EXAMPLE, "txt"), "Sam: Keep this.\n\nMei: 好。")
        self.assertNotIn("um,", export(EXAMPLE, "srt"))
        self.assertIn("<fcpxml", export(EXAMPLE, "fcpxml", fps=25))

    def test_invalid_requests(self):
        with self.assertRaisesRegex(WordCutError, "index"):
            plan({**EXAMPLE, "edits": [{"op": "cut", "indices": [99]}]})
        with self.assertRaises(WordCutError):
            export(EXAMPLE, "unknown")
        with self.assertRaises(ValueError):
            plan({**EXAMPLE, "duration": float("nan")})

    def test_rough_cut_leaves_doubtful_suggestions_for_review(self):
        job = {**EXAMPLE, "edits": []}
        result = rough_cut(job)
        self.assertLess(plan(result["job"])["duration"], plan(job)["duration"])
        self.assertTrue(all(not row.get("reviewFirst") for row in result["applied"]))
        self.assertEqual(job["edits"], [])

    def test_render_real_audio_and_do_not_overwrite(self):
        audio = ROOT / "public/demo-en.mp3"
        job = init(ROOT / "src/demo-en.json", [audio])
        job["edits"] = [{"op": "cut", "indices": [21]}]
        self.assertEqual(json.loads(export(job, "edl"))["version"], 5)
        checked = init(ROOT / "src/demo-en.json", [audio], listen=True)
        self.assertGreater(len(rough_cut(checked)["applied"]), len(rough_cut(job)["applied"]))
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp) / "采访.wav"
            result = render(job, [audio], out)
            self.assertAlmostEqual(result["duration"], plan(job)["duration"], places=3)
            self.assertEqual(out.read_bytes()[:4], b"RIFF")
            clean = render(job, [audio], Path(temp) / "clean.mp3", clean=True)
            self.assertIn("noiseKept", clean)
            with self.assertRaisesRegex(WordCutError, "exist"):
                render(job, [audio], out)


if __name__ == "__main__":
    unittest.main()
