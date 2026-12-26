# Contributing to WordCut

Start with the [English demo](https://zzgtylor.github.io/WordCut/) or the Chinese sample under **Import**. Both work without an API key. To test on-device transcription, download the [short reading](./public/voice/before.wav) and import the WAV on its own.

## Two minutes, no code

[Listen to A and B](https://zzgtylor.github.io/WordCut/voice/). B removes “after all”. Does the end of “Greek” sound clipped, or does the breath before “and” sound natural? [Vote or leave one sentence](https://github.com/zzgtylor/WordCut/discussions/26). “No difference on phone speakers” helps too. No recording needed.

## A useful first contribution

- **Test a local export.** Import [the example video](./public/examples/before.mp4) with [its word timings](./public/examples/words.json). Follow the [manual cut](./docs/case-study.md#repeat-the-edit), export MP4 and compare the frame counters. Include your browser version, resolution and any visible drift.
- **Try a timeline round trip.** Cut a phrase in a short test clip you own, export FCPXML or FCP 7 XML and relink the original. Compare a cut near the beginning and one near the end. Report the editor version, frame rate and any drift in frames.
- **Check the edit by ear.** Find a clipped consonant, click or awkward pause. Give the exact words and time in a bundled example. Compare the preview to an exported WAV.
- **Improve a language.** Give two short invented sentences where the same word is a hesitation in one and meaningful in the other. Ambiguous words should stay opt-in.

[Open an issue](https://github.com/zzgtylor/WordCut/issues/new/choose) with steps, expected behavior, actual behavior and browser version. Public issues are searchable. Use synthetic examples. Omit keys, personal paths, raw recordings and project JSON, which can include deleted speech.

## Send a patch

Use Node.js 24 and npm. The first run of the development server or build downloads and verifies the local Whisper files. Fork and clone the repository, then run these commands from its root.

```sh
npm ci
npm run dev
```

Keep changes focused. Add a regression test for timing or export fixes and update both UI languages when changing visible copy. Run the following before opening a pull request.

```sh
npm test
npm run build
```

For an end-to-end check after the build, run `npm run test:browser` with stable Chrome installed and port 4198 available. To use Chrome for Testing, point `WORDCUT_CHROME` to the browser executable. `npm run test:safari` checks the core path in WebKit on desktop and phone screens after `npx playwright install webkit`. The tests use bundled media and need no API key.

Describe what changed and how you verified it. For UI work, a screenshot of the bundled demo helps. Keep generated files, credentials and private media out of commits.

## Choose the checks

Use a failing example before fixing a bug. Run the checks relevant to the change and say which ones you could not run. CI exercises the full build before publication.

| Change | How to verify |
| --- | --- |
| Documentation | Run `npm test` to catch missing local links and inconsistent package versions. Try the instructions in a clean directory. |
| Editor or draft | Run `npm run build`, then `npm run test:browser`. Check undo, redo and reloading an edited draft. Use both languages. For long files try the [browser benchmark](./docs/benchmarks.md) with a fresh profile. |
| Media timing | Add a small fixture, compare decoded audio or video and run [the clock check](./docs/edit-safety.md). Note sample rate, fps and whether the source uses variable frame intervals. For HEVC or HDR, see the optional [phone recordings](./docs/benchmarks.md#phone-recordings). |
| Local retakes | Add a case to [the tests](./tests/roughLocal.test.ts) and run `npm run --silent eval:rough`. Explain missed edits and false positives separately. |
| SDK, CLI, schemas or MCP | Run `npm run build:tools` and `npm run test:tools` with FFmpeg, ffprobe and Python 3.9+ on PATH. The packaging test also uses Bash and shasum. Keep the example plan, TypeScript declarations and CLI results consistent. |
| Python | Follow [the local wheel instructions](./python/README.md), install the built package and run `python3 -m pytest -xvs python/tests`. |
| Docker | Run `bash scripts/test-docker.sh` with Docker running. It checks the Studio health endpoint and a CLI render with networking disabled. |

## Get help or review

Use [Discussions](https://github.com/zzgtylor/WordCut/discussions) for usage questions. Use the [issue forms](https://github.com/zzgtylor/WordCut/issues/new/choose) for reproducible problems and focused changes. Security concerns have a [private channel](./SECURITY.md). Read our [code of conduct](./CODE_OF_CONDUCT.md) and [review process](./MAINTAINERS.md). If you have an idea for a larger change, share the smallest useful example first.

You can also help by [listening to two clips](https://zzgtylor.github.io/WordCut/listening.html), adding a small test or running the [three-second example](./docs/developers.md). Provide media you created or have rights to distribute and keep any attribution with it.

## 中文贡献说明

**不用写代码，两分钟就能参与。** [听一遍 A 和 B](https://zzgtylor.github.io/WordCut/voice/)，B 删了「after all」。留意「Greek」的尾音和「and」前的换气，再[投票或留一句听感](https://github.com/zzgtylor/WordCut/discussions/26)。「手机外放听不出差别」也有帮助，不用上传录音。

[使用答疑](https://github.com/zzgtylor/WordCut/discussions) · [问题模板](https://github.com/zzgtylor/WordCut/issues/new/choose) · [私密报告](./SECURITY.md) · [维护流程](./MAINTAINERS.md)

可以从[剪口盲听](https://zzgtylor.github.io/WordCut/listening.html)、[导入指南](./docs/import-word-json.md)或[开发者示例](./docs/developers.md)开始。修复问题时先写出能复现问题的测试，再修改实现。处理剪辑功能时，请一并验证撤销、重做、重开草稿和实际导出。

欢迎用中文提交问题或补丁。可以用示例试一次本地转写、MP4 导出或时间轴回链，也可以提供一个吞字的剪口或容易误删的词。请附上复现步骤、浏览器或剪辑软件版本、预期与实际效果。优先使用内置示例，切勿上传密钥、私人音视频或包含已删台词的项目文件。修改界面时请同步中英文文案，提交前运行测试和构建。
