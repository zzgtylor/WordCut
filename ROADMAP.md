# WordCut roadmap · 公开路线图

[Try WordCut](https://wordcut-studio-an7.pages.dev/) · [Issues](https://github.com/zzgtylor/WordCut/issues) · [Discussions](https://github.com/zzgtylor/WordCut/discussions) · [How to contribute](./CONTRIBUTING.md)

## In v0.9.0

[Open the workspace](https://wordcut-studio-an7.pages.dev/) and try a Word edit. Save a version before you change a paragraph. Restore it, listen at the join and export the transcript with chapters. We need reports from editors using their own recordings, especially on phones and in longer interviews. [Share the outcome](https://wordcut-studio-an7.pages.dev/feedback) without uploading the recording.

## In v0.8.1

Delete a phrase and compare the pause with **Auto-tighten pauses** on and off. Try a [Word edit](./docs/word.md) with a line that includes a breath. We especially want to know when the shortened pause feels rushed. The [benchmark notes](./docs/benchmarks.md#pause-checks) describe the recordings and limits of our tests.

## In v0.8.0

A [Word document](./docs/word.md) can now drive real cuts and paragraph moves. Test the same edit with and without Track Changes, especially when someone repeats a phrase. [Long speech and phone checks](./docs/benchmarks.md) cover specific recordings. We still need independent listening results, physical phones and real desktop editor projects. The [feedback form](https://wordcut-studio-an7.pages.dev/feedback) accepts fixed choices without a GitHub account.

## In v0.7.0

[SenseVoice](./docs/evaluate-asr.md) makes far fewer mistakes in Mandarin than Whisper Base, and doubtful words are underlined. Joins in pauses are quieter. Exports can lower steady noise, even out the loudness and crop to vertical video. A project package moves an edit with its recordings to another computer. About one in four English words inside Mandarin speech is still wrong. Real rooms, physical phones, Windows and Premiere need checks by people who use them.

## In v0.6.1

Long transcripts keep the playing word in view after a resize or a change to visible paragraphs. [Mandarin retake review](./docs/evaluate-retakes.md) still needs more independent examples. If you spot a miss, share an invented sentence with the word boundaries and the take you would keep.

## In v0.6.0

[Cut part of a sentence](./docs/studio-preview.md#cut-part-of-a-sentence), correct the transcript in place, drag a selection or listen through the joins. Local transcription checks the audio for missed pauses. Mandarin corrections and quieter cut points stay under your control. A useful next test is to time a shared subtitle by hand and report which word, if any, sounded clipped.

## Shipped in the 0.5 series

[Studio](./docs/studio-preview.md) adds multi-source editing, local speech repair, waveform selection, looped trim and stereo export. The [developer toolkit](./docs/developers.md) exposes the same edit decisions through code. The [changelog](./CHANGELOG.md) lists changes and known limits.

- [Meaningful Mandarin words](https://github.com/zzgtylor/WordCut/issues/5) and [mixed-language captions](https://github.com/zzgtylor/WordCut/issues/7) have regression coverage.
- The [English and Chinese JSON walkthrough](./docs/import-word-json.md) resolves [#6](https://github.com/zzgtylor/WordCut/issues/6). The [retake evaluation](./docs/evaluate-retakes.md) resolves [#8](https://github.com/zzgtylor/WordCut/issues/8) with two synthetic conversations. We still need more independent speech examples.

## Next checks

We prioritize loss of edits, incorrect timing, missing words and failed recovery. The open questions below guide the next fixes. Each report should identify the tested release, system, input type, steps and observed result.

| Question | Evidence so far | Smallest useful next result |
| --- | --- | --- |
| Does transcription keep what people say? | [Error rates on public Mandarin recordings](./docs/evaluate-asr.md), [local recognition and tail checks](./e2e/local.spec.ts) and [cloud fixtures](./tests/gemini.test.ts) | Compare the last sentence of a consented recording with a local transcript. For optional live Gemini evidence, see [#1](https://github.com/zzgtylor/WordCut/issues/1). |
| Can I recover a long edit? | [Desktop Safari and Chrome at 1, 3 and 8 hours, including recovery after a quota failure](./docs/benchmarks.md) | [#2](https://github.com/zzgtylor/WordCut/issues/2) Try a long conversation on a different computer or tablet and check undo after reload. |
| Will picture and sound stay together? | [Phone recordings in Studio and the CLI](./docs/benchmarks.md#phone-recordings) and [a synthetic Final Cut Pro round trip](./docs/edit-safety.md) | [#3](https://github.com/zzgtylor/WordCut/issues/3) Relink phone footage in Final Cut Pro or Premiere and report drift in frames. |
| Can I hear the join? | [Randomized, level-matched playback](./docs/listening.md#blind-listening-with-matched-playback-levels) | [#4](https://github.com/zzgtylor/WordCut/issues/4) Report one blind comparison of preview, WAV or MP3, including a result where both sound the same. |
| What should automatic editing leave alone? | [Retake labels](./docs/evaluate-retakes.md) and [protected phrases](./tests/roughLocal.test.ts) | Submit a minimal pair of invented sentences with a word to keep and a word to cut. Include timestamps and speakers. |
| Can a developer adopt the editor without the UI? | [Example job](./examples/two-takes.json), [CLI](./tools/cli.test.mjs), [Python](./python/tests/test_wordcut.py) and [MCP](./tools/mcp.test.mjs) checks | Try a real integration and share a small, redacted example. Note where another tool interpreted time differently. |

## Start here

Try [the blind listening page](https://zzgtylor.github.io/WordCut/listening.html) or pick a [good first issue](https://github.com/zzgtylor/WordCut/labels/good%20first%20issue). For larger ideas, describe the editing workflow in [Discussions](https://github.com/zzgtylor/WordCut/discussions). We use these results to choose changes. There is no fixed delivery date.

## 中文

0.9.0 已开放可安装的文稿工作台。试试在改段落前保存一个版本，导回 Word 修改稿后复核剪口，再恢复版本并导出带章节的文稿。欢迎反馈手机和长访谈的实际结果，无需上传原片。

0.8.1 支持删词后自动优化停顿。欢迎反馈哪些剪口听起来太急。0.8.0 可在 [Word 文档](./docs/word.md#中文)里删词和重排段落，导回试听后再剪辑。欢迎用[匿名反馈](https://wordcut-studio-an7.pages.dev/feedback)记录真机、长对话和桌面剪辑软件的结果。重复口误仍需听过后逐项选择。

0.7.0 新增中文错字明显更少的本地模型 [SenseVoice](./docs/evaluate-asr.md#中文)，不确定的字词会加波浪线。停顿里的剪口更自然，导出可以降底噪、统一响度、裁成竖屏，工程可以连原片一起打包。中文里夹着的英文单词仍有约四分之一会认错。真实房间的录音、手机真机、Windows 和 Premiere 还需要实际使用的人来验证。

0.6.1 改进长文稿定位和本地转写缓存。中文补查仍有漏检，欢迎用虚构例句标明时间边界和应保留的那一遍。

0.6.0 加入[逐字对齐、原位改字和拖动片段](./docs/studio-preview.md#精剪一句话)，也支持补查停顿、中文改口与剪口连播。欢迎报告哪一个字在试听或导出时听起来被截短。

0.5 系列已支持开发者工具、多素材剪辑、草稿备份、中文语义保护和混排字幕换行。桌面 Safari 和 Chrome 已试剪 1、3、8 小时的音频及两台手机拍摄的变帧率竖屏素材。Final Cut Pro 已验证一条合成固定帧率时间线。仍需验证手机端编辑、更多真实对话、手机片段在桌面剪辑软件中的回链和真人盲听。[欢迎分享一次试用](https://github.com/zzgtylor/WordCut/discussions/21)。

想参与可以先做一轮[剪口盲听](https://zzgtylor.github.io/WordCut/listening.html)，或用虚构的中英文句子报告误剪。请说明版本、复现步骤、预期与实际效果。请勿公开密钥、私人录音或保留已删台词的草稿。
