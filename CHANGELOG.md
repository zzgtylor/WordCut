# Changelog · 更新记录

See [GitHub Releases](https://github.com/zzgtylor/WordCut/releases) for versioned downloads. Changes on `main` can precede a release.

## v0.9.0 · 2026-12-30

### Edit in the public workspace

- Select a sample phrase, cut the matching audio or video and listen at the join. Correcting text leaves the recording intact. The [Word review](./docs/word.md) shows when to download, import and listen.
- Jump to a time on the edited cut, search by phrase or chapter, and save up to ten named versions per device draft. You can undo a restore.
- Re-transcribing a passage keeps chapter markers at their original times or asks you to select a smaller passage. Glossary corrections stop at chapter boundaries. Corrections and retiming preserve warnings about unverified audio.
- Share the retained transcript, SRT, WebVTT and optional chapter times in one ZIP. The separate project backup can contain earlier versions and deleted words.
- Install the editor and opt into offline editing. The [full offline ZIP](./docs/hosting.md#offline) includes transcription models.
- Public builds exclude private cloud controls and clients. The [self-hosted build](./docs/cloud-workspace.md) uses separate authorization for remote processing and encrypted draft transfers.
- WordCut checks uncertain speech around edits and protects words at caption boundaries. It also checks media timing and the selected tracks during export.
- Keep each original and a copy of your project before upgrading. Existing projects open without conversion. Older tools can reject the new optional [EDL fields](./docs/developers.md). To go back, open the pre-upgrade copy in the [v0.8.1 offline editor](https://github.com/zzgtylor/WordCut/releases/tag/v0.8.1).

### 中文

- 在示例中试选一句话，删除对应音视频并复核剪口。校正文字会保留原声。[Word 剪辑](./docs/word.md#中文)按下载、导入和试听显示进度。
- 直接跳到成片时间，搜索文稿和章节。每份本机草稿可保存最多 10 个命名版本。恢复后可以撤销。
- 局部重新转写会保留章节位置，无法对齐时会提示重选。术语替换不会跨越章节，文字校正和时间微调会保留待试听提醒。
- 用一个 ZIP 分享保留的文字、SRT、WebVTT 和章节时间。单独保存的工程备份可能包含历史版本和已删文字。
- 安装工作台后可主动开启离线编辑。需要断网转写时，请下载[包含模型的完整离线包](./docs/hosting.md#中文)。
- 公开版不打包私人云端操作入口和客户端。[自托管云端版](./docs/cloud-workspace.md#中文)的远程处理和加密草稿传输单独授权。
- 复核剪口附近疑似漏转的人声，保护跨字幕边界的词。导出时检查素材时长和音视频轨道。
- 旧工程可直接打开。升级前请保留原片和工程副本。旧工具可能拒绝[新增的可选字段](./docs/developers.md#中文)。需要回退时，用 [v0.8.1 离线版](https://github.com/zzgtylor/WordCut/releases/tag/v0.8.1)打开升级前的副本。

## v0.8.1 · 2026-12-27

### Shorter pauses after a cut

- Delete a word in the transcript or import a deletion from [Word](./docs/word.md). WordCut checks the nearby pauses on this device. By default, when their combined duration exceeds 0.8 seconds, each eligible pause keeps 0.3 seconds. One undo restores the words and the pauses.
- Turn **Auto-tighten pauses** off to keep your original timing. In Word review, listen with the switch on and off before applying. Cuts across a speaker change, uncertain timing, protected media and gaps containing speech are left out of automatic tightening.
- Clip actions appear when a selection or copied clip makes them useful. Cut review and fine trim appear after a cut. Pause settings are folded into **All pauses**.
- Fixed clipped syllables leaking back into optimized joins, blank controls at narrow widths and an ambiguous repeated-character deletion in untracked Word documents. A frame centered at the start of a deletion now stays out of the MP4 and XML timelines. See the [recording checks](./docs/benchmarks.md#pause-checks).
- MP4 export now checks the timestamps of decoded frames across variable frame rates and delayed video starts. When the audio outlasts the picture, the remaining audio plays over black.
- Open existing projects with the same source media. Keep a separate project backup before upgrading. Existing projects keep their timing until you edit them. Older strict validators can reject the new optional [`noBorrow` span marker](./docs/developers.md) in v5 projects.

### 中文

- 在文稿中删除文字或导入 [Word 修改稿](./docs/word.md#中文)时，自动检查剪口旁的停顿。默认合计超过 0.8 秒时，每处符合条件的停顿保留 0.3 秒。一次撤销同时还原文字和停顿。
- 关闭「删词时优化停顿」可保留原有节奏。导入 Word 时可切换对听。遇到换人、标注存疑、受保护片段或检测到声音时，保留停顿。
- 选中文字后显示剪切和复制，有内容可粘贴时显示粘贴，产生剪口后显示复核和微调。参数集中在「全篇停顿 → 停顿设置」。
- 修复了优化剪口混回已删语音、窄屏按钮空白、未开修订时重复汉字可能剪错位置的问题。修复了删词起点恰好落在一帧中心时闪过已删画面的问题，MP4 和 XML 沿用相同时间线。附[真人录音验证](./docs/benchmarks.md#pause-checks)。
- 导出 MP4 时会核对变帧率视频和画面延迟起播的实际帧时间。画面结束后，剩余声音配黑场播放。
- 旧工程打开后保留原有节奏。旧版严格校验器可能拒绝含新增可选字段 `noBorrow` 的 v5 工程。请保留原始音视频，升级前另存一份工程备份。

## v0.8.0 · 2026-12-26

### Edit a recording in Word

- Export an [editable .docx](./docs/word.md), delete timed words, move complete paragraphs and correct captions. Review the actual words being cut, audition each join and apply the changes in one undoable step. Spelling corrections leave the sound alone.
- Export yellow highlights as clips and comments as timed notes. Keep Track Changes on for repeated takes. WordCut rejects ambiguous matches, protected cuts, missing project codes and stale documents.
- Phone exports now sample at frame centers and respect the end of the picture track. This fixes a premature black frame, a one-frame offset on variable-rate footage and a frame leaking past a very short cut.
- The optional Mandarin pass [found 169 exact suggestions](./docs/evaluate-retakes.md#public-mandarin-conversations) on the public test split, up from 165. It still misses many repeats. Every extra suggestion needs a choice.
- The [main site](https://wordcut-studio-an7.pages.dev/) can resume verified model parts. The [offline download](./docs/hosting.md) includes complete local models. You can report a result or submit a [blind listening comparison](https://wordcut-studio-an7.pages.dev/listening) without signing into GitHub.
- Opening a project ZIP checks each recording in small blocks and looks for one WordCut project, even if renamed. Notes and subtitles stay out of the edit. Cancel verification to pick another file. For JSON over 128 MiB, use the separate project and originals.
- Playback pauses at the last audible position if the audio device stops advancing or a read stalls for 30 seconds with no audio left to play. Retry or reopen the recording.
- PCM WAV imports use the original samples when the browser resampler changes the frame count. This keeps Word previews and WAV exports aligned across browsers.
- Once the project is open, you can import an edited Word document and export a WAV even if the network drops before your first export. Keep the tab open. Use the offline download to start a new session without internet.
- Fixed a WebKit storage bug that could leave the first recording unreadable after restarting the browser. If an older draft asks for the original, choose that same file. WordCut verifies its contents before restoring the cuts and undo history.
- Includes the v0.7.1 and v0.7.2 milestones below. Existing project and job formats remain supported. Keep the original media and a copy of the project before upgrading. Save separate backups for each site, since browser drafts are local to that site.

### 中文

- [直接用 Word 剪音视频](./docs/word.md#中文)。删整词剪掉原声和画面，带编号移动整段调整顺序，改字只改字幕。可以逐处对听、整次撤销、导出标黄摘录和带时间的批注。
- 新增文档版本、重复词和受保护语音检查。修正部分手机视频提前黑屏、画面差一帧和极短片段越界的问题。
- 中文额外补查在公开测试集上精确匹配 169 处，仍有 384 处未精确匹配。需要逐项试听确认。
- 打开工程包时逐块校验每份原片，识别唯一工程，避免误读随附的笔记和字幕。JSON 超过 128 MiB 时请分开选择工程和原片。
- 修复 WebKit 浏览器重启后首份草稿读不到原片的问题。旧草稿若提示重选原片，选回同一文件，WordCut 核对内容后会恢复剪口和撤销记录。
- 音频输出时钟停滞，或前台播放耗尽缓存后连续 30 秒读不到下一段时，保留播放位置并提示重试。
- 浏览器重采样改变 PCM WAV 帧数时，改用原始采样重新解码，保持 Word 预览和导出时长一致。
- 工程打开后，即使断网也能在原标签页导入 Word 修改稿并首次导出 WAV。需要在离线时重新打开编辑器，请使用离线包。
- 合并下方两个开发版本。主站支持分块续传、匿名反馈和盲听对比，备用站与离线包保留完整模型。跨站点前请先导出工程 ZIP。

## v0.7.2 · Development milestone included in v0.8.0

- The dedicated site resumes large model downloads in verified 8 MiB parts when browser storage permits. GitHub Pages and offline installations still have whole model files.
- WordCut recognizes more spoken Mandarin restart cues. When two takes have a matching opening, listen and explicitly choose whether to include the first take. Numbers, negation and protected speech limit that choice.
- A voluntary feedback counter accepts fixed choices only. It never needs a GitHub account, transcript or recording.
- 专用站点支持大模型分块校验、断点续传和自愿匿名反馈。中文重录识别新增口语提示，扩大剪辑范围需单独确认。

## v0.7.1 · Development milestone included in v0.8.0

- English corrections stop at the next clear Chinese character. A glossary entry no longer adds a second accent to a letter with a combining mark.
- The transcription evaluator rejects stray options and invalid commands. A regression test covers a late save signal with another edit queued.
- The import dialog and [tutorial](./docs/learn.md) show how to practice with the built-in recordings before downloading a model.
- 修复中英混说时英文纠错误吞中文字、词表重复添加重音符号和评测工具参数校验。补充草稿超时回归和免下载入门指引。

## v0.7.0 · 2026-12-24

### Transcription

- **SenseVoice** is a new local model for Chinese, Cantonese, Japanese, Korean and English. On public Mandarin recordings its character error rate was 3.6% for read sentences and about 10% to 12% for distant meetings, where Whisper Base had 17% and about 50%. It took less than half the time in the same browser. It is the default on computers when the interface is Chinese. The first use downloads about 261 MB. The model has [its own license](./public/licenses/FunASR-model-license.txt). [Measurements](./docs/evaluate-asr.md).
- **Better English words in Mandarin speech.** SenseVoice reads phrases that contain English a second time in English and replaces unclear English words. In joined sentences of 12 people that were not used for tuning, 24.3% of the English words were wrong instead of 29.6%, and the Chinese stayed as good. The model needs about half as much time again for such recordings. About one in four English words is still wrong. Replaced words have a wavy underline, so go through the underlined words. [Measurements](./docs/evaluate-asr.md#mandarin-mixed-with-english).
- **More exact word times.** Inside a sentence, Whisper Base placed words about 60 ms too early and Tiny about 60 ms too late. Both are corrected, and a word before a pause lasts until its sound ends. With SenseVoice the end of a long English word is less often taken for a pause. Compared with boundaries set or checked by people, in Mandarin sentences not used for tuning, Base now has 74% of the word edges within 50 ms instead of 29%. Existing transcripts keep their times. [Measurements](./docs/evaluate-asr.md#word-times).
- Local transcription no longer discards a whole recording when one passage cannot be read. The rest is kept and the gap is marked for listening, also after a resumed job or a 60-second trial. A recording with nothing usable still reports an error. Two of three public Mandarin meetings failed completely in the previous build. Its rule would also have stopped two of three others. [Measurements](./docs/evaluate-asr.md).
- Quiet speech is raised to a usable level before recognition. Steady noise is left alone. If part of it stays unreadable, the original volume is tried too. A voiced stretch without words is read once more, and words timed after the end of the audio are no longer dropped without notice. If there is no pause where voice was missed, the closest pause is marked.
- Words SenseVoice was less sure about have a wavy underline. **Check doubtful words** in quick edits goes through them one by one. Press Enter to correct a word, or twice to confirm it. In three public meetings the marks covered 9% of the words and 67% of the wrong ones. Missing words and Whisper transcripts have no marks. [Measurements](./docs/evaluate-asr.md#words-to-check).
- **Check much quieter passages** in quick edits finds words from a television or people nearby. It compares volume and voice on the device, and you choose to remove only the words or to cut the passages. In mixed test scenes it listed 78% of the background words and 0.3% of the speaker’s. It misses voices about as loud as the speaker and cannot separate voices that overlap. A distant guest can be listed too. [Measurements](./docs/evaluate-asr.md#background-voices).
- A small on-device voice detector marks speech of about a second or more that has no words, also in a noisy room. It cannot tell background voices from the speaker.
- Steady room noise no longer marks every pause as possible speech. A pause counts as noise only if every channel stays as steady as the quiet moments of this pause and its neighbors. In mixtures of read speech and white noise, all 240 pauses with a voice stayed marked, from equally loud up to 15 dB above the noise. Real rooms were not measured this way.
- **Detect speakers** compares voice prints with an on-device model and supports up to 10 people. On six public meetings the average share of single-voice time assigned to the right person rose from 70% to 86%. Speech that was never transcribed counts as wrong. If the model cannot load, WordCut uses the previous comparison and says so. The first use downloads about 28 MB, less if Whisper is already cached.
- Korean transcripts and exports keep the spaces between words.
- The speech model starts to download as soon as you choose a recording, not only when you start the transcription. This is skipped on phones and, where the browser reports it, on mobile data, 2G or with data saving. It can be stopped.
- Cancelling a cloud transcription reports when removal of the uploaded audio could not be confirmed, while the import window is open.

### Cutting and review

- **Quieter joins.** A cut in a pause now fades over up to 80 ms, so the room noise of both sides runs into each other. Moved paragraphs, joined recordings and CLI renders use the same crossfade. In a test with steady noise, CLI renders used to drop by about 16 dB for a moment at every cut.
- **Review cuts** can let SenseVoice listen to each cut and suggest clearer edges, for cuts inside a sentence. A second model found the kept words clearer in about three of four changed cuts and less clear in the others, so listen before accepting. All open suggestions can be accepted at once. [Measurements](./docs/evaluate-asr.md#cuts-inside-a-sentence).
- Optional Mandarin review finds identical repeats separated by a comma, a hesitation such as 嗯 or a short pause.
- Optional Mandarin review can suggest identical longer phrases that include a negation, such as 不知道, and words such as 一些. Every suggestion still needs individual approval. [Measured results](./docs/evaluate-retakes.md#public-mandarin-conversations).
- Scrolling with the scrollbar or the keyboard during playback pauses following, as the wheel already did.
- **Next match** continues from the last cut when cuts are hidden. Showing or hiding cuts keeps the search position, or moves to the nearest match if that one is hidden.

### Export

- **Less noise and even loudness** in WAV, MP3 and MP4 exports, on the device. Studio measures the background in the pauses of each recording and lowers it by up to 12 dB. A second option sets the loudness to −16 LUFS. Compare before and after in the export window. Fans, air conditioning and hum get quieter. Echo, typing and other voices stay. In 18 synthetic mixtures the speech stood out more in all of them, but SenseVoice did not make fewer mistakes, so transcription always uses the original sound. Real rooms have not been measured.
- **Vertical video.** MP4 exports can be cropped to 9:16, 4:5, 1:1 or 16:9 with a preview. One position applies to the whole video. It does not follow a person. Four caption templates set size, position and color together. In upright videos the captions stay clear of the buttons of short-video apps.
- An HDR recording can stay HDR in MP4, with or without burned-in captions. For a single source, **Color** offers HEVC, which plays in QuickTime and on Apple devices, and 10-bit VP9 where the browser can encode them. SDR stays the default.
- FCPXML exports an HDR timeline for HDR originals. It uses version 1.11, which needs Final Cut Pro 10.6.6 or later. [What was checked](./docs/edit-safety.md).
- HEVC recordings can be previewed and exported in browsers without an HEVC decoder. WordCut loads a slower decoder of its own when a file needs it. HDR export with captions uses it too. It then decodes all HEVC until the page is reloaded.
- SRT files keep a plain `&`, so “Q&A” no longer appears as `Q&amp;A` in players. WebVTT escaping is unchanged. Subtitle import keeps text such as “3 < 5 > 2”.

### Projects and drafts

- **Project package.** A JSON backup can include the original recordings in one `.wordcut.zip`. Choose it under **Import** on another computer to continue. Any ZIP program can take the unchanged recordings out.
- Edits are written to disk before WordCut reports them as saved. In a test, Chrome was killed four times right after a save and lost nothing.
- If the browser clears or loses a draft's cached media, WordCut asks for the original again instead of reporting damaged data. The transcript, cuts and undo history are kept. A temporary read failure never discards the cached copy. The original you choose replaces a copy that cannot be read, or is kept again if the browser reports enough room, so the next visit does not ask.
- Drafts shows an estimate of the space left and whether the browser may clear drafts by itself. After saving your own media WordCut asks the browser to keep it, at most once per visit. The browser can decline or show a prompt.

### Toolkit and hosting

- **Batch rough cut.** `wordcut batch` cuts every recording of a folder that has a transcript with the same name, and writes a Studio project next to the exports. Pauses with voices and other doubtful suggestions are left for you. `wordcut rough`, the SDK, Python and a new MCP tool cut a single job. They cannot hear the recording, so they shorten pauses only after `wordcut init --listen`. [Work with an assistant](./docs/agents.md).
- Built app pages only run their own code and can only connect to their own site and Gemini. Background tasks such as local transcription follow the same rules, also on hosts that cannot send these rules in a header, such as GitHub Pages. The Studio container stops other sites from framing the editor. Other hosts need to send the header in [nginx.conf](./docker/nginx.conf) for that.
- Self-hosted builds grow to about 400 MB because of the added models. Visitors only download the ones they use. Set `WORDCUT_MODELS=base` when building for a site of about 119 MB.
- Three known vulnerabilities in packages used by the build and tests are fixed by newer versions.
- The core editing path has automated checks for WebKit on desktop and phone screens.
- `npm run check:langsmith` checks a LangSmith key without showing or storing it.
- Optional LangSmith metrics for local development go through a loopback relay. The key stays in the server process. Production builds exclude the integration.

### Upgrade and return to v0.6.1

Projects from v0.6.1 and earlier open unchanged. There are two new optional fields: `unsure` marks words to check in projects and jobs, and `listened` in a job says that its recordings were checked for missed voices. Keep the original media and a JSON backup made before upgrading.

The v0.6.1 Studio opens JSON backups made with v0.7.0, without the marks for doubtful words. It cannot open a `.wordcut.zip`, so take the JSON and the recordings out of it first, and it refuses a 60-second trial made with SenseVoice. The v0.6.1 command line, SDK and Python package open backups with `"version": 2`, without the marks. They refuse `unsure` in jobs and in v5 projects, which Studio writes for several recordings, moved passages, corrections in the transcript, word alignment and waveform cuts. They also refuse `listened` in jobs. Use the v0.7.0 tools for those.

### 中文

剪在停顿里的剪口，淡化最长 80 毫秒，让两边的底噪自然衔接。移动段落、拼接素材和命令行渲染也用同样的交叉淡化。在带稳定底噪的测试里，旧版命令行成片每个剪口会瞬间下降约 16 dB。

导出 WAV、MP3、MP4 时可以在本机降底噪、统一响度。底噪按每个素材的停顿来测量，最多降 12 dB，响度统一到 −16 LUFS，导出窗口里可以对比试听。风扇、空调和电流声会变轻，回声、键盘声和别人说话去不掉。18 组合成混音里，人声都更突出，但 SenseVoice 的错字没有减少，所以转写始终用原声。真实房间的录音还没有测过。

MP4 可以裁成 9:16、4:5、1:1 或 16:9，带预览。整段视频用同一个位置，不会自动跟随人物。字幕有四个模板，竖屏视频的字幕会避开短视频平台的按钮。

JSON 备份可以连原片一起打包成一个 `.wordcut.zip`，换电脑后在「导入」里选它就能继续剪。原片没有压缩，任何解压软件都能取出。

命令行新增 `wordcut batch`，给一个文件夹里的录音批量粗剪，需要同名文稿，成片旁边会附上可在网页打开的工程。停顿里有人声等拿不准的建议不会自动剪。单个任务可用 `wordcut rough`、SDK、Python 或新的 MCP 工具。[配合 AI 助手使用](./docs/agents.md#中文)。

稳定的底噪不再让每个停顿都被标成「可能有人声」，只标明显比其他停顿最安静处更响的地方。剪辑写入磁盘后才显示已保存，测试中保存后立刻强制结束 Chrome 四次，没有丢失剪辑。选好录音后就开始下载识别模型，不必等到点转写。手机、慢速或计费网络不会提前下载，也可以随时停止。

本地转写遇到个别无法识别的片段时，不再让整段录音作废。其余文稿会保留，空白处标为需要试听，续转或试剪后继续转写时标记也会保留。整段都没有可用文字时仍会报错。三场公开的中文会议录音中，旧版有两场完全失败。另外三场没有用旧版实测，按旧规则对照识别记录，也有两场会中止。声音偏小的录音会先放大，仍读不全时再用原音量试一次。漏掉的人声会再识别一次，时间戳落在录音之外的文字也不再被悄悄丢弃。漏掉人声的地方若没有停顿，会标在最近的停顿上。

字词时间更准了。在句子中间，Whisper Base 的时间偏早约 60 毫秒，Tiny 偏晚约 60 毫秒，现在都已校正，停顿前的字词会延续到声音结束。用 SenseVoice 时，英文长词的后半截较少再被当成停顿。和人工标注或校对的边界相比，在没有参与调参的普通话句子里，Base 误差在 50 毫秒以内的边界从 29% 升到 74%。已有文稿的时间不会改动。

中文里夹着的英文单词认得更准了。SenseVoice 会把含有英文的短句再按英文读一遍，替换听得不确定的英文单词。用没有参与调参的 12 个人的句子接成对话来测，英文单词错误率从 29.6% 降到 24.3%，汉字一样准，这类录音的识别时间长了约一半。仍有约四分之一的英文单词出错。替换过的单词都有波浪线，请逐个核对。[测试结果](./docs/evaluate-asr.md#中文)。

本地模型新增 SenseVoice，支持中文、粤语、日语、韩语和英语。在公开普通话录音上，朗读错字率 3.6%，远距离会议约 10% 到 12%，Whisper Base 分别是 17% 和约 50%。在同一浏览器里，耗时不到 Base 的一半。中文界面在电脑上默认使用它，首次下载约 261 MB。该模型使用[单独的许可协议](./public/licenses/FunASR-model-license.txt)。韩语文稿和导出会保留词间空格。另有一个很小的本机人声检测模型，会标出约一秒以上有人声却没有文字的位置，嘈杂环境也有效，但分不清背景人声和讲话人。

快捷剪辑新增「检查明显更轻的话」，在本机比较音量和声音，找出电视声或旁人说话被写进文稿的段落，可以只去掉文字，也可以剪掉。在混合测试场景里，背景人声的词能找出 78%，主讲人的词误列 0.3%。和主讲人差不多响的旁人声会漏掉，同时响起的人声无法分开，离麦克风远的嘉宾也可能被列出。「复核剪口」可以让 SenseVoice 听每处剪口，为剪在句子中间的地方建议更清楚的分界。换另一个模型来评，改动过的剪口约四分之三更清楚，其余反而更不清楚，接受前请试听。建议也可以一次全部接受。

SenseVoice 把握不大的字词会加波浪线，点快捷剪辑里的「核对」可逐个检查，按回车改字，没听错就按两次回车。在三场公开会议录音里，标记覆盖 9% 的字词，能找到 67% 的错字，漏字和 Whisper 文稿没有标记。

只用一个 HDR 原片时，可导出 HDR 版 MP4，尺寸与原片相同，也能烧录字幕。HEVC 版可在 QuickTime 和苹果设备上播放，另有 10 位 VP9 版，可选项取决于浏览器。默认仍为 SDR。HDR 原片导出的 FCPXML 改为 1.11 版并使用 HDR 时间线，需要 Final Cut Pro 10.6.6 或更高版本。构建后的应用页面只运行自己的代码，只能连接本站和 Gemini。本机转写等后台任务也受同样限制，在 GitHub Pages 等不能自定义响应头的平台上同样有效。Studio 容器还会阻止其他网站嵌入编辑器，其他托管方式需自行发送 [nginx.conf](./docker/nginx.conf) 里的响应头。`npm run check:langsmith` 可验证 LangSmith 密钥，不显示也不保存。浏览器不能解码 HEVC 时，会改用较慢的内置解码器来预览和导出，HDR 烧录字幕也会用到它。启用后，本页的 HEVC 都由它解码，刷新页面即恢复。「自动区分」说话人改用本机声纹模型，最多 10 人，在六场公开会议上，单人发言时间归对人的比例平均从 70% 升到 86%，没转写出来的发言按错误计。模型无法加载时会改用旧方法并提示。中文补查能发现被逗号、「嗯」或短停顿隔开的相同重复。自托管构建增至约 400 MB，访客只下载用到的模型。构建时设置 `WORDCUT_MODELS=base` 可缩小到约 119 MB。[测量方法与结果](./docs/evaluate-asr.md)。

浏览器清掉草稿里的原片缓存后，会提示重新选择原片，文稿、剪辑和撤销记录都保留。选好的原片会替换读不出的缓存，空间充足时也会重新存下，下次打开不必再选。草稿箱会显示估计的剩余空间，以及浏览器是否可能自动清理。播放时拖滚动条或按键滚动会暂停跟随。隐藏已删内容时，「下一处」从刚剪的位置继续。SRT 直接写入 `&`，播放器不再显示 `&amp;`。中文补查能提示含「不」或「一」的较长重复，仍需逐条确认。取消云端转写时，若无法确认远端音频已删除，会在导入窗口提示。LangSmith 指标只经本机转发，生产构建不含此功能。

**升级与回退。** v0.6.1 及更早的工程可以直接打开。新增两个可选字段：工程和任务文件里的 `unsure` 标记待核对的字词，任务文件里的 `listened` 表示录音已检查过有没有漏掉的人声。升级前请保留原片和一份 JSON 备份。v0.6.1 的编辑器能打开 v0.7.0 的 JSON 备份，只是没有波浪线；它不能直接打开 `.wordcut.zip`，要先解压出 JSON 和原片，也打不开用 SenseVoice 试剪 60 秒的工程。v0.6.1 的命令行、SDK 和 Python 包能打开 `version` 为 2 的备份，同样没有标记。多素材、重排段落、在文稿里直接改字、逐字对齐或在波形上剪过的工程会存成第 5 版，其中若含 `unsure` 就会被拒绝，含 `unsure` 或 `listened` 的任务也一样，请改用 v0.7.0 的工具。

## v0.6.1 · 2026-12-21

- Keep the playing word visible when a long transcript reflows or whole deleted paragraphs are hidden. Search and seek now align the word after its paragraph appears. A manual scroll or a newer jump takes priority.
- Load the ONNX WebAssembly runtime and its JavaScript loader from one content-versioned directory. Self-hosters should deploy the entire `dist/` together. The first local transcription after upgrading may fetch the runtime again.
- Optional Mandarin review catches more repeated function words and interrupted openings. Each suggestion still needs individual approval. [CS2W results](./docs/evaluate-retakes.md#public-mandarin-conversations): three more exact validation matches, no change on the test split.
- Extended MCP discovery and call tests for `fps`. It remains optional and valid only for `xml` and `fcpxml`.

Job v1 and EDL v5 are unchanged. Keep the original media and a JSON backup. To roll back, use [v0.6.0](https://github.com/zzgtylor/WordCut/releases/tag/v0.6.0) with the backup made before upgrading.

Thanks for the detailed feedback in [TanStack Virtual](https://github.com/TanStack/virtual/discussions/1477), [Vite](https://github.com/vitejs/vite/discussions/24521) and [Zod](https://github.com/colinhacks/zod/discussions/6850).

### 中文

长文稿改变宽度或隐藏已删段落时，跟随播放会重新定位到当前词。搜索或跳转到未显示的段落时，先显示段落，再定位到词。手动滚动可以暂停跟随。

本地转写的 WASM 和加载器使用同一个版本目录。自托管请整体更新 `dist/`，升级后首次转写可能重新下载运行时。中文补查能提示更多重复虚词和中断开头，仍需逐条试听确认。验证集多命中 3 处，测试集仍为 145/553。MCP 帧率参数保持可选，仅适用于 XML 和 FCPXML。工程格式不变，升级前请保留原片及 JSON 备份，回退时用 v0.6.0 打开旧备份。

## v0.6.0 · 2026-12-20

- Split a subtitle into Chinese characters or words. Listen to neighboring units, move a boundary to the millisecond or estimate boundaries from quieter points. Check the result by ear, especially on translations.
- A timed word import identifies the first empty or invalid entry. A spoken word needs time inside the recording. Studio still joins separate, untimed punctuation to a preceding word.
- Search across both removed and retained speech requires selecting the intended words before cutting.
- Search shows how much media a partial match would remove. Align the phrase to select the matched units again before cutting.
- Double-click or press Enter to correct text in place. Drag selected words to move the recording. Undo restores the previous recording order, spelling and timing. A move that would change which original media is audible is blocked.
- Opening a text correction with Enter or F2 cancels a pending clip drag. Clicking the hint or padding keeps the draft open.
- Copying a listening comparison omits device details without changing the local note. When clipboard access is denied, the page selects a separate copy without those details.
- Undo and redo return to the structural edit after a draft reload. Applying unchanged speaker labels leaves redo available.
- Play through cuts in sequence. Accept quieter joins or restore original audio and video. Apply the review together and undo it in one step.
- A failed GPU alignment can no longer force its detected language on a CPU retry. Completed windows still keep their language.
- Browsers that reject media in IndexedDB can keep up to 16 MiB of draft media as bytes. For larger sources, check for **Edits saved** and keep the originals to reconnect. Always back up JSON before closing a temporary session.
- MP4 and XML share rounding at near-integer and NTSC frame rates. CLI renders drop source tags and chapters in every batch. The published schemas reject labels made entirely of whitespace.
- Preview explicit Mandarin discard cues alone or together with the previous short take. Changing the range requires fresh confirmation.
- Includes the v0.5.3 changes below and extra, opt-in checks for repeated Mandarin subjects and interrupted phrases. [See measured limits](./docs/evaluate-retakes.md#public-mandarin-conversations).

Keep original media and a JSON backup before upgrading. Current Studio reads EDL v1–v5. New edits can carry optional spacing, original spelling and retained pause positions. Use matching v0.6.0 tools for these files. To return to an older build, open the backup you made with it. See [Studio](./docs/studio-preview.md) for both workflows.

### 中文

可以把整句字幕拆成汉字或单词，逐个试听和调整时间。搜索只命中句子的一部分时，先看实际会剪掉多久。双击或按回车可原位改字，拖动选区会移动对应音视频。剪完可以连播复核，逐处接受微调或恢复原片，再统一应用和撤销。明确要求重录时，可试听并选择只剪指令或连同上一句剪掉。切换范围后需重新确认。按 F2 或回车进入校正时，未松手的拖动会取消。点击校正框内的提示文字也会保留输入。复制试听对比时会省略设备名，本地记录仍保留设备信息。此版也包括下方 v0.5.3 的三项改进。转写重试会忽略失败片段的语言判断。部分浏览器不支持保存媒体文件时，小项目可改存字节，看到「剪辑已保存」请保留原片。命令行导出会移除原片标签和章节。升级前请保留原片和旧版 JSON，返回旧版时使用旧备份。

## v0.5.3 · 2026-12-20 · Development milestone included in v0.6.0

- On-device transcription looks for sustained quiet on every channel before mixing. A retry can split at a pause instead of inside a question. Existing transcripts and drafts keep their timings.
- Explicit Mandarin retake directions and compatible amount or weekday corrections require individual review. Shared timestamps are protected from wholesale model deletion.
- Fine trim can move a cut slightly inward to a quiet region. Listen before applying. It leaves existing adjustments, speaker changes and source boundaries alone.

### 中文

此开发里程碑合入 v0.6.0，不单独发布安装包。新本地转写会按声道补查静音，必要时在停顿处分段重试。中文录制指令、金额与星期更正需逐条确认。「剪口微调」可自动寻找低音量位置，试听确认才修改工程。保留原片和 JSON 备份。

## v0.5.2 · 2026-12-20

### Transcription and editing

- Keep words with incomplete end times beside a reliable neighbor in the same recognition window. If speech cannot be timed safely, local transcription asks you to retry instead of saving the window as silence. Earlier completed windows remain available. When two windows agree on a word, a missing punctuation mark can be recovered from the overlapping observation, including after a restart.
- Review repeated starts after a pause, including split Mandarin pronouns. These suggestions require individual review.
- Import an SRT, WebVTT or timed word list without new media to start a project on the edited multi-source timeline. The project keeps the original media and clip order.
- Pressing Delete again after cutting a search result no longer restores it. Use Next match to select it again. Chapters generated with a first-time key survive closing the dialog and still expire on transcript changes.
- Speed changes, Original/Edited switching and five-second skips now use the live audio clock. They no longer replay sound from the previous screen update.
- Multi-file transcription follows the processing mode selected for this import, even if the browser cannot save preferences. If conversion to Simplified Chinese fails, importing or appending clips keeps the original text and shows one warning.
- A protected, untranscribed tail prevents paragraph reordering. The dialog now explains the restriction before you move a paragraph.
- Command-line help includes `export --format plan`. When exporting text or project data, omit `fps`. The SDK and MCP now reject frame rates outside XML/FCPXML exports just like the CLI and Python. MP4 rendering still supports frame rates.
- Command-line rendering skips empty batches and gives a clear message when the entire audio selection rounds to zero samples.

Job v1 and EDL v1–v5 are unchanged. Keep the original media and export a JSON backup before upgrading. To roll back, open the backup with [v0.5.1](https://github.com/zzgtylor/WordCut/releases/tag/v0.5.1) on a separate origin. Keep the original site's storage intact.

### 中文

- 本地转写会把缺少结束时间的文字合并到可靠的相邻词。整段语音无法定位时会提示重试，保留已完成的转写进度。相邻转写窗口识别到相同的词时，可从重叠片段补回遗漏的标点，断点恢复后仍保留。
- 停顿后重复说出的中文代词可逐条试听。多素材工程只导入字幕或逐词 JSON 时，新工程沿用剪辑后的时间轴和原片顺序。
- 搜索后连续按删除键不会意外恢复刚剪掉的内容。首次生成的播客章节在关窗重开后仍保留，文稿变化后需重新生成。
- 切换倍速、原音与剪辑版或前后跳转 5 秒时，按实际播放位置继续，避免重复播放刚听过的声音。
- 浏览器无法保存偏好时，多文件转写仍按本次选择的处理模式运行。转简体失败时，导入或追加素材会保留原文并提示一次。
- 未转写的尾段需要保护时，重排窗口会提前说明原因并锁定移动操作。
- 命令行帮助列出了导出剪辑计划的选项。SDK 和 MCP 导出文字、字幕或工程时请移除 `fps`。帧率参数只用于时间线 XML 导出或 MP4 渲染。
- 命令行导出会跳过空批次，音频短到无法生成一个采样点时会给出提示。

工程格式兼容旧版。升级前请保留原片并导出 JSON。需要回退时，请在独立站点用 v0.5.1 打开备份，保留当前站点的草稿数据。

## v0.5.1 · 2026-12-16

### Review, recover and export

- Chinese correction cues and short repeated subjects now appear under **Listen first**. Select each one to apply it. If both copies have identical text at separate timestamps, you can switch which one to cut. This clears the old selection. Additional short Mandarin pairs have a separate review list. A model suggestion cannot preselect both copies or half a take in that list. [Both labeled Chinese spans](./docs/evaluate-retakes.md) now match in the synthetic example. The earlier date and the rest of the sentence stay intact.
- Review short false starts across an untouched pause of up to 750 ms. The optional short-repeat check can now suggest “经 | 经 | 济” while preserving common expressions like “读读书”. Check each proposed cut containing a detected amount, date or identifier, including when a model suggests it. “Select all” skips these edits.
- New local Mandarin transcriptions check [the sound around a restart cue](./docs/evaluate-retakes.md#local-mandarin-audio) to help keep adjacent syllables intact. The same pause thresholds now apply hours into a recording.
- Local transcription keeps resumable windows until the editor accepts the import. If a later file fails, retry with the same originals and settings. The browser keeps up to eight jobs.
- If the original media exceeds the browser quota, WordCut tries to save the edits and undo history separately. **Edits saved** means you must keep the original media. Export JSON before ending a temporary session. The draft checks file size and SHA-256 when you reconnect it. A stalled save offers a backup and reports an unconfirmed result. Returning to an older tab now checks whether the draft changed or was removed. You can back up your edits before opening a newer version.
- Large WAV and MP3 exports can use private browser storage on Safari. For WAV, you can download smaller sections even if writing to a chosen file fails. WordCut closes readers on navigation and checks that a file was read in full before accepting its fingerprint.
- Long MP3s on WebKit decode in small windows. The reader checks the packet clock, compensates for decoder delay and rejects gaps. Waveform scans pause during export. Wait for the output to close before leaving the page.
- Phone recordings with an opening AAC gap keep their audio timing through preview and export. The Galaxy A3 test covers a quiet start and audio continuing past the last frame. Safari preserves black levels for the tested limited-range H.264 clips.
- Studio checks HEVC compatibility for each video that contributes frames to the finished edit. Browser MP4 is SDR. The CLI converts HLG and PQ video to SDR with FFmpeg and writes Rec.709 tags. See [desktop browser and phone recording checks](./docs/benchmarks.md) for device limits.
- [Feedback](https://zzgtylor.github.io/WordCut/feedback.html) builds a short, optional note from your selections. The [blind listening page](https://zzgtylor.github.io/WordCut/listening.html) can copy results without the device field. Posting to GitHub requires a separate action. Thank you to [Mradul Bansal](https://github.com/mradul-bansal) for the [transcript-only SRT to WebVTT example](https://github.com/zzgtylor/WordCut/pull/20).

Job v1 and EDL v1–v5 are unchanged. For a rollback, keep the originals and a JSON backup, then use the [previous release](https://github.com/zzgtylor/WordCut/releases/tag/v0.5.0) in a separate origin. Older versions cannot reopen a draft missing its cached media. Do not clear site data during recovery.

### 中文

中文重录提示和短口吃加入逐条试听，可跨过未剪过的短停顿检查重复开头。补查会区分“经｜经｜济”这类词首重录和“读读书”这类常见叠词。检测到金额、日期或编号时，全选会跳过这些候选，模型建议也要逐条确认。两遍文字相同且有独立时间戳时，可选择剪前一遍或后一遍。切换后需重新确认。新增独立的「补查短重复」列表，普通粗剪的预选项不会一并应用。新做的普通话本地转写会检查重录提示两侧的静音，尽量保住相邻音节。批量导入失败后可用原片和相同设置重试，最多保留 8 个任务的断点。浏览器空间不足时优先保存剪辑，重新打开后可用原片恢复。回到旧标签页时会检查草稿是否已在别处更新或删除。临时会话结束前请先备份 JSON。Safari 分段解码长 MP3，校验时间位置，并可通过浏览器临时文件导出长音频。空间不足时可分段下载 WAV。修正部分手机视频开头 AAC 时间戳有间隔时声音提前的问题，并保留画面结束后的声音。手机 HDR 素材导出 MP4 时按 SDR 处理，调色请用 XML 重连原片。[使用反馈](https://zzgtylor.github.io/WordCut/feedback.html)只在本机生成，是否公开由你决定。

## v0.5.0 · 2026-12-14

### Edit and recover

- Rearrange phrases, insert another take, refine word boundaries and preview local edits in [Studio](./docs/studio-preview.md). Overlapping voices on a shared track stay linked.
- Keep quoted speech, repeated warnings and meaningful Mandarin connectors during cleanup. Wrap mixed Chinese, Latin text and emoji without splitting a grapheme. Reload wrapped SRT or WebVTT without adding spaces inside a word.
- Show cuts under one second in milliseconds, including a 20 ms waveform edit that used to display as zero. Hover over the summary clocks for millisecond precision.
- Keep verified clip timings when relinking renamed files. Offer a JSON backup while storage is slow or full. A project backup contains the transcript, including deleted words. Keep the original media separately.
- Align FFmpeg cuts across variable frame intervals. Give Final Cut its own SDR sequence format. [The native round trip](./docs/edit-safety.md#final-cut-pro-round-trip) verified every frame of a short portrait clip. [Browser measurements](./docs/benchmarks.md) cover six disk-backed WAV and MP3 sessions. [Blind listening](https://zzgtylor.github.io/WordCut/listening.html) is open for volunteer feedback.

### Integrate

- The [developer kit](./docs/developers.md) includes the TypeScript and JavaScript package, command line editor, Python wheel, read-only MCP tools and two Docker targets. Use a [job v1](./schemas/job-v1.schema.json) for scripted edits and [EDL v5](./schemas/edl-v5.schema.json) for Studio interchange.
- The package and the Python wrapper both need Node.js 22.12 or later. Local media import and rendering also need FFmpeg and ffprobe. Start with the [three-second example](./examples/two-takes.json).
- Use the [new report forms](https://github.com/zzgtylor/WordCut/issues/new/choose), [Discussions](https://github.com/zzgtylor/WordCut/discussions) or [private channel](./SECURITY.md). The [maintenance guide](./MAINTAINERS.md) records how to reproduce, review, release and recover.

### Contributors and scope

Thank you to [Flavio Martil](https://github.com/flaviomartil) for the [word timing import walkthrough](https://github.com/zzgtylor/WordCut/pull/9) and [English and Mandarin retake fixtures](https://github.com/zzgtylor/WordCut/pull/10). See [the measured results](./docs/evaluate-retakes.md) before relying on automatic retake detection.

Native Premiere and Resolve, actual phone VFR footage and Safari long sessions still need independent checks. Keep a copy of the original project and media before editing with a newer version. Test relinking and export on a short sample first.

### 中文

0.5.0 增加多素材文稿剪辑、剪口微调、混排字幕换行、毫秒级剪辑统计、原片重连和草稿备份保护。可在浏览器里做随机盲听，也可通过 SDK、CLI、Python、MCP 和 Docker 接入同一套剪辑逻辑。下载包、依赖和用法见[开发者指南](./docs/developers.md)。感谢 Flavio Martil 提交导入教程与双语重录测试样例。

## v0.4.2 · 2026-12-13

[Release notes](./docs/v0.4.2.md) cover overlapping voices, word correction, decoder duration checks and recovery for older drafts. [Downloads](https://github.com/zzgtylor/WordCut/releases/tag/v0.4.2)

## Earlier versions

[0.4.1 recovery notes](./docs/v0.4.1.md) cover MP3 tails, long pauses, copying text and restoring edits.
