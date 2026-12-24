# Edit safety and media checks

## Language and cut decisions

WordCut edits complete timestamps. In the [Mandarin fixture](../tests/roughLocal.test.ts), timestamps are 350 ms apart. The words are 到 / 那个 / 路口， / 嗯， / 就是 / 这家店， / 然后 / 右转。. Quick edits and Rough Cut propose only 嗯， by default. Enabling just 然后 additionally selects the single timestamp 然后. It cannot match 然 / 后 or 然后右转。 inside separate or longer timestamps. Correct segmentation before editing if a recognizer supplied a single timestamp for a whole clause.

Quoted interjections, questions, speaker changes and repeated negative instructions get extra protection in the local detector. Explicit restart cues are separate. Negation detection relies on a short list of words. Other phrases, languages and model suggestions still need a listen. A shared recording cannot separate simultaneous voices. Overlapping words are locked together. Audition a join and undo if it changes the meaning.

字幕预览、烧录和 SRT / WebVTT 文件使用相同的字素边界规则。文件导出以每行约 42 个显示列为目标，计入说话人名字，优先保留完整的拉丁单词和组合表情，尽量避免标点出现在行首。播放器仍可按自己的屏幕宽度重新排版。换行不增加时间戳，真实的重叠发言可以保留同时显示的字幕。

## Timing and review

[Word timing](../src/textTiming.ts) preserves the outside of the selection and gives each Chinese character or word an estimated interval. A waveform dip is a hint. Listen before applying, especially when the text is a translation. [Search checks](../tests/matches.test.ts) cover partial and repeated matches. [Movement checks](../src/sequence.ts) compare the source intervals retained before and after a move. A move can be blocked if a neighboring trim would expose or drop media.

New on-device transcriptions use [per-channel quiet intervals](../src/speechGaps.ts) to look for missed pauses. Existing timestamps remain in place when opening an older draft. [Quieter edges](../src/acoustics.ts) can shorten a proposed removal. Existing adjustments, uncertain boundaries and short words limit this change. [Clearer edges](../src/cutListener.ts) come from SenseVoice on the device. It reads the uncut words around a cut, then the edited sound at up to 12 places within 100 ms, and suggests other edges only if the kept words become clearly easier to recognize. It leaves waveform cuts, shortened gaps, adjusted cuts and joins between recordings alone. [Review cuts](../src/cutReview.ts) groups adjoining removals. Restoring a group brings back the full interval, including shortened gaps. To keep only part of it, reapply the smaller edit after restoring.

[Joins](../src/mix.ts) use an equal-power crossfade of up to 15 ms on each side, or up to 80 ms where the cut lies in a pause and nobody speaks around it. Pauses that may contain a voice keep the short fade. The sound for the crossfade comes from the same recording beyond the cut, also between moved paragraphs. Where a recording ends, a 2 ms fade avoids a click. [Checks](../tests/joins.test.ts) compare the level of steady noise at each join with the noise around it. The CLI uses the same mixer.

## Phone recordings

See [desktop tests with real phone recordings](./benchmarks.md#phone-recordings) for the HEVC clips, exact cuts and measured offsets. Studio preflights video files that contribute frames to the edit. A later HDR clip can trigger the SDR warning. Removing every frame from an incompatible clip takes it out of this check. Retain original files if you plan to undo a cut or relink XML.

## Reproduce the picture and sound check

Use Node 24, Chrome, FFmpeg and ffprobe on PATH. Run from the repository root. No API key or personal media is required.

```sh
npm ci
npm run build
node --import tsx scripts/check-video.mjs
```

Set `WORDCUT_CHROME` to an alternate Chromium executable. To keep results, point `WORDCUT_VIDEO_RESULTS` at an existing directory. The script creates a unique subdirectory. Its XML contains the absolute test-file path, so redact it before sharing. On macOS, setting `WORDCUT_FCP_DTD` to a readable copy of Apple's FCPXML 1.10 DTD also runs `xmllint` locally.

The generated 12.012 s H.264/AAC clips have a nine-bit frame number across the top, an orientation stripe at the bottom, and five white flashes paired with 800 Hz tones. Two text deletions remove two of those pairs. The script decodes the resulting video and sound independently and checks the three remaining markers, including the first and last retained pictures and an interior sample in each clip. The intended audio runs 9.009 s. The test rejects skew over one output frame plus 1 ms for sampling and audio onset drift over 25 ms.

| Source | Export | Frames | Effective fps | Maximum A/V skew |
| --- | --- | ---: | ---: | ---: |
| 180 × 320 portrait | Studio | 270 | 29.970 | 0.09 ms |
| 180 × 320 portrait | CLI | 270 | 29.970 | 0.13 ms |
| 320 × 180 with 90° rotation | Studio | 270 | 29.970 | 0.09 ms |
| 320 × 180 with 90° rotation | CLI | 270 | 29.970 | 0.13 ms |
| Variable frame intervals | Studio | 206 | 22.834 | 31.27 ms |
| Variable frame intervals | CLI | 204 | 22.666 | 25.58 ms |

These are measurements on synthetic fixtures. The variable-rate example alternates full and half cadence, including a missing source frame at the second clip's start. It exposed a 45.29 ms early flash in the CLI. Keeping presentation timestamps after the first picture and accounting for the rounded cut position brought that marker within 1.17 ms. Studio samples the first 240 packets for its default rate. The CLI reads the container's reported average. Use a fixed-rate intermediate for frame-critical interchange.

Both constant-rate paths start at frame 0 and end at frame 359. The variable-rate input ends at source frame 358. The FCPXML and legacy FCP 7 XML checks compare three source ranges and offsets at 30000/1001 fps. Report additional native results in [#3](https://github.com/zzgtylor/WordCut/issues/3).

## Final Cut Pro round trip

On 14 December 2026, we used Final Cut Pro 12.3 on macOS 27.3. An earlier FCPXML file passed Apple's 1.10 DTD but Final Cut warned about the sequence format. The corrected project declares Rec. 709 for the SDR timeline and gives camera media its own format record. The revised import showed no warning. This check covers a constant-rate synthetic clip. Variable-rate phone recordings and native Premiere or Resolve imports still need separate checks.

On 22 December 2026 we repeated the import with an HDR iPhone recording (Dolby Vision 8.4 over HLG, 1080×1920) after moving a sentence and removing a word. WordCut's own FCPXML 1.11 file passed Apple's DTD. Final Cut Pro 12.3 opened a Rec. 2020 HLG project of 83 frames with the three clips cut at frames 31 and 58, linked and upright, and showed **Color Conform: Automatic** on them. The HEVC HDR export of that edit opened in QuickTime with its burned-in captions. A PQ project was only checked against the DTD.

1. Set `WORDCUT_VIDEO_RESULTS` to an existing directory and run the video check above. Preserve the generated directory. Import its `clock.fcpxml` into an empty test library. Use only the generated `portrait.mp4`.
2. Move a copy of that same source to a different folder. Use Relink Files → Original Media, select just the calibration clip and match it to the new copy. When Final Cut has copied the original into the library, select All in the relink sheet. Check the single match before confirming.
3. Export the project XML again and confirm that the media reference uses the new location. Compare source in, timeline offset and duration in frames. The native 1.14 XML preserved all three rows at 30000/1001 fps. An omitted start means zero here.

| Source in | Output offset | Duration | First and last retained source frames |
| ---: | ---: | ---: | --- |
| 0 | 0 | 60 | 0–59 |
| 105 | 60 | 105 | 105–209 |
| 255 | 165 | 105 | 255–359 |

4. Export a ProRes movie at 180 × 320 with 48 kHz PCM audio. Set `MOV` to the local movie path. Run this from the repository root.

```sh
node --input-type=module - "$MOV" <<'JS'
import assert from 'node:assert/strict'
import { measure, readFrames, step } from './scripts/video-clock.mjs'
const file = process.argv[2]
const clips = [[0,60,0], [105,210,60], [255,360,165]].map(([a,b,o]) =>
  ({start:a*step, end:b*step, offset:o*step}))
measure(file, {duration:9.009, clips}, 'Native render', 'portrait')
const frames = readFrames(file)
assert.equal(frames.length, 270)
frames.forEach(({source}, i) => assert.equal(source, i + (i < 60 ? 0 : i < 165 ? 45 : 90)))
console.log('All 270 source frames match.')
JS
```

The 9.009 s native export contained 270 pictures and 432,432 audio frames. Every decoded frame matched its expected source index. Flashes at 0.9009, 4.1041 and 7.8078 seconds matched the three audio onsets with a maximum measured difference of about 0.171 ms. The middle clip started at output frame 60 with zero frames of drift. These measurements concern the generated file, independent of display or Bluetooth latency.

Final Cut Pro 实测只覆盖这段 29.97 fps 的合成竖屏视频。移动并重连原片后，三段剪点与回导 XML 完全一致，重新渲染的 270 帧逐帧匹配。[实拍手机素材](./benchmarks.md#phone-recordings)已在 WordCut 网页和命令行验证。2026 年 12 月 22 日又用一段 HDR iPhone 视频（杜比视界 8.4 / HLG，1080×1920）实测：调换语句并删掉一个词后，导出的 FCPXML 1.11 通过苹果的格式校验，在 Final Cut Pro 12.3 中打开为 Rec. 2020 HLG 工程，共 83 帧，三段切点、素材链接和方向都正确，色彩匹配为自动。同一剪辑的 HEVC HDR 成片能在 QuickTime 中打开并显示字幕。PQ 工程只做了格式校验，Premiere 和 DaVinci Resolve 仍未实测。

## Other checks

- [Long browser sessions and the streaming Node benchmark](benchmarks.md)
- [Offline retake labels and scoring](evaluate-retakes.md)
- [Blind listening and splice measurements](listening.md)
- [Developer packages and exchange formats](developers.md)
