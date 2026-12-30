# WordCut Studio · 文稿剪辑工作台

[中文](#中文) · [English](#english)

## 中文

[打开字剪](https://wordcut-studio-an7.pages.dev/)，用内置示例试剪。无需注册或下载模型。[离线使用方法](./hosting.md#中文)也适用于没有网络的设备。

### 留两个版本对比

1. 点「历史版本」，输入「原稿」，点「保存版本」。小屏幕可先打开「命令」。
2. 在示例里点「试选一处」或拖选一句话。点「删除」剪掉对应的声音和画面。只想改错字时，点「校正」。
3. 点「复核剪口」对听，再保存一个名为「短版」的版本。恢复「原稿」后可以撤销。每份草稿最多保存 10 个版本，共用原片。
4. 点击播放器的时间，输入成片时间。也可用 **⌘K** 或 **Ctrl+K** 搜索命令。输入 `@关键词` 找文稿，`#标题` 找章节。
5. 在保留的词上按 **M**，为章节命名并保存。重排段落时，章节随词移动。剪掉这个词，章节会从成片列表消失，撤销后恢复。

「导出 → 文稿与字幕 ZIP」包含保留的文字、SRT 和 WebVTT。有章节时还会包含 `chapters.txt`。与他人分享前，请核对文字和章节名。需要恢复工程时用「导出 → JSON」，同时保留原片。该文件可能包含已删文字。导出提示会说明哪些历史版本依赖未打包的原片，只能留在本机。

### 用一段视频试剪

1. 把 [before.mp4](../public/examples/before.mp4) 和 [words.json](../public/examples/words.json) 一起拖入编辑器，点「打开项目」。这条路径无需密钥和模型下载。想试字幕工作流，可以把 JSON 换成 [before.vtt](../public/examples/before.vtt)。
2. 划选从 “Well” 到 “start over.” 的口误，按退格键。点「剪口微调」，循环试听，再调整两侧。想恢复时，打开「显示已删」，选中删掉的文字再按退格键。
3. 点「重排段落」，把末段拖到开头，或聚焦拖动手柄后按 Alt + ↑ / ↓。确认后试听。选一句按 ⌘ / Ctrl + C，再点击目标词，按 ⌘ / Ctrl + V 粘到它前面，按 ⌘ / Ctrl + Shift + V 粘到后面。
4. 点「导出 → MP4」，勾选烧录字幕，预览后导出。需要观众自由开关字幕时，保留干净视频，另外导出 SRT 或 WebVTT。需要以后继续剪时，另存 JSON 和全部原片。

### 用中文字幕剪掉一次重说

把 [30 秒英文样片](../public/examples/before.mp4) 和 [中文字幕](../public/examples/before.zh.srt) 保存到本机，一起拖进字剪，点「打开项目」。字幕按句对齐，原声仍是英语。

选中 Sam 的前两句「嗯，我上周五发现一家面包店。等等，我重说。」按退格键，再听一次。现在 Sam 直接从「去年春天」开始讲。只做这一次删除，导出的 MP4 约 25 秒，SRT 从 11 条变成 9 条。

![选中 Sam 说错的第一遍和重说提示，波形同步高亮](./images/select-transcript-zh.png)

<details>
<summary>查看剪后画面和波形</summary>

![两句口误被划掉，时间线上相应片段变灰，剪辑统计显示剪去约 4.9 秒](./images/cut-transcript-zh.png)

</details>

### 精剪一句话

1. 用上面的中英字幕示例搜索「面包店」。第一次命中的字幕从 6.973 秒到 10.047 秒。按退格键会先显示整段字幕和成片时长变化。两者相差约 0.16 秒，来自字词之间的空白和保留的起音。请先试听。译文的位置只能作为参考。
2. 在确认框点「逐字对齐」。编辑器按文字估计时间，保留选区外沿。点一个字，试听它和相邻的字。可以拖动分界、输入精确到毫秒的时间或按波形重新估算。静音点也可能落在词里。「应用对齐」后，检查重新选中的几个字，再决定是否删除。
3. 想改错别字，双击或选中连续文字后按回车。回车保存，Esc 取消。文字变化只影响文稿和字幕。字数改变时可以重新对齐。左右键移动文字光标，按住 Shift 扩展选区。用鼠标拖动已选文字会同步移动声音和画面。
4. 选择「剪口微调 → 自动优化剪口」，循环试听再应用。多处剪辑可直接打开「复核剪口」，从此处连播。如果剪在一句话中间，点「让模型听剪口」：SenseVoice 在本机听每处剪口前后的字，发现旁边的字被剪伤或留下残音时，建议更清楚的分界。约四分之一的建议可能反而更差，请逐处试听。首次使用需下载模型。也可以只找更安静的分界。试听后逐个接受、全部接受或恢复。只在这次窗口中保留复核进度。点击「应用复核」一次提交所有改动，撤销一次即可恢复。

请选同一人、同一来源的连续文字。每次最多 180 秒、240 项。先恢复选区内的删减，避开锁定发言和已标出的停顿。每项至少需 20 毫秒。粗剪提示共用时间戳时，可跳到对齐窗口，离开前未应用的选择会清除。对齐后再运行粗剪。

遇到「这段剪掉重来」这类明确指令时，如果能分清同一人刚录的短句，粗剪会提供「只剪指令」和「连同上一句」。先试听，再勾选。切换范围会清除这条的确认，下一遍保留。

### 工具一览

| 入口 | 操作和边界 |
| --- | --- |
| 导入 → 本地转写 → 运行模式 | 默认使用 CPU 兼容模式。中文界面在电脑上默认用 SenseVoice，其他情况默认用 Whisper Base。开始识别后显示运行模式、当前段数和已用时间。Tiny 占用更小。Whisper 可以尝试 WebGPU，失败时回到 CPU。先试剪 60 秒适合检查识别质量。                  |
| 停顿检查 | 检测时间戳空白中的声音，跳过有风险的批量缩短。语音、音乐、噪声都可能触发提示。请试听后决定是否剪掉。它也会漏掉很轻的声音。 |
| 选中内容 → 重新转写 | 先试听，再用本地模型处理选区。确认后只替换该段文稿。先恢复段内的删除和已缩短的停顿。重叠发言保持保护。 |
| 剪口微调与波形剪辑 | 先删文字或缩短停顿，再循环试听，滑杆每步 1 毫秒，按钮每步 10 毫秒。没转成字的声音可直接点播放栏的「波形剪辑」处理。 |
| 剪切片段、复制片段、粘贴 | 声音和画面随文字一起移动。剪切用 ⌘ / Ctrl + X。媒体剪贴板只对当前打开的工程有效。系统剪贴板只复制保留文字，关闭页面前先粘贴要用的片段。 |
| 重排段落 | 支持拖动、上下按钮和键盘。拖动只改变待确认的顺序，确认后可用 ⌘ / Ctrl + Z 撤销。共享同一音轨的重叠发言不能从中间拆开。 |
| 说话人 → 自动区分 | 用本机声纹模型分组，人数可自动判断或指定 1–10 人。模型无法加载时改按音高与音色分组，并会提示。试听并改正分组，再应用标签。短句、相似声线和背景噪声会降低准确性。 |
| 快捷剪辑 → 检查明显更轻的话 | 只在有明显更轻的段落时出现，长录音要等音量读完。在本机比较声音，列出音量更轻、声音又和主讲人不同的段落，例如电视声或旁人说话。先试听，再选「只去掉文字」（声音和时长不变）或「剪掉这些段落」。和主讲人同时响起的背景声无法分开。离麦克风远的嘉宾也可能被列出。 |
| 导入 → 选择 SRT / VTT | 用 UTF-8 字幕配对原片。默认以整句的起止时间剪辑，导入不会猜每个词的时间。需要细剪时重新转写该句，或直接导入逐词 JSON。 |
| 自定义词库 | 每行一条规则，如 `Word Cat => WordCut`。先看匹配，取消误中的条目，再应用。修改影响文稿和字幕，原声保持不变。点「保存词库」后可在同一浏览器、同一站点复用。 |
| 导出 → MP4 → 烧录字幕 | 选择半透明底、白字描边或金色描边，可调字号、位置和说话人姓名。字幕按剪后时间绘制，烧录后无法在播放器中单独关闭。需浏览器支持视频解码和 H.264 编码。 |
| 精彩片段 | 本地根据剪后文字、句子关联度和提示词推荐，目标约 10、15、30 或 60 秒。试听后可多选「单独导出」，原工程保持不变。「仅保留所选」会改动当前工程，可撤销。 |
| 添加素材 | 可一次选择多份录音和视频。每份素材可配同名 SRT、VTT 或逐词 JSON，也可整段添加或本地转写。拼接在同一条时间线上，不能同时叠放多个轨道。 |

### 处理没转成字的声音

点时间轴靠近咳嗽或背景音的位置，选择「波形剪辑」。窗口会定位到就近的无字区间。也可以选另一段，在波形上拖选红色部分，或直接输入起止秒数，最短 20 毫秒。点「试听选区原音」确认没有需要的发言，再点「循环听剪后效果」。确认剪掉后可撤销或在文稿中恢复。带时间戳的词和锁定发言需要在文稿中处理。整段导入的无文稿素材也能在这里拆分。

### 保存和交付

- 导出 WAV、MP3 或 MP4 时，可以勾选「降低持续的底噪」和「把响度统一到 −16 LUFS」，用「试听处理前」「试听处理后」对比几秒。底噪从每个素材的停顿里测量，停顿太少的素材保持原样，并会提示。原片和剪辑都不会改动。
- 导出 MP4 时可在「画面比例」选 9:16、4:5、1:1 或 16:9，拖「保留的部分」决定留哪一边。整段视频用同一个位置。裁切会放大画面，1080p 横屏裁成竖屏约放大 1.8 倍。HDR 导出不能裁切。勾选烧录字幕后，可以先选一个模板，再单独调整字号、位置和颜色。
- 在「导出 → JSON」勾选「把原片一起打包」，会得到一个 `.wordcut.zip`。在另一台电脑点「导入」选它，再点「打开项目」。如果它被其他软件重新压缩过，请先解压，再同时选择里面的 JSON 和原片。
- 一小时以上的单个素材使用 24 kHz 单声道试听。导出窗口列出最终音频采样率和声道数。适用的单声道或双声道长素材会默认勾选「从原片重新读取音频」，可取消勾选以使用试听混音。原片重读保留立体声，按当前工程支持的采样率输出，最高 48 kHz。多声道原始分轨可通过 XML 回链。
- 新密钥默认只在当前标签页使用。在「API 密钥」中勾选「在这台设备上记住密钥」后才会跨会话保留。旧版的已保存设置继续生效，可用「清除密钥」删除。
- 点顶部「导入」左侧的 GitHub 图标，可在新标签页打开[项目仓库](https://github.com/zzgtylor/WordCut)。快捷键帮助中也保留了这个入口。

- 试剪模式的尾段会保留在导出媒体中。请先完成续转和原片校验，再使用需要改变段落顺序的工具。校正文字不会生成新的声音。
- 多素材项目的示例配对为 `A.mp4`、`A.srt`、`B.wav`、`B.vtt`。编辑器按文件名配对。打开 v5 备份时使用内容哈希匹配，可以重新选择改名后的原片。JSON 包含已删文字和剪辑决定，不包含媒体或 API 密钥。请将备份视为私人文件。
- 视频按时间线中首个视频的画幅与帧率设置导出，其他画面等比适配，纯音频段使用黑底。精剪到毫秒的声音会保留，画面剪点按帧对齐。混合帧率、手机变帧率和有独立时码的素材，建议先导出短片核对首尾。
- FCPXML 和 FCP 7 XML 可逐份指定原片路径。留空时在剪辑软件里回链。时间线交换保留剪点，音频淡化和烧录字幕请使用直接导出的成片。把 WAV 从零点对齐并静音原轨，可以复用混音。
- 本地推荐使用 TextRank 和规则。只有主动点击「发送候选文稿并复选」才会将候选文稿及编号发给 Google，可能产生费用。Gemini 转写会单独请求确认上传音轨。默认本地流程不需要这些权限。
- 某些浏览器允许存文字，却无法直接缓存音视频文件。这时 WordCut 最多为每个草稿缓存 16 MiB 的原片字节，超出范围或读取超时的素材需要重连。普通媒体缓存不受这个上限影响。
- 如果状态为「剪辑已保存」，请保留全部原片，刷新后根据提示在草稿箱中重新选择。文件大小和内容必须匹配。超时或即将关闭临时会话时，先下载 JSON 备份。
- 大音频导出遇到空间限制时，选择「WAV → 导出范围」逐段下载。手机上从文稿右上方打开快捷剪辑。浏览器不能解码 HEVC 时会改用较慢的内置解码器。若要保留 HDR，可在「色彩」中选择浏览器支持的 HDR 格式，发到苹果设备请选 HEVC，或导出 XML 并重连原片。带波浪线的字词是 SenseVoice 把握不大的地方，点快捷剪辑里的「核对」逐个试听，按回车改字，没听错就按两次回车去掉标记。

## English

[Open WordCut](https://wordcut-studio-an7.pages.dev/) and try the built-in sample without signing in or downloading a model. You can also [work offline](./hosting.md#offline).

### Compare two versions

1. Open **Saved versions**, enter “Original” and choose **Save version**. On a narrow screen, open **Commands** first.
2. Choose **Select a sample** in the demo or drag across a sentence. **Cut** removes the matching audio and video. **Correct** changes text only.
3. Listen with **Review cuts**. Save a second version called “Short”. Restore “Original” and undo the restore. Each device draft can hold ten versions that share the recordings.
4. Click the playback time and enter a time on the edited cut. You can also press **⌘K** or **Ctrl+K** to find a command. Type `@word` to find a phrase or `#title` for a chapter.
5. Press **M** on a retained word and save a chapter name. The chapter follows its word when you move a paragraph. Cutting that word hides the chapter until you restore the word.

Choose **Export → Transcript & captions ZIP** to download retained text, SRT and WebVTT. Chapters add a `chapters.txt` file. Check the text and chapter titles before sharing. To resume editing, use **Export → JSON** and keep your originals. A backup can include deleted words. Check the export notice for saved versions that need other recordings and will stay on this device.

### Try a real edit

1. Drop [before.mp4](../public/examples/before.mp4) and [words.json](../public/examples/words.json) together and click **Open project**. This path needs no key or model download. For cue editing, use [before.vtt](../public/examples/before.vtt) in place of the JSON.
2. Select the false start from “Well” through “start over.” Press Backspace. Choose **Fine trim** to loop the join and adjust either side. To restore a deletion, turn on **Show cuts**, select it and press Backspace again.
3. Open **Arrange** and drag the last paragraph to the top. You can also focus the handle and press Alt + ↑ / ↓. Confirm the order and listen. Select a sentence and press ⌘ / Ctrl + C. Click a destination and press ⌘ / Ctrl + V to paste before it, or ⌘ / Ctrl + Shift + V to paste after it.
4. Choose **Export → MP4**, turn on **Burn captions into MP4**, preview the style and export. For toggleable subtitles, export a clean MP4 and a separate SRT or VTT. Keep a JSON backup and all originals for further editing.

To try the same edit using translated captions, import [before.mp4](../public/examples/before.mp4) with [before.zh.srt](../public/examples/before.zh.srt). The audio stays in English. Select [Sam’s first two cues](./images/select-transcript-zh.png) and press Backspace. With only [this cut](./images/cut-transcript-zh.png), the exported video runs about 25 seconds and the SRT contains 9 cues instead of 11.

### Cut part of a sentence

1. Import [before.mp4](../public/examples/before.mp4) with [before.zh.srt](../public/examples/before.zh.srt). Search for **面包店** (bakery) and press Backspace. The first hit shares a 3.074-second cue. Check the preview before cutting. The output can shrink more because gaps between words also affect the join. This translation follows English audio.
2. Choose **Align words**. Listen to a unit or a pair. Drag a boundary or type seconds to three decimal places. **Snap all to dips** looks for nearby quiet points. A quiet point can fall inside speech. Apply timing, check the reselected words and listen before deleting them. The outer edges stay fixed.
3. Double-click or select a phrase and press Enter to correct it. Enter saves and Escape cancels. The recording stays intact. If the number of units changes, align again. With text selected, arrows move by word and Shift extends the selection. Drag an existing selection to move its sound and picture.
4. Try **Fine trim → Optimize cut** and loop the preview. For several cuts, choose **Review cuts → Play through**. For cuts inside a sentence, choose **Let the speech model find clearer edges**. SenseVoice hears the words around each cut on your device and suggests other edges where a neighboring word is damaged or a removed one can still be heard. About one suggestion in four can make it worse, so listen to each. The first use downloads the model. You can also ask for quieter edges only. Listen, then accept suggestions one by one or all at once, discard them, or restore the original media. Decisions last for this dialog. **Apply review** commits changes together. Undo once to reverse them.

For explicit Mandarin discard cues such as “这段剪掉重来”, Rough Cut offers **Cue only** or **Include take** when it can isolate the same speaker’s previous short phrase. Preview before selecting the cut. Changing its scope clears your selection and keeps the replacement take.

Choose a continuous passage within one speaker and source, up to 180 seconds and 240 units, each at least 20 ms. Avoid locked speech and pause markers. Restore prior deletions first. If Rough Cut flags shared timing, aligning leaves its preview and clears uncommitted choices. Run it again after alignment.

### Tools at a glance

| Where | What to expect |
| --- | --- |
| Import → On device → Processing mode | CPU compatibility is the default. The default model is Whisper Base, or SenseVoice on computers when the interface is Chinese. Follow the active engine, segment number and elapsed time as transcription runs. Tiny uses less memory. Whisper can try WebGPU for acceleration with CPU fallback. Preview the first minute to check quality.                                                                                    |
| Gap review | Activity in an untimed stretch can protect it from batch shortening. Listen before opting in. Music and noise can trigger flags and quiet speech can be missed. |
| Select → Retranscribe | Listen, transcribe locally and apply the reviewed passage. Restore deletions and shortened gaps inside the selection first. Shared speech stays protected. |
| Fine trim and waveform cut | Loop a splice after removing words or shortening a pause. Sliders move in 1 ms steps and buttons move 10 ms. Choose **Waveform cut** to remove unlabelled sounds. |
| Cut, copy and paste | Use ⌘ / Ctrl + X to cut. Media travels with the words inside the open project. The system clipboard receives only retained text. Paste media before closing the project. |
| Arrange paragraphs | Use drag handles, arrow buttons or the keyboard. Confirm and use ⌘ / Ctrl + Z to undo. Avoid splitting overlapping voices that share a single track. |
| Speakers → Detect speakers | Groups passages with an on-device voice model. Choose Auto or 1–10 speakers. If the model cannot load, pitch and timbre are compared instead and the dialog says so. Listen, relabel and apply. Short turns, noisy speech and similar voices need review. |
| Quick edits → Check much quieter passages | Shown only when some passages are much quieter, for a long recording once its volume has been read. Compares voices on your device and lists passages that are quieter and in another voice than the main speakers, such as a television or people nearby. Listen, then choose **Remove words only**, which keeps the sound and the timing, or **Cut passages**. A background voice under the speaker’s own cannot be separated. A guest far from the microphone can be listed too. |
| Import → Choose SRT / VTT | Pair UTF-8 captions with the original. Each cue is a single editable unit. Retranscribe it or import word JSON for finer timing. |
| Glossary | Enter one rule per line, such as `Word Cat => WordCut`. Review exceptions before applying. Only the text and captions change. Save explicitly to reuse on this browser and origin. |
| Export → MP4 → Burn captions | Choose soft box, outline or gold, adjust size, position and speaker labels. Burned captions are permanent. The browser needs video decoding and H.264 encoding support. |
| Highlights | Local recommendations target 10, 15, 30 or 60 seconds. Listen and **Export selection** for a separate reel. **Keep selection** changes the project and supports Undo. |
| Add media | Choose multiple audio and video files. Add matching SRT, VTT or word JSON, transcribe locally or keep whole clips. Files play in sequence on one timeline. |

### Cut a sound with no text

Seek near an unwanted sound and choose **Waveform cut** in the player. Select the nearest unlabelled interval or pick another one. Drag over the waveform or enter start and end times in seconds, allowing at least 20 ms. Listen to the selected audio and loop the edited join before applying. Undo or restore the removed section from the transcript. Aligned words, locked dialogue and unprocessed tails stay protected. Whole media clips with no text can also be split this way.

### Keep the project editable

- WAV, MP3 and MP4 exports offer **Reduce steady background noise** and **Even out the loudness at −16 LUFS**. Compare a few seconds with **Hear before** and **Hear after**. The noise is measured in the pauses of each recording. A recording with too few pauses stays as it is, and WordCut says so. The original and the edit never change.
- For MP4, **Picture shape** crops to 9:16, 4:5, 1:1 or 16:9. Drag **Visible part** to choose the side to keep. The whole video uses one position. Cropping enlarges the picture, by about 1.8 times from 1080p landscape to vertical. HDR exports cannot be cropped. With burned-in captions, start from a template and adjust size, position and color if you like.
- **Export → JSON → Include the original recordings** creates one `.wordcut.zip`. On another computer choose it under **Import**, then **Open project**. If another program has compressed the package again, unpack it and choose the JSON file together with the recordings.
- Individual recordings of an hour or more use a 24 kHz mono preview. Export shows the output rate and channel count. Where available, **Render from original audio** is enabled for mono and stereo sources. It restores stereo and uses a supported output rate up to 48 kHz. Uncheck it to keep the preview mix. Use XML for multichannel originals.
- New keys use the current tab by default. In **API key**, opt into **Remember on this device** if you want the key to persist. Older remembered keys remain available until removed.
- The GitHub icon next to **Import** opens the [repository](https://github.com/zzgtylor/WordCut) in a new tab. The same link is available in keyboard help.

- Finish a first-minute preview and source verification before rearranging clips. The untranscribed tail remains in media exports. Correcting a word leaves the sound unchanged.
- Pair files by stem, such as `A.mp4`, `A.srt`, `B.wav` and `B.vtt`. When reopening v5 JSON, WordCut matches originals by hash even if their names changed. A backup includes deletions, timing and edits. Media and keys stay separate. Treat the backup as private.
- The first video sets the output frame shape and rate, subject to resolution and frame-rate limits. Other pictures fit without stretching. Audio-only spans have a black picture. Video cuts snap to frames. Check both ends of a short export when using mixed frame rates or phone footage.
- FCPXML and FCP 7 XML accept optional paths for each original. Blank paths require relinking. XML carries cut points. Use the rendered movie for burned captions, or line the WAV up at zero and mute the linked audio to keep the mix.
- Local highlights use TextRank and phrase cues. Only **Send quotes for review** sends candidate text and IDs to Google for reranking. Charges may apply. Gemini transcription separately asks for permission to upload audio.
- If the browser rejects media files in local storage, WordCut tries a byte copy up to 16 MiB per draft. Larger files or stalled reads need relinking. This limit applies only to the fallback.
- **Edits saved** means you need the originals again. Keep all source files and reconnect them in Drafts after reload. Size and content must match. If a save times out or you plan to close a temporary session, download a JSON backup first.
- When large audio exports run out of space, select one section at a time under **WAV → Export range**. On mobile use the sliders icon in the transcript header to reach quick edits. If the browser cannot decode HEVC, WordCut uses its own slower decoder. To keep HDR, choose an HDR format under **Color** where offered, HEVC for Apple devices, or use XML and relink the originals for grading. A wavy underline marks words SenseVoice was less sure about. **Check doubtful words** in quick edits goes through them. Press Space to listen and Enter to correct, or Enter twice if a word is right.
