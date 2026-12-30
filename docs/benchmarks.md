# Long recordings and phone video

These are individual runs on an Apple silicon Mac with 16 GiB RAM and macOS 27.3 unless otherwise specified. The inputs were local. Timing depends on hardware, free storage and other work on the machine. Keep original media and a JSON backup, especially in a private session.

## Pause checks

In v0.8.1 we tested the pause left after deleting a spoken phrase, separately from the choice of which words to delete. Local checks ran on macOS 27.4 with Chrome 159, Firefox 162 and Playwright WebKit 27.2. WebKit here is a browser engine test. We did not use a physical phone for these checks.

### Timed speech

The test used six Mandarin recordings from the [FLEURS development split](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/cmn_hans_cn) by Google ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) and three extracts beginning at 871, 2327 and 2888 seconds in [HPR 4066](https://www.hackerpublicradio.org/eps/hpr4066/index.html) by HPR Volunteers ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)). The recordings stayed outside the release. We chose pauses by listening, marked phrase times by hand and made two more tests from the same speech.

For each of the eleven cases, each browser exported three WAVs. We deleted the same cue with tightening off, with it on, and via a programmatically tracked deletion in an exported Word copy. We tested undo and redo, and reloaded a saved draft for three cases per browser. The 99 outputs test specific cuts. They are not a measure of detection accuracy on random recordings.

| Check | Observed result |
| --- | --- |
| Eight marked cuts with clear gaps, including one between two pauses | Nine pauses shortened. The total time saved beyond the words was 7.03 s across the eight clips. |
| Speaker change, an unlabelled false start, speech added only on the right channel | No extra trimming. All three kept the same WAV bytes as deletion with tightening off. |
| Word import compared with direct deletion | Identical WAVs for all 11 pairs in each browser. |
| Kept speech on both sides | Normalized correlation at least 0.99997. Peak offset was zero samples on a 16 kHz comparison of interior speech windows. |

To reproduce a cut, use FLEURS recording `7128458104793333957.wav`. Mark “一些动物” at 1.00–1.66 s, “例如大象和长颈鹿” at 1.86–3.28 s and “往往喜欢挨近汽车” at 4.47–5.78 s, with the last sentence at 6.12–8.84 s. Delete the second phrase. The 11.28 s source becomes 9.86 s with the switch off or 8.97 s with it on. The 1.19 s gap becomes 0.30 s. Different word timings can produce a different edit.

### Video and recognition

We paired the same recording with a generated 25 fps test picture bearing frame numbers and a label on the phrase to remove. Chrome and Edge each rendered three H.264/AAC files. We decoded all 1,388 output frames. The plain cut went from source frame 45 to 82 and the tightened cuts from 45 to 104, counting from zero. None showed the deleted label. The second subtitle moved from 3.05 s to 2.16 s. Picture duration differed from sound by 20 ms with the switch off and 10 ms with it on, within one 40 ms frame. In a separate CLI check we rendered the two explicit edit plans from the same source. All 470 frames matched the same source counters. The CLI used an explicit pause edit. The switch lives in Studio, which has access to the decoded audio. These checks used controlled pictures. See [phone recordings](#phone-recordings) for camera footage.

For edited video, WordCut checks the centre of each frame against the kept time range. Where the timeline needs an extra frame for rounding, it can hold the last valid picture. The [worked example](./case-study.md) has 559 frames, including two holds. The example uses the separate whole-document pause action.

We also transcribed the eight positive examples without timing files using SenseVoice for Mandarin and Whisper Base for English. Seven had a selectable target. Three received automatic tightening, four kept the original pauses under the timing or sound checks. Whisper merged one repeated “is”, so that take could not be selected directly. These results depend on the alignment. Listen to both sides before accepting a cut. With a Microsoft Word for Mac revision saved for the English demo, the same five-word deletion produced 27.635 s by default and 28.335 s with tightening disabled.

To check recovery, we opened the 11 s recording with that Whisper transcript. We selected “that is not”, pressed Enter and restored “that is is not” from the recording. We chose **Align words**, set boundaries by ear at 5.52, 6.48 and 7.21 s, then deleted only the first “is” with part of the preceding silence. We tested undo, redo and reload. The exported WAV lasted 10.04 s. Listening confirmed one “is” remained. This required manual correction.

中文验证使用 6 段普通话真人录音和 3 段英语播客，另加漏标和第二声道有人说话的对照。三种浏览器共导出 99 份 WAV。使用人工时间标注时，8 个可缩短的剪口合计节省 7.03 秒，3 个需保留停顿的场景均未额外缩短。真人录音配合编号测试画面验证了视频和字幕同步。另做的本机自动转写测试中，有一处英语重复词被合并。试听后选中这处短句，按回车补回漏掉的词，用「逐字对齐」调整边界，再删掉第一次说的 “is”，导出的 10.04 秒音频保留了第二次。

## Word editing on real speech

For v0.8.0, in Chrome 159 on macOS we imported the MP3 and 621 subtitle cues from [HPR Community News for February 2024, episode 4066](https://www.hackerpublicradio.org/eps/hpr4066/index.html) by HPR Volunteers ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)). No episode files are distributed here. The local demo and recordings in the rest of this repository have separate licenses.

- The player reported 4,231.609 seconds. We downloaded a 360-paragraph Word copy, removed paragraph 181 programmatically, imported the result and exercised the preview controls. The cut crossed two timed cues. The new project survived undo, redo and a page reload. A second copy from the edited project matched the restored draft.
- Chrome wrote a 405,097,868-byte WAV through its streaming file writer, with the picker directed to private browser storage. The result lasted 4,219.769 seconds. Decoded one-second windows at 13, 810 and 2,072 seconds matched the same source positions. Windows at 2,074, 2,813 and 4,215 seconds matched source positions 11.84 seconds later. All six peaked at zero offset on an 8 kHz mono comparison. MP3 container and decoder padding can produce slightly different source lengths.
- In a separate test we deleted five words with Track Changes in Microsoft Word for Mac on the [English demo](./word.md), imported Word’s saved file and exported a 28.335-second WAV. Automated video tests checked both the duration and the picture order after moving a paragraph and deleting another. These checks do not establish perceived quality or cover every Office version.

## v0.8.0 video verification

Twelve new Studio and CLI outputs from the five [phone files](#phone-recordings) passed on a Mac. Maximum duration difference was 15.74 ms, maximum measured audio lag 0.063 ms, minimum picture correlation 0.955 and minimum audio correlation 0.961 (bounds rounded outward). Eight synthetic outputs covered portrait, rotated, variable-rate and delayed AAC inputs. Maximum flash-to-tone separation was 31.27 ms and audio drift was at most 0.13 ms. The XML check used the Final Cut Pro 1.10 DTD. This run exercised phone footage on a desktop. Physical phones, Premiere imports and human listening still need separate trials.

中文实测中，70 分钟公开播客导入 621 条字幕，导出文稿后按整段删除，撤销、重做、刷新恢复和整段 WAV 导出均通过。剪口前后与片尾共六处波形都与预期原声位置对齐。另用 Mac 版 Word 实际修订了英文短示例。五份手机原始录像的十二个输出通过桌面检查，尚需手机真机和实际 Premiere 工程验证。

## Chrome with a local, disk-backed profile

Run `npm ci` and `npm run build` with Node 24. The [browser benchmark](../scripts/benchmark-browser.mjs) uses Chrome or `WORDCUT_CHROME`, FFmpeg with libmp3lame, ffprobe, loopback port 4297 and at least 7 GiB of free disk for the longest test. It creates and removes its own profile and synthetic inputs. Omit the case arguments to run all six.

```sh
node scripts/benchmark-browser.mjs 1:wav 3:mp3
node scripts/benchmark-browser.mjs --dense 8:wav
node scripts/benchmark-browser.mjs --ephemeral --drafts-only 8:wav
node scripts/benchmark-browser.mjs --ephemeral --dense 8:wav
```

Each mono 24 kHz input is a 220 Hz tone followed by the last 30 seconds of the [English demo](../public/demo-en.mp3). WAV uses 16-bit PCM and MP3 uses 48 kb/s. The standard transcript has one label over the tone, followed by word timings for the demo. `--dense` adds three synthetic labels per second with alternating speakers every ten seconds. Neither mode measures transcription quality.

Chrome 159.0.8154.59 ran headless with WebGPU disabled and a fresh disk-backed profile for each row. Each started with about 29.5 GiB free on disk and a reported 10 GiB browser quota. We opened each project, waited for the first non-placeholder waveform bar, sought to 10%, 50% and 99%, played each location, removed the last “cat”, reloaded the draft and undid the cut. Cancelling the first export committed zero bytes. The retry produced one WAV file. A real browser-private file handle replaced the interactive OS chooser. The final spoken word matched the original with normalized correlation 1.000 for WAV and 0.965 for MP3, searching ±100 ms. The MP3 decoder retained 24 ms of padding in these fixtures.

| Input | Waveform (s) | Seek and play at 10 / 50 / 99% (s) | Saved (s) | Reload (s) | RSS / heap (MiB) | WAV retry (s) | Output (s) | Storage (MiB) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 h WAV | 1.43 | 1.09 / 0.51 / 0.35 | 3.55 | 0.40 | 390 / 14 | 3.41 | 3600 | 330 |
| 1 h MP3 | 0.51 | 0.94 / 0.38 / 0.38 | 2.33 | 0.40 | 523 / 41 | 9.02 | 3600.024 | 185 |
| 3 h WAV | 3.42 | 1.46 / 0.38 / 0.38 | 5.76 | 0.39 | 429 / 16 | 12.37 | 10800 | 989 |
| 3 h MP3 | 1.32 | 1.16 / 0.36 / 0.37 | 3.35 | 0.52 | 474 / 88 | 33.12 | 10800.024 | 556 |
| 8 h WAV | 9.15 | 2.28 / 0.42 / 0.39 | 12.52 | 0.57 | 366 / 16 | 38.92 | 28800 | 2637 |
| 8 h MP3 | 3.07 | 1.11 / 0.40 / 0.40 | 5.09 | 1.40 | 621 / 178 | 92.15 | 28800.024 | 1483 |

Waveform and saved times start at **Open project**. The latter includes the seeks and cut. Each seek includes at least 200 ms of playback-clock movement and a pause. Reload ends when the last deleted word is visible. Renderer RSS and main-page JS heap were sampled once a second and can miss peaks. GPU and OS caches are excluded. Storage is the browser estimate for the draft and output combined.

## When the original will not fit

An earlier temporary Chrome run stopped waiting for “Saved” after ten minutes. That trace alone did not identify the cause. In a fresh reproduction the 1,382,400,078-byte WAV request succeeded but its IndexedDB transaction aborted with `QuotaExceededError`, even with a reported quota of 10 GiB. The editor now checks the transaction result. On confirmed media quota failure it retries the edits and undo history without duplicating the source. **Edits saved** means the original must be selected again. File size and SHA-256 must match. A timeout leaves the result unconfirmed. Keep the original and download JSON before refreshing or closing the session.

In the temporary 8 h WAV run with 86,389 timed entries the editor reached **Edits saved** in 10.07 s, exported a 14,585,343-byte JSON backup containing the cut, and reopened the cut after relinking in 8.92 s. Undo restored the last word. Cancellation committed zero bytes. A full-file retry exceeded the test handle's private storage quota. Choosing **WAV → Export range** bypassed that storage. We downloaded all 16 sections separately and verified each header, sample rate and channel count. The concatenated PCM contained 691,200,000 samples. Its SHA-256 matched the single WAV saved by Safari after stripping the WAV headers. This demonstrates the recovery path. The OS picker was outside this test.

In a second temporary session with the same dense transcript, the edits were saved in 6.58 s and reloaded after relinking in 5.42 s. Again the full WAV exceeded the available storage. All 16 downloaded sections passed the same PCM check.

We also delayed two browser events in isolated Chrome sessions with a short recording. With the database open request stalled, the editor reported an unconfirmed result after 15.48 s. We downloaded the current JSON, restored access, retried and verified the saved cut after reloading. When we held the write completion callback past the 90 s deadline, the backup contained the cut both during the wait and after the timeout. The late callback did not turn the warning into a success. Reopening the committed draft and undoing the cut worked. These controlled delays test recovery from a missing signal, without establishing the cause of the earlier ten-minute wait.

### Temporary WebKit sessions

In Playwright WebKit on macOS, an isolated storage check accepted an 80,044-byte ArrayBuffer and rejected the same data as a Blob or File. A fresh disk-backed WebKit profile accepted both. A failed Blob write mixed with other requests could leave the editor waiting for a commit. WordCut now checks Blob support separately and bounds the fallback to 16 MiB per draft, with a 15-second budget for reading the original bytes. It can save edits alone if a source does not fit or cannot be read in time. The project write still needs a confirmed commit. The temporary profile passed reload and undo after a cut review on WAV and after a structural edit on MP4. This engine check is separate from the Safari application checks below.

## Safari on macOS

Safari 27.3 ran the built editor in a same-origin frame on localhost. The outer page passed files selected in Safari and timed JSON to the editor. We checked the waveform, selected and cut the last word, saved, reloaded, checked the cut, undid it and rendered WAV. The harness inspected each download's header, byte length and final second. For the 8 h WAV case we also saved the download to disk. We cancelled and retried the 3 h WAV. A separate user-initiated playback check advanced near the end of the 8 h recording.

| Input | Waveform (s) | Saved (s) | Reload and undo (s) | WAV render (s) | Output (s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 h WAV | 1.45 | 1.77 | 1.10 | 5.32 | 3600 |
| 1 h MP3 | 1.44 | 1.59 | 0.73 | 6.69 | 3600.024 |
| 3 h WAV | 4.26 | 5.53 | 0.63 | 22.90 | 10800 |
| 3 h MP3 | 2.28 | 2.42 | 1.44 | 31.79 | 10800.024 |
| 8 h WAV | 7.54 | 11.38 | 0.38 | 41.72 | 28800 |
| 8 h MP3 | 4.92 | 5.25 | 3.99 | 88.04 | 28800.024 |

Safari timers start before file import. The 3 h WAV time includes cancellation. Large audio used a temporary private file. The saved 8 h WAV was 1,382,400,044 bytes and decoded to 28,800 s at 24 kHz. Four half-second samples at 1, 14,400, 28,786 and 28,799.4 s matched the original with correlation 1.000.

Four of these six forced reloads produced a handled `NotReadableError` from background read-ahead as the old page closed. Each draft reopened and each export finished. A failed requested read still rejects. One **earlier** build reloaded mid-export under memory pressure on the fifth file, the 8 h MP3. The draft survived but the render was lost. The table above is the rerun after pausing redundant waveform work and batching WebKit MP3 decoding. We had about 33 GiB of disk available near the start. In 22 samples about ten seconds apart the largest observed physical footprint of the active WebContent process was 951 MiB. Its lifetime high-water mark rose from 1,684 to 1,787 MiB. The process had handled earlier tests and a lifetime figure cannot be attributed to one file.

In a separate run we put a timed word at 10%, 50% and 99% in each recording. With only the editor muted, we selected each marker, checked its source timestamp, played and paused. In all 18 cases the first scheduled audio block was non-silent and the playhead advanced by more than 240 ms. With 86,389 timed entries, the 8 h WAV and MP3 took 16.77 and 6.31 seconds respectively to save. Reload and undo took 0.88 and 6.01 seconds, and WAV render took 46.23 and 86.96 seconds. The 8 h WAV's 165 blocks of up to 8 MiB matched the earlier download in both transcript modes.

We repeated the dense 8 h runs with WAV and MP3 input. Both saved, reopened, restored the deleted word on undo and rendered to browser storage. The WAV output matched a separate Node render over 165 PCM blocks of up to 8 MiB. This comparison uses rendered PCM because 16-bit conversion can round individual source samples by one unit. A forced refresh still interrupted a background read in the outgoing MP3 page. The reopened draft and verified export succeeded.

### Checking the MP3 timeline

The [WebKit reader](../src/mp3Windows.ts) checks timestamps, includes decoding context on each side of a page and compensates for a measured 529-sample decoder delay. We sequentially decoded the 8 h MP3 with FFmpeg. In both transcript modes, 200 ms of Safari output centered at 6, 8, 16, 32, 3,600, 3,888, 14,392, 22,224, 28,776, 28,784, 28,792 and 28,797 seconds had normalized correlation 1.00000 (rounded) with that reference at zero shift. The peak within ±1,200 samples also occurred at zero. The final four windows contained speech. This checks the encoded timeline, including its delay relative to the original WAV.

We also exercised the reader directly in Safari with five short synthetic MP3s between 22.05 and 48 kHz. Across nine channels, we checked 4,800 samples at the start, three internal boundaries and a non-silent ending. All 45 correlations with FFmpeg exceeded 0.99998. The largest absolute sample difference was 0.013625 on a scale of −1 to 1, at the start of a stream without a Xing tag. Two additional stereo files at 24 and 44.1 kHz had a five-second pause spanning the first page boundary. We read the first eight seconds again after seeking forward, both in the same reader and a second reader for the track. All 2,179,200 channel samples matched the first read exactly. The 20 additional comparisons against FFmpeg had a maximum absolute difference of 0.000028. These spot checks cannot guarantee bit-exact output for every encoder.

For a manual check, open a long recording with a matching transcript, play the last sentence, cut its last word, wait for the save status, then refresh. Supply the original if prompted. Verify the cut, undo once, export and listen to the ending. If the browser cannot stage the file, download WAV sections in order. Leave the tab open until the download finishes. This test covers desktop file editing. It does not cover iOS background suspension, continuous microphone capture or an eight-hour natural conversation.

## Phone recordings

We opened five public camera files on a Mac, removed 1.920–3.174 s and 5.910–7.421 s, then exported each timeline in desktop Safari, Chrome and the CLI. The browsers reopened a saved draft before rendering. The iPhone and Pixel files have variable frame intervals and a −90° rotation tag.

| Recording | Source | Planned edit | Studio MP4 | CLI MP4 |
| --- | --- | ---: | --- | --- |
| iPhone 12 Pro · `train.mov` | 1920 × 1080 HEVC, 10-bit HLG, 44.1 kHz | 18.973 s | 720 × 1280 | 1080 × 1920 |
| Pixel 6 Pro · `waterfall.mp4` | 3840 × 2160 HEVC, SDR, 48 kHz | 7.594 s | 720 × 1280 | 2160 × 3840 |
| Galaxy A3 · `galaxy-a3.mp4` | 1920 × 1080 H.264, 48 kHz | 8.008 s | 1280 × 720 | 1920 × 1080 |
| Redmi S2 · `redmi-s2.mp4` | 1920 × 1080 H.264, 48 kHz | 8.197 s | 1280 × 720 | 1920 × 1080 |
| Redmi S2 · `redmi-s2-4k.mp4` | 3840 × 2160 H.264, 48 kHz | 8.145 s | 1280 × 720 | 3840 × 2160 |

We also rendered the Galaxy A3 file in Chrome with `AudioDecoder` unavailable. All 16 outputs decoded in the intended orientation as H.264 with AAC. All container and individual track durations were within 15.74 ms of the plan. No source location tag was found in the outputs.

The Galaxy A3 file has a gap in the opening AAC timestamps and audio continues after the picture ends. We checked the quiet lead-in, matched the last five moving frames in order and verified six black frames over the audio tail. A synthetic video with a gap in the opening AAC timestamps gave a maximum difference between tone and flash of 0.07 ms in Chrome and 0.11 ms in the CLI.

We matched the first and last visible frames plus two picture samples per retained clip against source timestamps. Across 128 checks the best match within about one 30 fps frame had normalized luma correlation of at least 0.956. For audio, we placed decoded samples at their presentation timestamps before comparing 200 ms windows near both ends of each retained clip. When the first window was silent we checked silence separately and moved the comparison forward. Searching ±90 ms at 16 kHz, the maximum measured offset in 96 windows was one sample (0.0625 ms) and the minimum correlation was 0.966. These short clips cannot establish lip sync, color accuracy, long-video stability or compatibility with browsers running on the phones themselves.

In a separate Chrome check we kept seconds 1–3 of the Pixel recording followed by seconds 1–3 of the iPhone recording. Four deleted timestamps survived a reload. The second source triggered an HDR warning, which disappeared when we cut its last retained portion. The mixed file was 4.000 s long. All six picture probes and four audio probes matched the intended source.

### Reproduce the phone checks

For the portrait test, save `train.mov` and `waterfall.mp4` from the pinned [Immich test assets](https://github.com/immich-app/test-assets/tree/ee92ed3e9e209a07a8a6ed5e7f78e58f73f04034/videos). For the landscape test, use the original sample videos from GSMArena's [Galaxy A3 review](https://www.gsmarena.com/samsung_galaxy_a3-review-1199p8.php) and [Redmi S2 review](https://www.gsmarena.com/xiaomi_redmi_s2_y2-review-1781p5.php). Save the 1080p and 4K clips with the names in the table. [The script](../scripts/check-phones.mjs) verifies SHA-256 before reading each recording. No recordings are bundled or uploaded.

Run after building the app, with port 4298 available, Chrome with the required decoders, ffprobe and FFmpeg with libx264, AAC, zscale and tonemap. Each command needs only the files for that orientation. Add `--cli-only` to test without Chrome. We tested Safari and the mixed timeline separately.

```sh
node --import tsx scripts/check-phones.mjs /path/to/videos
node --import tsx scripts/check-phones.mjs /path/to/videos --landscape
```

Browser MP4 is SDR unless you choose HDR for a single source in a browser that can encode it. The CLI tone maps HLG and PQ to Rec.709. The iPhone recording tested HLG. PQ was covered with synthetic video. For HDR delivery export XML, relink the original media and grade in your editor.

### 中文实测说明

桌面 Safari 和 Chrome 均完成 1、3、8 小时 WAV 与 MP3 的末尾剪辑、保存、重载、撤销和 WAV 导出。长文件是测试音，只有最后 30 秒为示例人声。另测了带 86,389 个时间标记的 8 小时长文稿。Safari 曾在旧版本导出时自动重载，新版六项连测和两项密集文稿导出都已通过。强制刷新前仍可见后台预读警告。临时 Chrome 会话无法缓存整份 8 小时原片时，剪辑和撤销记录仍可保存，重新打开需选择原片。另模拟了数据库打开卡住和写入完成通知延迟，两次均提示结果未确认，均可备份当前剪辑。若显示超时，请保留原片并先备份 JSON。临时会话关闭后，草稿可能消失。

在 Mac 上用 Safari、Chrome 和命令行测试了 iPhone 12 Pro、Pixel 6 Pro、Galaxy A3 和 Redmi S2 拍摄的 5 份横竖屏原片。另测了 Chrome 无法使用 AudioDecoder 时的兼容路径。16 份成片方向正确，容器与各轨时长和计划的差值均在 15.74 毫秒以内。按音频时间戳对齐参考信号后，96 个窗口中测得的最大偏移为一个 16 kHz 采样点。手机浏览器、更多机型、长视频和人声口型仍需验证。[分享一次试用结果](https://github.com/zzgtylor/WordCut/discussions/21)时请省略录音、文件名和私人内容。

## Node WAV checks

WordCut processed one-, three- and eight-hour PCM files on disk, from incremental hashing to a streamed WAV export. The inputs contain generated tones and scripted word timings. These checks address audio I/O, edit timing and splice math. A listening panel, a browser memory trace and a transcription accuracy test answer different questions.

### Reproduce

From the repository root with Node.js 24 and npm, run one duration at a time. The script writes temporary input and output files, checks them and removes them in a `finally` block. It exits with an error if any assertion fails. No API key, additional codec or network access is needed after installation.

```sh
npm ci
node --import tsx scripts/benchmark.mjs 1
node --import tsx scripts/benchmark.mjs 3
node --import tsx scripts/benchmark.mjs 8
```

Allow at least 1 GiB, 3 GiB or 5 GiB of free temporary disk space, respectively. On Linux or macOS, set `TMPDIR` to an existing local disk directory if the default temporary volume is small or memory-backed. On Windows, use `TEMP`. Keep large files out of your checkout.

## R6 measurements

Linux x86-64, Node.js 24.22.3, with separate checks for each join category. These are streamed 24 kHz mono WAV outputs. The original single-hour check failed at 0.22978372595948174 with the uniform reference.

| Input | Edited seconds | Output bytes | Protected joins | Soft joins | Max absolute error |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 h | 3208.8 | 154022444 | 360 | 359 | 0.00074285 |
| 3 h | 9626.4 | 462067244 | 1080 | 1079 | 0.00071234 |

## Historical measurements with the 15 ms reference

These tables record earlier runs with a uniform equal-power reference across all joins. The current benchmark uses separate references for protected word cuts and shortened pauses.

Each row is one run on Linux x86-64, Node.js 24.24.0, Intel Xeon Platinum 8573C. Jobs overlapped on shared hardware. Device performance will vary.

| Input | Input bytes | Timed words | Edited duration | Output bytes | Internal joins | Max absolute error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 h · 48 kHz stereo | 691,200,044 | 9,720 | 53:28.8 | 154,022,444 | 719 | 0.00052451 |
| 3 h · 44.1 kHz stereo | 1,905,120,044 | 29,160 | 2:40:26.4 | 462,067,244 | 2,159 | 0.00052451 |
| 8 h · 48 kHz mono | 2,764,800,044 | 77,760 | 7:07:50.4 | 1,232,179,244 | 5,759 | 0.00053235 |

| Input | Prepare | Render | Total | Peak process RSS |
| --- | ---: | ---: | ---: | ---: |
| 1 h | 5.72 s | 20.41 s | 27.59 s | 187 MiB |
| 3 h | 19.12 s | 62.65 s | 85.70 s | 233 MiB |
| 8 h | 30.72 s | 127.20 s | 164.87 s | 248 MiB |

Preparation includes opening, hashing, five seeks, project serialization, reopening the edit list against the same track and computing the plan. Render time covers the streaming WAV write. Total time includes fixture generation and output verification. RSS includes Node, the TypeScript loader, fixture generation and verification. The OS file cache is separate.

## What passes

1. [The script](../scripts/benchmark.mjs) writes every sample of a 16-bit RIFF/WAV file. A 17-second cycle of tones changes frequency each second and uses distinct channels. The eight-hour test uses mono so the source fits within the RIFF size limit.
2. [Media import](../src/media.ts) uses a disk-backed Blob, the paged PCM decoder and 24 kHz mono output. The streaming SHA-256 must match an independent hash computed while generating the input. Five out-of-order reads, including page boundaries, must agree with the source equations.
3. Each ten seconds contains 27 scripted words. The [editor](../src/edl.ts) deletes one word, leaving 30 ms of available lead-in, and shortens one pause to 300 ms. [Saving and reopening](../src/project.ts) must preserve all token fields. Each cycle must contribute exactly 213,920 output frames on average.
4. [WAV export](../src/wav.ts) must write the expected byte count and header to a file stream and return an empty Blob. The final gap ends at the recording boundary, so there is one fewer internal join than cuts.
5. At 24 kHz, each ten-second cycle has a protected word cut from source frames 96,000 to 103,280 and a pause cut beginning at 217,600. The next cycle starts with 3,600 retained pause frames from 236,400 to 240,000. The final cycle keeps both halves of its remaining pause together at the end. The script checks each planned source boundary, edited offset and fade category against this schedule.
6. For a word cut, all 720 frames within 15 ms on each side are checked. The innermost 60 frames per side follow the 2.5 ms C¹ fade. Count retained samples outward from one and set u to the count divided by 61, capped at one. The gain is 8u²/3 below ¼, (8u−1)/6 through ¾ and 1−8(1−u)²/3 above ¾. Only the retained side contributes. The generated tones keep this protection. For quiet, steady broadband room tone the mixer can instead reflect retained samples at the seam, tested separately in the CLI and mixer suites.
7. Each shortened internal pause uses 1,920 frames on either side (80 ms each). For frame k from 0 through 3,839, the known left and right tones are weighted by cosine and sine of πk/(2 × 3,839). Both checks calculate the signal directly from the fixture. The largest absolute error must stay below 0.005 of full scale, including input quantization, resampling and output quantization.

## Local rough-cut stress check

```sh
node --import tsx scripts/benchmark.rough.mjs
```

This separate [transcript-only check](../scripts/benchmark.rough.mjs) places 77,274 timed words on an eight-hour clock, leaving the last three minutes untranscribed. Each turn deliberately repeats an identical three-word phrase and includes one filler.

The local detector returned 2,862 repeats, 2,862 fillers and 2,861 gaps. The script applied all 8,585 suggestions in a single history step, verified that the protected tail remained in the plan, reran detection with zero additional matches, and checked that undo and redo restored the complete token arrays. This is a regression check on a predictable pattern. Natural conversations need independent review for false positives.

## Still to verify

- **Browser coverage.** Please repeat with a natural conversation, more devices, multiple sources and different storage limits. Include storage warnings and the exported duration.
- **Real speech.** Measure alignment and tail coverage from a live Gemini request with consented material. The scripted tokens do not measure recognition accuracy, diarization or retake detection.
- **Listening and picture sync.** Audition consonants, room tone and overlapping talkers against the original. Check the first and last cuts after relinking an actual camera source in each target editor. Tone errors alone cannot establish how natural a cut sounds.
