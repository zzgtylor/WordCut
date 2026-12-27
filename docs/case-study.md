# City Walks · Two Stops Early

[Watch the clips side by side](https://zzgtylor.github.io/WordCut/examples/) · [中文说明](#中文说明)

Sam gives the wrong date for finding a bakery, asks to start over, then tells the story again. In the [30-second source](../public/examples/before.mp4), listen from 00:04.65. In the [edited video](../public/examples/after.mp4), start at 00:03.75 to hear the same question go straight into Sam’s second answer. The edited soundtrack is **22.3717 seconds** long on the edit timeline.

This is a controlled, reproducible edit of the bundled English conversation. It uses [synthetic voices](../public/NOTICE.txt), manually supplied word timings and original illustrated animation. The editor exported the sound, captions and two XML timelines. An external FFmpeg script assembled the picture. The frame counts below describe that reconstruction. [Direct MP4 export](../README.md#export-a-finished-mp4) in WordCut uses a separate browser encoder. This example uses the prepared transcript and manual cuts, so recognition, automatic retake accuracy and desktop relinking need separate tests.

## Repeat the edit

1. Open [WordCut](https://zzgtylor.github.io/WordCut/) and choose **Import → EN demo**. To try the video workflow instead, pair [before.mp4](../public/examples/before.mp4) with [words.json](../public/examples/words.json) under **Project / JSON**.
2. Select the first “Well” through “start over.” in Sam’s answer. Press **Backspace**. This removes the first take and the restart cue together.
3. Shorten the three gaps over 0.8 seconds to 0.3 seconds each. The retake accounted for 4.9283 seconds. Shortening the gaps saved another 2.7 seconds.
4. Compare [original audio](../public/demo-en.mp3) and [edited audio](../public/examples/after.mp3). Check the first retained answer in the [SRT](../public/examples/after.srt) at 00:06.373. The two MP3s and the video use the same underlying speech. Decoding compressed audio can produce small differences between players.
5. If you imported the MP4, try **Export → MP4** in a compatible browser. Compare the source counter around each cut with the table below. Encoding differences can affect individual pixels.
6. For an independent relink test, import [FCPXML](../public/examples/after.fcpxml) or [FCP 7 XML](../public/examples/after.xml) in the target editor. Relink to `before.mp4`, a zero-start 960 × 540 source at 25 fps. The XMLs describe cuts. To reproduce the mixed soundtrack, export a WAV in WordCut, align it at zero and mute the camera audio.

## Frame check

The source frame counter is printed at the bottom of the picture as `SRC mm:ss:ff`. The script reads the exported FCPXML and checks every video and audio range against FCP 7 XML. It uses those source intervals to select video frames with FFmpeg and pairs the result with a fresh WAV from the WordCut mixer. For each decoded output frame, the script finds the closest matching counter in the source by normalized pixel correlation.

| Clip | Source frames (end excluded) | Edited frames (end excluded) |
| --- | ---: | ---: |
| 1 | 0–94 | 0–94 |
| 2 | 117–174 | 94–151 |
| Hold | 173–174 | 151–152 |
| 3 | 298–301 | 152–155 |
| Hold | 300–301 | 155–156 |
| 4 | 319–486 | 156–323 |
| 5 | 513–749 | 323–559 |

On this 25 fps timeline the second and third clips each need one more picture than the source frame centers inside the kept range. WordCut holds frames 173 and 300 for one additional frame each. The exported WAV follows the sample clock throughout.

All 559 output counters matched the expected frame from the 750-frame source. Both streams start at zero. The decoded picture lasts 22.360 seconds and the muxed AAC track reports 22.372 seconds. The 12 ms difference is below one 40 ms frame. This measurement checks the picture assembly and stream boundaries. It does not rate the sound of a splice.

## Check an exported MP4

For the manual edit in step 5, run the following from the repository root with Python 3.10+, NumPy, FFmpeg and ffprobe. Replace the path with your exported file. This read-only check compares all 559 visible frame counters to both timelines, verifies the H.264 and AAC streams start at zero and requires their durations to differ by less than one frame.

```sh
python3 docs/examples/rebuild.py --verify-export ~/Downloads/before-edited.mp4
```

The one-click rough cut keeps “Well” by default, so it produces a different edit. Use the manual selection above for this check.

## Rebuild locally

Use the project’s Node.js environment, Python 3.10+ with NumPy and Pillow, and FFmpeg 6+ with ffprobe, libx264 and AAC support. The illustration script uses `fc-match` to find DM Sans Bold and DejaVu Sans Mono Bold. Set `WC_BOLD` and `WC_MONO` to local font file paths to override them. The illustration can vary by font installation.

From the repository root, in a clean checkout, run the following to regenerate the files in `public/examples/`.

```sh
npm ci
python3 docs/examples/rebuild.py
```

Pass `--reuse-video` to keep the existing source MP4 and rerun only the WordCut export, assembly and checks. The [export script](./examples/export.mjs) uses the app’s EDL, caption, WAV, MP3 and XML modules. It checks the bundled SRT and MP3 against the README example. Differences in the local FFmpeg decoder may require inspecting the audio comparison. The [animation](./examples/illustrate.py) and [rebuild script](./examples/rebuild.py) are offline tools and do not run on the website.

## 中文说明

[打开原片与成片对比页](https://zzgtylor.github.io/WordCut/examples/)。这段英文对话使用合成语音和已有逐词时间戳。原片时长 30 秒，删除 “Well” 至 “start over.” 的第一次回答和重录提示后，将三段超过 0.8 秒的停顿分别缩到 0.3 秒。剪辑后的声音时间轴为 22.3717 秒。两边都可从相同的提问位置开始试听。

WordCut 导出音频、字幕与时间轴。脚本读取 FCPXML，用 FFmpeg 重组画面，再配上 WordCut 混音后的 WAV。两种 XML 的剪辑区间一致，为避免闪回被删画面，第 173 和 300 号源帧各多显示一帧。脚本生成的成片共 559 帧，画面计数都与原片对应帧匹配。音视频结尾相差 12 毫秒，小于一帧。要另测浏览器直接导出，在字剪中一起导入原片和逐词 JSON，复现手动剪辑后选择「导出 → MP4」，对照表格检查剪口。也可用上方的 `--verify-export` 命令逐帧核对导出文件。默认粗剪会保留 “Well”，核对前请按照第 2 步手动选中并删除该词及其后的重录。

以上测试覆盖固定帧率素材的剪点与时间映射。真人录音的听感、Gemini 实际转写、自动识别重录的准确率、长素材稳定性和桌面剪辑软件回链仍需分别验证。可下载原片与 XML，按 25 fps、零起始时码重新链接 `before.mp4` 并核对上表。
