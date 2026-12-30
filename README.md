# <img src="./public/brand.svg" width="32" alt=""> WordCut · 字剪

**Edit audio and video like a document.** Delete a sentence, move the punchline to the top or paste a second take. Listen to the edit and export an MP4, audio or captions. The local workflow needs no account, API key or media upload.

> **[First cut, rough cut & MCP walkthroughs](./docs/learn.md#english)** · [Studio guide](./docs/studio-preview.md#english) · Try the sample in your browser. Select a sentence and press **Backspace** to cut it, or drag selected words to move the recording. Use **Review cuts** to listen through every join. Undo restores the original sequence.

**[Open WordCut ↗](https://wordcut-studio-an7.pages.dev/)** · [Backup site](https://zzgtylor.github.io/WordCut/) · [Offline](./docs/hosting.md) · [Listen to a real voice](https://zzgtylor.github.io/WordCut/voice/) · [Watch before & after](https://zzgtylor.github.io/WordCut/examples/) · [Give feedback](https://wordcut-studio-an7.pages.dev/feedback) · [中文说明](#中文说明)

[Developer toolkit](./docs/developers.md) · [v0.9.0 changes](./CHANGELOG.md) · [Downloads](https://github.com/zzgtylor/WordCut/releases/latest) · [MP3 recovery](./docs/v0.4.1.md) · [Run locally](#run-locally) · [Compare editors](./docs/comparison.md) · [Test results](./docs/benchmarks.md) · [Roadmap](./ROADMAP.md) · [Contribute](./CONTRIBUTING.md)

[![In 15 seconds, watch a false start disappear, three pauses shrink and the edited captions export to SRT.](./docs/wordcut-15s.gif)](https://zzgtylor.github.io/WordCut/)

> **Sam**　~~Well, um, I found a bakery last Friday. Wait, let me start over.~~ I found a bakery last spring, and there's a cat who waits in line.

[Original MP3 · 30.0 s](./public/demo-en.mp3) → [Edited MP3 · 22.4 s](./docs/after.mp3) · [Read the matching subtitles](./docs/after.srt)

## Installable workspace

Try **Select a sample** on the demo. **Cut** removes the selected words and the matching media. **Correct** changes the text only. Listen with **Review cuts** and undo with **⌘Z** or **Ctrl+Z**.

- Press **⌘K** or **Ctrl+K** to find a command. Enter `01:20` to jump to the edited time, `@word` to search the transcript or `#title` to find a chapter.
- Press **M** to mark a chapter. Use **Saved versions** to keep up to ten cuts in a device draft. You can undo a restore.
- Choose **Export → Transcript & captions ZIP** for the retained text, SRT, WebVTT and any chapters. Use **Export → JSON** for a private project backup that can include deleted words and earlier versions.

Choose **Install** to open WordCut in its own window. [Enable offline editing or download the full editor with models](./docs/hosting.md#offline). The public editor processes media on your device by default. Optional Gemini features require your own key and confirmation. [Self-hosted cloud processing and temporary encrypted drafts](./docs/cloud-workspace.md#english) require a separate deployment and access code.

## Edit in Microsoft Word

1. Open the English demo. Choose **Edit in Word → Download .docx**.
2. In Microsoft Word, leave Track Changes on and delete **Wait, let me start over.** Save the document.
3. Back in the same project, choose **Edit in Word → Import edits**. Listen to the join, then choose **Apply edits**. The 30-second recording now lasts 27.6 seconds. Turn off **Auto-tighten pauses** to hear the 28.3-second version. Undo restores the words and the pause.

[See the Word walkthrough](./docs/word.md) for moving video clips by paragraph, exporting highlighted passages and saving comments with timestamps. WordCut keeps the source files on your computer.

## Try your own file

1. Drop a recording or video with sound into [WordCut](https://wordcut-studio-an7.pages.dev/). Keep **On device** selected. Whisper Base is the default in English. For Chinese, Cantonese, Japanese or Korean choose SenseVoice, which is the default on computers when the interface is Chinese. Tiny is the smallest. The first local run needs about 65 MB for Tiny, 101 MB for Base or 261 MB for SenseVoice, including shared runtime files.
2. Choose **Transcribe locally** for the whole recording or **Try 60 s** for the first minute. Leave **Preview rough cut after transcription** checked to review suggestions automatically. Listen to each suggestion and uncheck anything you want to keep.
3. Apply the cuts and choose **Export**. Use **MP4** for a video, or **MP3** for a podcast. You can undo the entire rough cut in one step.

[How local transcription works](#your-own-recording) · [Video export requirements](#export-and-relink) · [Try the samples without downloading the model](#make-your-first-cut)

## Try AI Rough Cut

Open the English sample and click **AI Rough Cut** at the top of Quick edits. WordCut finds **one discarded take, one filler and three long pauses**. The proposed edit takes the 30-second recording down to **22.7 seconds**. It keeps “Well,” at the beginning of Sam’s answer. The manual edit above removes it too.

- **Preview cut** plays the proposed timeline. Switch between **Before** and **After** at the same source position.
- **Review edits** lets you audition a join and deselect individual suggestions or a whole category. The estimate follows your selection.
- **Apply all** commits the selected changes. One undo restores the previous edit. Closing the dialog leaves the project untouched.

The first pass runs locally. It looks for consecutive repeats and restart cues like “let me start over,” then checks your selected fillers and pause settings. Both Quick edits and Rough Cut leave gaps over five seconds, gaps with conflicting transcription times and gaps flagged for audible activity unchecked because they might contain music or missed speech. Choose **Review** to listen and opt in to each one. Even Select all leaves these gaps alone. Short Mandarin restarts require a separate check. When both takes use exactly the same words at independent timestamps, you can choose **Cut first** or **Cut second**. Changing the take clears the checkbox. When a key is configured, **Check with Gemini** optionally sends the retained words and indices to Google for a second pass. It can incur charges. Review the results, especially deliberate repetition.

## Check the results

| Example | What to check |
| --- | --- |
| [Human speech · 9.90 → 9.07 s](https://zzgtylor.github.io/WordCut/voice/) | Hear how deleting “after all” affects the next breath. [WAVs, word timings and project](./docs/listening.md) |
| [Illustrated interview · 30.00 → 22.37 s](https://zzgtylor.github.io/WordCut/examples/) | Compare two MP4s with synthetic dialogue. FFmpeg rebuilt the picture from the manual WordCut timeline. [559 frames checked](./docs/case-study.md) |
| [Long audio and phone footage](./docs/benchmarks.md) | Desktop Safari and Chrome at 1, 3 and 8 hours. Five phone recordings in portrait and landscape, including 4K, HLG and an AAC timing gap. Includes the Node memory measurements. |

Run the [bilingual retake evaluation](./docs/evaluate-retakes.md) with `npm run eval:rough` to see exact matches, false positives, misses and suggestions that require review. The [roadmap](./ROADMAP.md) tracks independent checks for transcription, storage, desktop relinking and listening quality. Share a [two-minute test result](https://github.com/zzgtylor/WordCut/discussions/21) without uploading a recording.

## Make your first cut

Open the [demo](https://zzgtylor.github.io/WordCut/) on desktop and choose **Import → EN demo**. The sample works without a sign-up, an API key or your own recording.

1. Drag from **Well** through **start over.** Press **Backspace** to remove Sam’s first take. The recording stays intact.
2. Click **Shorten 3 gaps** to keep 0.3 seconds of room tone in each pause longer than 0.8 seconds.
3. Press **Space** and switch between **Original** and **Edited** to hear the difference. Choose **Export → SRT** to see the captions follow the cut.

Want to preview the AI tools? Undo the cuts or reopen the demo. **Find retakes** underlines “Wait, let me start over.” for review. **Generate show notes** gives you three chapters timed to your edit. With no key, these demo results come from local presets. To test recognition on the same audio, download the [original MP3](./public/demo-en.mp3) and import it as a new local recording. The generated words and cut points can differ from the sample’s prepared transcript.

## Your own recording

Use a recent desktop browser over HTTPS or localhost. Choose one or more recordings. Use **Add media** to append to an open edit. [Learn how to pair subtitles, move clips and join sources](./docs/studio-preview.md). On a supported video, the picture follows playback, word clicks and the proposed cuts in Rough Cut. Collapse the picture to give the transcript more space. If the browser cannot display the picture, you can still edit a decodable audio track. Keep each original for reopening the project and relinking XML timelines.

### Local transcription

The default **On device** mode offers multilingual Whisper Base and Tiny, and SenseVoice for Chinese, Cantonese, Japanese, Korean and English. On public Mandarin recordings SenseVoice made far fewer mistakes than Base and was faster. [See the measurements](./docs/evaluate-asr.md). No model is free of errors, so check names and numbers. A small voice detector marks speech that has no words, so you can listen before you cut there. If part of a recording cannot be read, the rest is kept and the gap is marked for listening. Select **Chinese · Simplified** to convert the local transcript to simplified Chinese. Auto-detect preserves the model’s spelling. Download progress includes an estimate once the browser has measured its speed. Longer transcriptions estimate the remaining time from completed windows. A failed local run never switches to Gemini automatically. CPU compatibility mode uses WebAssembly by default. Choose **Try WebGPU** to attempt acceleration with CPU fallback. The browser caches model files when storage is available. A slow device or a noisy recording is a good reason to try **the first 60 seconds** before committing to a long job.

- With **Try 60 s**, WordCut verifies the file in the background after reading the timeline. Start editing the first minute while it finishes. Wait for verification before continuing transcription or saving a draft or JSON backup. Shorter recordings are transcribed in full. **The rest of a longer recording stays in audio and video exports.** WordCut locks that section against cuts until you continue transcription. Captions and text only cover recognized speech.
- Choose **Continue transcription** to process the rest with your edits and undo history intact. Check the words around the one-minute boundary. A phrase that crosses it may be split.
- If a long local transcription stops, reopen the same file in the same browser and site with the same language and model, then restart the same operation. For an interrupted continuation, use **Continue transcription** in the saved preview. WordCut can resume at the last saved window. If a later file fails in a batch, try the completed files again with the same settings. Unverified previews do not use checkpoints.
- Select a phrase and press Enter to correct it in place. When several words share a timestamp, choose **Align words** to separate them, listen and adjust the boundary. New boundaries are estimates. A partial search match shows the affected duration before cutting. [Walk through a precise edit](./docs/studio-preview.md#cut-part-of-a-sentence).
- Click a word and choose **Correct word** to fix the transcript and captions while keeping the original sound and timestamps. You can undo a correction. A lock on a word marks overlapping speech on one track. Both speakers stay in the transcript.
- Whisper starts with a single speaker label. Choose **Speakers → Detect speakers** to group up to 10 voices on this device or import labeled timings. The voice model is about 7 MB, or 28 MB with the shared runtime. [How it was tested](./docs/evaluate-asr.md#speakers). Review short turns, names and word boundaries by ear. Select a phrase and choose **Retranscribe** to replace only that passage.

### Other ways to import

- **Gemini** uses a [Google AI Studio key](https://aistudio.google.com/apikey) and [Gemini Transcribe 1](https://aistudio.google.com/docs/transcribe). Confirm the upload to send audio to Google. WordCut extracts a video’s audio locally. This path accepts up to eight hours and requests speaker identification for recordings up to 15 minutes.
- **Project / JSON** accepts original media with a matching `.wordcut.json` backup, a time-ordered array of words, or SRT / WebVTT captions. Subtitles start as whole cues. Try the [English word array](./src/demo-en.json) with [its MP3](./public/demo-en.mp3). Word timings are seconds in the original recording. This path skips model downloads. See the [bilingual word-level JSON guide](./docs/import-word-json.md) for a full walkthrough, including seconds versus milliseconds and the difference from a saved project.

```json
[
  { "text": "Wait.", "start": 0.1, "end": 0.55, "speaker": "Sam" },
  { "text": "Ready?", "start": 1.8, "end": 2.3, "speaker": "Alex" }
]
```

### Retakes and show notes

On your own recording, **Find retakes locally** identifies repeated phrases and some restarts without a key. In Rough Cut, listen to uncertain corrections and stutters before selecting them individually. Group selection skips them. For Mandarin, choose **Check more short repeats** when additional pairs are available. Listen and pick one take. This view applies only its own checked edits. Review the amber underlines before accepting or dismissing each suggestion. Optional Gemini checks and **Generate show notes** send retained words and their indices to [Gemini Flash-Lite](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite). WordCut times chapters against the edited audio. Copy or save the notes before changing the cut or reloading.

## Export and relink

| Output | Use |
| --- | --- |
| MP4 | A finished H.264 / AAC video with audio crossfades and optional burned-in captions. Keep the original shape or crop to 9:16, 4:5, 1:1 or 16:9. Requires a video source. |
| WAV / MP3 | 16-bit PCM or 128 kbps MP3 with the same crossfades as preview. Playback speed does not affect exports. Like MP4, they can have less steady noise and an even loudness of −16 LUFS. |
| SRT / WebVTT | Speaker names and cues timed to the edited audio. |
| FCPXML | Cuts referencing original files for Final Cut Pro and DaVinci Resolve. Version 1.10, or 1.11 for an HDR project (Final Cut Pro 10.6.6 or later). |
| FCP 7 XML | Separate interchange file for [Premiere](https://helpx.adobe.com/premiere/desktop/organize-media/import-files/migrate-from-final-cut-pro-x.html). |
| [Word .docx](./docs/word.md) | A timed review copy. Edit it in Microsoft Word and bring it back to the same project. |
| TXT / Show notes | Clean transcript or a timestamped chapter list. |
| Transcript & captions ZIP | Retained text, SRT, WebVTT and optional chapter times. It excludes the recordings and project history. |
| JSON | An edit backup including deletions, timings, source hashes and sequence order. Keep every original file alongside it, or include them in one `.wordcut.zip` package. |

### Export a finished MP4

Import a video with sound, make a cut and choose **Export → MP4**. The browser must decode your source and encode H.264 through WebCodecs. WordCut uses the browser’s AAC encoder when available and a local software encoder otherwise. Import checks decoding and H.264 support and estimates the uncut file size. Export checks the edited duration and proposes a compatible resolution up to 1080p without upscaling. Smaller options include 720p, 480p and 360p. Original resolution is available when supported. Sizes are estimates and depend on the footage.

MP4 uses a constant frame rate up to 60 fps. Review the first and last cuts on variable-frame-rate phone footage. Studio checks the video sources used in the edit. If the browser cannot decode HEVC, WordCut loads its own decoder. It is slower than the built-in one, so try a short clip first or use [the CLI](./docs/developers.md). MP4 is SDR by default. For one HDR source, **Color** also offers HDR where the browser can encode it. **HDR · HEVC** plays in QuickTime and on Apple devices. It stores 8 bits per color. **HDR · VP9** is 10-bit and plays in Chrome, not in QuickTime. Both keep the source size and can have burned-in captions. FCPXML exports an HDR timeline, so Final Cut Pro keeps the look of the originals for grading. Export SRT or WebVTT alongside the video, or enable **Burn captions into MP4** for permanent text. Large videos need a top-level desktop tab with direct file saving.

To try the same edit with known timings, import [before.mp4](./public/examples/before.mp4) and [words.json](./public/examples/words.json) together. [Follow the manual cut](./docs/case-study.md#repeat-the-edit), then export MP4. The published comparison clip was assembled separately with FFmpeg.

### Continue in a desktop editor

For XML, check the detected frame rate and enter the original file’s absolute path or relink when prompted. Both formats reference the source and round cuts to frames. They assume a constant frame rate and zero starting timecode. Align the exported WAV at zero and mute the linked audio to reproduce the preview’s fades.

[Final Cut Pro 12.3 preserved all 270 frames](./docs/edit-safety.md#final-cut-pro-round-trip) in our synthetic 29.97 fps portrait project after relinking and rendering. FCP 7 XML timing is checked programmatically. Native Premiere and Resolve imports still need confirmation. Verify a short edit in your target application before committing to a long project. Direct XML import into CapCut or Jianying has not been verified.

## Storage and privacy

WordCut reads EDL versions 1 through 5. Simple edits use v2, first-minute previews use v3 and recovered projects can use v4. Rearranged or joined projects use **v5**. Reopen the project with the original files. Keep a separate backup before upgrading. Older editors can lose chapter marks and saved versions. [Recover an older MP3 project](./docs/v0.4.1.md#recover-an-older-mp3-edit).

Local editing and Word import run in the browser. The [main site](./docs/hosting.md) also offers voluntary feedback. Its counter receives only the fixed choices you submit and the app version. IndexedDB normally stores media, transcripts, edits and up to 100 undo steps on this device. If you see **Edits saved**, the browser could only cache some or none of the media. Keep every original. After reload, choose the originals in **Drafts**. WordCut verifies their size and SHA-256. The same step restores your edits if the browser has cleared the cached media. With enough free space, WordCut keeps the chosen originals so you are not asked again. **Drafts** shows the estimated space left and whether the browser may clear drafts by itself. If saving times out, back up JSON before refreshing. Saving a JSON file leaves the draft status unchanged.

Keep the originals and a private JSON backup before closing a temporary session, switching devices or clearing site data. JSON includes deleted words. The system clipboard gets retained text only. The project has its own temporary media clipboard.

Local transcription can leave partial or complete text and timing information in IndexedDB until the editor accepts an import. At that point WordCut requests cleanup. Storage errors can delay it. Up to eight jobs are retained, so a larger batch may need to run again. Opening a resumable job discards checkpoints older than seven days. Clearing site data deletes checkpoints along with drafts and model caches.

Only enable Gemini for content you can send to Google. New keys use this tab’s sessionStorage by default. **Remember on this device** opts into localStorage. Older remembered keys remain available until you remove them or uncheck the option and save. Scripts running on the same origin can access browser storage. For real recordings, use localhost or a dedicated domain you trust. Other projects under the same GitHub Pages origin can read the same browser storage. Remove your key on shared computers. Keys stay out of projects and drafts. The app requests removal of the uploaded file after transcription and sets `store: false` on interactions. A failed or interrupted request may leave a remote copy. Retake and chapter requests send only retained text and indices. Optional highlight reranking sends candidate text and IDs. The glossary is saved locally only when requested. Google’s terms, quotas and charges apply. Long texts may require multiple requests.

## Run locally

Use Node.js 24 and npm.

```sh
git clone https://github.com/zzgtylor/WordCut.git
cd WordCut
npm ci
npm run dev
```

Open the URL printed by Vite. Both `npm run dev` and `npm run build` prepare the local speech assets. The first build needs network access to fetch the pinned [Whisper Tiny](https://huggingface.co/Xenova/whisper-tiny/tree/5332fcc35e32a33b86612b9a57a89be7906102b1), [Base](https://huggingface.co/Xenova/whisper-base/tree/64da57285918e20ea79ea5c88eed7197933abaa8), [SenseVoice Small](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07), [Silero VAD](https://huggingface.co/onnx-community/silero-vad/tree/e71cae966052b992a7eca6b17738916ce0eca4ec) and [WeSpeaker](https://huggingface.co/onnx-community/wespeaker-voxceleb-resnet34-LM/tree/6a61a1833ff2583aabeba044f5c8221f00b67ceb) assets, about 370 MB in total. The browser only loads the selected model. For a smaller site, name the models to include, for example `WORDCUT_MODELS=base npm run build` for about 119 MB instead of 402 MB. SenseVoice has [its own license](./public/licenses/FunASR-model-license.txt), which is neither MIT nor Apache. Read it before you host the model. The [setup script](./scripts/prepare-local.mjs) verifies each model file by SHA-256. Run `npm run prepare:local` to prepare them separately.

The **EN / 中文** switch remembers your preference. Click a speaker’s name to update every paragraph and caption for that speaker. Use **⌘ / Ctrl + Z** to undo, **⌘ / Ctrl + Shift + Z** to redo, **⌘ / Ctrl + F** to search and **?** for shortcuts. Selecting deleted words and pressing Backspace restores them.

**Optional LangSmith metrics (local development only).** Off by default. Use a trusted, private loopback server. Set `WORDCUT_LANGSMITH_API_KEY` securely in the server process, `WORDCUT_LANGSMITH_TRACING=true`, and `WORDCUT_LANGSMITH_REGION` to `us`, `eu`, `apac` or `aws` (AWS US). Set `WORDCUT_LANGSMITH_WORKSPACE_ID` for a key spanning multiple workspaces. Start `npm run dev -- --host 127.0.0.1`. Never put credentials in `VITE_*`. Each local transcription can send model, language setting, rounded media length, word count, timing and status to the `wordcut` project, not file names, media, transcript or error text. Check `wordcut.transcribe_local` in LangSmith; uploads are best effort. Restart without the flag to stop. To check a key first, run `npm run check:langsmith` in a terminal. It asks for the region and the key without showing or storing it, sends one made-up run and says whether LangSmith accepted it. Production builds and preview servers do not enable this integration.

## Automate an edit

[Download the packages and schemas](https://github.com/zzgtylor/WordCut/releases/latest) or build them from source. The Python wrapper also needs Node.js 22.12 or newer. Media import and rendering use FFmpeg and ffprobe.

Use the [JavaScript SDK, Python package, CLI or local MCP tools](./docs/developers.md) with the same transcript edits as Studio. Try the [four-second example](./examples/two-takes.json) after `npm ci`. No media download or key is needed.

```sh
npm run build:tools
node build/wordcut/cli.js export examples/two-takes.json --format srt
```

To rough cut a whole folder, or to let an assistant prepare a cut, see [batch cuts and assistants](./docs/agents.md).

The resulting subtitles run for three seconds. Use [Docker](./docs/developers.md#docker) to self-host Studio or render local files with FFmpeg. Keep the original files and [Studio EDL](./schemas/edl-v5.schema.json) together to reopen an edit.

## Implementation and checks

- [EDL](./src/edl.ts) preserves source timestamps. Gaps over 0.4 seconds become selectable tokens. A tail longer than 120 seconds after the last recognized word is locked and flagged. The guard checks timing, so it cannot detect every transcription error.
- [Audio mixing](./src/mix.ts) protects up to 30 ms before retained speech when unlabelled audio is available. A splice borrows up to 15 ms per side for overlapping cosine and sine gains. Short cuts use shorter handles. The output clock stays aligned with [captions and timelines](./src/exports.ts).
- [Media](./src/media.ts) uses incremental SHA-256, paged audio decoding and a progressive waveform. At one hour or longer, the editing mix uses 24 kHz mono. For compatible mono and stereo sources, WAV, MP3 and MP4 exports can read the original audio through a separate paged decoder. Check the output rate and channels in Export. Use XML to link to original tracks. In-memory downloads are limited to 400 MB. Large audio can stream to disk or temporary browser storage. When space is tight, download one section at a time under **WAV → Export range**.

```sh
npm test
npm run build
npm run test:browser
```

The browser tests use the production build at `localhost:4198` and the bundled recordings. They require no API key. By default, Playwright starts the installed stable version of Google Chrome. To use Chrome for Testing, set `WORDCUT_CHROME=/absolute/path/to/chrome` before running `npm run test:browser`. To check the core path in Safari's engine on a desktop and a phone screen, run `npx playwright install webkit` once and then `npm run test:safari`. For manual testing, use `npm run preview`.

To self-host, publish all of `dist/`, including `models/` and `ort/`, on a static host over HTTPS. Serve `.wasm` as `application/wasm` and `.mjs` as JavaScript. Relative paths support subdirectories. To package committed source, write the archive outside the project.

```sh
git archive --format=zip --prefix=WordCut/ -o ../WordCut-source.zip HEAD
```

The Gemini tests use simulated responses. See [third-party notices and synthetic voice credits](./public/NOTICE.txt).

## How WordCut compares

| Editor | Transcription path | Video delivery |
| --- | --- | --- |
| WordCut | Local Whisper or SenseVoice, timed JSON, SRT, WebVTT or optional Gemini | MP4 in compatible browsers, FCPXML or FCP 7 XML |
| Descript | Built-in transcription of uploaded media | MP4 and timeline exports on eligible plans |
| Adobe Premiere | Offline with installed language packs | MP4 or continue in the Premiere sequence |
| Kdenlive | Local Vosk or Whisper after setup | MP4 and OpenTimelineIO interchange |

[Review methods, limitations and links to each product’s documentation](./docs/comparison.md)

## Help improve WordCut

[Ask a question](https://github.com/zzgtylor/WordCut/discussions) · [Report a bug](https://github.com/zzgtylor/WordCut/issues/new/choose) · [Report privately](./SECURITY.md) · [Review and release process](./MAINTAINERS.md)

[Try the blind listening test](https://wordcut-studio-an7.pages.dev/listening) with headphones. Play both versions of the same cut, write down any clicks or lost syllables and reveal which version used splice protection. The page keeps notes locally. [Share your result](https://github.com/zzgtylor/WordCut/issues/4) if you wish.

[Public roadmap](./ROADMAP.md) · [Good first issues](https://github.com/zzgtylor/WordCut/labels/good%20first%20issue) · [Help wanted](https://github.com/zzgtylor/WordCut/labels/help%20wanted)

Can you test a short timeline in your video editor, or share a case where a filler word changes the meaning of a sentence? [See the contribution guide](./CONTRIBUTING.md) for small, reproducible examples. Please keep private recordings and API keys out of public issues.

[MIT license for the code](./LICENSE) · [Third-party notices](./public/NOTICE.txt). The human reading and its word timings in `public/voice/` are [LibriSpeech under CC BY 4.0](./docs/listening.md#source-and-license).

## 中文说明

> **[第一次剪辑、口播粗剪与 MCP 教程](./docs/learn.md#中文)** · [工作室指南](./docs/studio-preview.md#中文) · 打开浏览器里的示例，选中一句话按退格键，或用「重排段落」把结论移到开头。按 ⌘Z 或 Ctrl+Z 可以撤销。

[使用反馈](https://wordcut-studio-an7.pages.dev/feedback) · [查看 v0.9.0 更新](./CHANGELOG.md#中文) · [下载开发包和格式规范](https://github.com/zzgtylor/WordCut/releases/latest) · 选中几个词按回车即可改字，拖动选区可移动对应音视频。一整句只有一个时间戳时，先点「逐字对齐」试听分界，再删字。剪完点「复核剪口」连播检查。[查看操作步骤](./docs/studio-preview.md#精剪一句话)。锁图标表示重叠发言共用音轨，文稿与字幕会保留双方内容。

**像改 Word 文档一样剪音频和视频。** 删掉一句口误，把结论移到开头，再粘贴一段补录，声音和画面会跟着文稿走。默认在浏览器本地转写，无需注册、填写密钥或上传素材。试听粗剪后，可以直接导出 MP4、音频或字幕。原文件保持完整。

**[打开字剪](https://wordcut-studio-an7.pages.dev/)** · [备用站](https://zzgtylor.github.io/WordCut/) · [离线版](./docs/hosting.md#中文) · [英文原音 30.0 秒](./public/demo-en.mp3) → [剪后 22.4 秒](./docs/after.mp3) · [配套字幕](./docs/after.srt)

想复现上面的动图，打开「导入 → 英文示例」，从 “Well” 拖选到 “start over.”，按退格键，再把三处长停顿缩到 0.3 秒。按空格试听，切换「原音」和「剪辑版」对比。全程无需注册或填写密钥。

### 可安装的工作台

第一次打开示例，点「试选一处」。选中后点「删除」，对应的音视频会一起剪掉。点「校正」只改文字。用「复核剪口」试听，按 **⌘Z** 或 **Ctrl+Z** 撤销。

- 按 **⌘K** 或 **Ctrl+K** 查找命令。输入 `01:20` 跳到成片时间，输入 `@关键词` 搜索文稿，输入 `#标题` 查找章节。
- 按 **M** 标记章节。在「历史版本」里为同一份本机草稿保存最多 10 个版本，恢复后也能撤销。
- 用「导出 → 文稿与字幕 ZIP」交付保留的文字、SRT、WebVTT 和章节。用「导出 → JSON」备份工程。工程里可能包含已删文字和历史版本，请妥善保管。

点「安装」可在独立窗口中使用字剪。[启用离线编辑或下载含模型的完整离线包](./docs/hosting.md#中文)。公开站默认在你的设备上处理音视频。可选的 Gemini 功能需要自备密钥并确认发送。[云端转写、渲染和临时加密草稿](./docs/cloud-workspace.md#中文)需要单独部署和授权。

### 直接用 Microsoft Word 剪辑

打开英文示例，点 **用 Word 剪辑 → 下载 .docx**。在 Word 里保留修订，删掉 **Wait, let me start over.** 并保存。回到同一工程，点 **用 Word 剪辑 → 导入修改稿**。对听修改前后，确认应用，30 秒的录音就变成 27.6 秒。关闭「删词时优化停顿」可听到保留停顿的 28.3 秒版本。一步撤销同时还原文字和停顿。

[查看 Word 剪辑图解](./docs/word.md#中文)，学习按段落重排视频、导出标黄摘录和保存带时间的批注。改错字保留原声，整词删除才会剪掉相应的音视频。

### 用自己的素材试剪

1. 拖入录音或带音轨的 MP4、MOV，保留默认的本地转写。中文界面在电脑上默认选用 SenseVoice，首次加载约 261 MB，中文错字比 Whisper Base 少得多，也更快。手机默认选用 Base，首次加载约 101 MB。Tiny 最小，约 65 MB。任何模型都会出错，请核对人名和数字。[实测结果](./docs/evaluate-asr.md#中文)。下载时会显示进度和预计等待时间，浏览器会在存储允许时缓存。默认使用 CPU 兼容模式。也可选用 WebGPU 加速，运行失败时回到 CPU。
2. 可自动识别语言，也可指定「中文 · 简体」或英语。选「试剪前 60 秒」先检查人名、数字和剪口。打开时间轴后，后台会同步校验原片。校验完成后才可保存草稿、备份和续转。点「继续转写」会保留已做的修改和撤销记录。**未转写的尾段会锁定，并保留在导出的音视频中。** 字幕和文稿只覆盖已识别的讲话。
3. 保留默认勾选的「转写后预览智能粗剪」，就能在转写完成时直接查看建议。先听效果，再勾选要应用的修改。想手动剪时，关闭预览即可。
4. 导入视频后，在编辑器或智能粗剪中按文稿跳转，画面会跟随试听。导入时会检查编解码器并估计成片大小。「导出 → MP4」会按剪后时长重新估算。浏览器需要能解码原片并通过 WebCodecs 编码 H.264，音频采用 AAC。默认最高 1080p，不会放大小画面。也可选 720p、480p、360p 或设备支持的原始分辨率。字幕可单独导出，也可调整颜色、字号和位置后烧录到 MP4。

长录音本地转写中断后，在同一浏览器和站点重新导入原片，选择相同模型和语言并重新启动相同任务，可从上次保存的片段接续。如果中断的是试剪后的续转，请打开试剪草稿再点「继续转写」。批量导入中途失败，可用原来的设置重新导入已识别的素材。浏览器最多保留 8 个任务的部分或完整文字和时间戳，超出后可能重新计算。编辑器接收结果后会请求清理断点，存储异常时清理可能延迟。下次启动可接续任务时，会清理超过 7 天的断点。

本地转写初始使用一位说话人，可在「说话人 → 自动区分」中用本机声纹模型分组，最多 10 人，再逐段试听核对。个别片段无法识别时，会保留其余文稿，并标出需要试听的空白。自动转写有时会输出繁体字或把几个汉字合成一个词。选择「中文 · 简体」会将本地识别结果转为简体。识别失败时不会自动改用 Gemini。已有逐词 JSON 或 SRT、VTT 字幕时，可和原片一起导入，跳过模型下载。字幕默认按整句剪辑，选中一句可局部重新转写。也可以选择 Gemini，输入自己的密钥并确认上传音轨。该模式支持最长 8 小时的素材，仅对不超过 15 分钟的录音请求说话人识别。

### 一键智能粗剪

[逐词 JSON 导入教程](./docs/import-word-json.md#中文) · [离线评估重录建议](./docs/evaluate-retakes.md#中文)

打开英文示例，点击右上方的 **AI Rough Cut · 一键智能粗剪**。小屏幕请先打开「快捷剪辑」。首轮在本机查找重复表达、已勾选的语气词和长停顿，使用当前停顿阈值和保留时长。粗剪默认不勾选超过 5 秒或识别时间有冲突的停顿，建议先试听是否有音乐或漏识别的人声。遇到“等一下啊，我重讲一次”或短口吃，请逐条试听并勾选。全选会跳过需要确认的建议。两遍文字相同且各自有独立时间戳时，可选择「剪前一遍」或「剪后一遍」。切换后需重新勾选。若看到「补查短重复」，可打开独立列表逐条试听。这里仅剪掉本次勾选的片段，返回常规粗剪时会清空补查选择。可切换剪前、剪后，再应用修改。整批修改只需一次撤销。已配置密钥时，可另选「用 Gemini 补查重录」，此时才会发送保留文字与编号，调用可能产生费用。

英文示例默认粗剪剩 22.7 秒，保留开头的 “Well,”。上方动图按手动方式多删了这个词，得到 22.4 秒。两者均可复现。

[真人剪口对听](https://zzgtylor.github.io/WordCut/voice/) · [视频剪前剪后](https://zzgtylor.github.io/WordCut/examples/) · [功能对比](./docs/comparison.md) · [长文件测试](./docs/benchmarks.md) · [公开路线图](./ROADMAP.md)

### 开发者工具

[提问与交流](https://github.com/zzgtylor/WordCut/discussions) · [报告问题](https://github.com/zzgtylor/WordCut/issues/new/choose) · [私密安全报告](./SECURITY.md) · [贡献指南](./CONTRIBUTING.md#中文贡献说明)

欢迎参加[随机盲听](https://wordcut-studio-an7.pages.dev/listening)并自愿匿名提交结果，或在[两分钟试剪讨论](https://github.com/zzgtylor/WordCut/discussions/21)中分享结果，无需上传录音。[桌面实测](./docs/benchmarks.md)覆盖 Safari 和 Chrome 中 1、3、8 小时的 WAV、MP3，以及 iPhone 12 Pro、Pixel 6 Pro、Galaxy A3 和 Redmi S2 拍摄的 5 份横竖屏原片。手机浏览器和更多机型仍需验证。[Final Cut Pro 实测](./docs/edit-safety.md#final-cut-pro-round-trip)使用合成固定帧率竖屏视频，重连后 270 帧逐帧匹配。

[开发者指南](./docs/developers.md#中文快速上手) 提供 JS/TS、Python、命令行、MCP 和 Docker 示例。用同一份 [JSON 任务](./examples/two-takes.json) 可复现剪点、生成字幕、在本机渲染成片，并将工程带回网页继续剪辑。批量粗剪和配合 AI 助手的用法见[这份说明](./docs/agents.md#中文)。

### 本地启动与试剪

**LangSmith 指标仅限本机开发，默认关闭。** 在受信任的本机进程中安全设置 `WORDCUT_LANGSMITH_API_KEY`、`WORDCUT_LANGSMITH_TRACING=true` 和工作区对应的 `WORDCUT_LANGSMITH_REGION`（`us`、`eu`、`apac` 或 AWS 美国区 `aws`）；多工作区密钥另设 `WORDCUT_LANGSMITH_WORKSPACE_ID`。运行 `npm run dev -- --host 127.0.0.1`。密钥不要放在 `VITE_*` 中。本地转写只向 `wordcut` 项目发送模型、语言设置、取整后的媒体时长、词数、计时和状态，不发送文件名、媒体、文稿或错误原文。请在 LangSmith 中核对 `wordcut.transcribe_local`，上报失败不影响转写。移除开关后重启即可关闭。想先验证密钥，可在终端运行 `npm run check:langsmith`，按提示输入区域和密钥（不显示、不保存），它会发送一条虚构的测试记录并告诉你 LangSmith 是否接受。生产构建和预览服务不启用此功能。

安装 Node.js 24，在项目根目录执行 `npm ci` 和 `npm run dev`，打开终端显示的本地地址。首次启动或构建会联网拉取并校验模型文件，也可以提前执行 `npm run prepare:local`。想缩小自托管网站，可指定要包含的模型，例如 `WORDCUT_MODELS=base npm run build`，体积从约 402 MB 降到约 119 MB。SenseVoice 使用[单独的许可协议](./public/licenses/FunASR-model-license.txt)，不是 MIT 或 Apache，托管前请先阅读。首次打开会按浏览器语言显示界面，顶栏可切换中英文。通过「导入」可以随时打开两段免密钥示例。未配置密钥时，示例的 AI 工具直接使用本地预置结果。英文示例标出「Wait, let me start over.」，中文示例标出迟疑语气词。播客章节会跟随剪辑后的时间轴更新。

1. 拖选一段口误，按 **Backspace** 删除，再选中删除线文字按同一个键即可恢复。按 **空格** 试听，按 **⌘ / Ctrl + Z** 撤销。
2. 「缩短停顿」默认将超过 0.8 秒且不超过 5 秒的空白压到 0.3 秒，可改为 0.25 或 0.2 秒。更长、识别时间有冲突或检测到明显声音的空白，请逐段试听并勾选。点击已缩短的停顿可单独还原。批量删语气词默认只选呃、额、嗯、um、uh，并保护独立应答和粤语否定词。就是、然后、那个需要手动勾选。
3. 点击说话人姓名即可批量改名，导出的净稿和字幕会同步更新。「原音」与「剪辑版」可以随时对听，下方波形按当前素材顺序显示。
4. 未配置密钥时，点击「本地查找重录」即可标出文稿里的重复片段。检查琥珀色虚线标记，采纳后才会剪掉。手动标记章节无需密钥。为自己的素材自动生成播客章节需要 Gemini 密钥。章节按剪辑后的时间轴排列，继续剪辑或刷新之前请先复制或保存为 TXT。

### 交付与备份

- 播客可导出含交叉淡化的 WAV、128 kbps MP3、净稿和带时间戳的章节。SRT、WebVTT 字幕均使用剪辑后的时间。导出音视频时可以降低持续的底噪，把响度统一到 −16 LUFS。
- MP4 可以裁成 9:16、4:5、1:1 或 16:9，字幕有现成模板。裁切位置对整段视频生效，不会自动跟随人物。
- 换电脑继续剪时，在「导出 → JSON」勾选「把原片一起打包」，再到另一台电脑的「导入」里选这个 `.wordcut.zip`。包里有完整原片和已删内容，请当作私人文件。
- 直接导出的 MP4 采用最高 60 fps 的恒定帧率。需要在桌面软件里继续精剪时，可导出 FCPXML，Premiere 请另选 XML。请核对帧率，导入后按需重新链接原片。时间轴按恒定帧率、零起始时码处理，包含剪点。想保留相同的淡化效果，可将导出的 WAV 放在时间轴起点并静音原轨。变帧率、相机时码和不同剪辑软件版本都需要用短片复核。剪映专业版的时间轴直导尚未验证。
- 草稿通常在当前浏览器中保存原片、文稿与最多 100 步撤销记录。看到「剪辑已保存」时，有原片尚未缓存，请保留所有原片，重开草稿时重新选择，编辑器会核对大小和 SHA-256。浏览器清掉原片缓存时也用同样方式恢复剪辑。空间充足时会重新存下选好的原片，下次不必再选。草稿箱会显示估计的剩余空间，以及浏览器是否可能自动清理。保存超时时结果尚未确认，请先备份 `.wordcut.json` 再刷新。关闭临时会话或跨设备前也要备份。JSON 含已删文字，不含媒体和密钥。常规项目用 v2，试剪用 v3，部分恢复过尾段的项目用 v4。重排和多素材工程使用 v5。当前版本兼容 v1 至 v5。请保留每份原始素材和升级前的备份，旧版可能丢失章节标记和历史版本。
- 复制文稿仅包含保留词。保存失败时可取消切换、重试或导出当前修改的 JSON 备份。旧项目若少了 MP3 尾段，请参考 [0.4.1 恢复步骤](./docs/v0.4.1.md#旧版-mp3-项目恢复)。
- 超过 0.4 秒的停顿可单独选择。保留词前最多保护 30 毫秒，剪口两侧各借最多 15 毫秒做等功率交叉淡化，剪在停顿里时最多 80 毫秒。末词距结尾超过 120 秒时，尾段会弹窗提示并锁定，请定位试听后单独补转写。
- 大文件分段解码并流式计算 SHA-256。一小时以上的素材用 24 kHz 单声道试听，导出时可从兼容的单声道和双声道原片读取，面板会显示实际采样率和声道数。内存下载上限为 400 MB。大音频可直接写盘或暂存到浏览器，空间不足时可在「WAV → 导出范围」按顺序逐段下载。
- 手机视频导出前会检查成片中用到的素材。浏览器不支持 HEVC 时会改用内置解码器，速度较慢，长视频请先试一小段或用[命令行](./docs/developers.md)。MP4 默认输出 SDR。只用一个 HDR 原片时，浏览器支持的话可在「色彩」中选 HDR：HEVC 版能在 QuickTime 和苹果设备上播放，每种颜色存为 8 位；VP9 版为 10 位，适合 Chrome，QuickTime 不能播放。两种都保留原尺寸，也能烧录字幕。HDR 调色请导出 FCPXML，时间线会设为 HDR，需要 Final Cut Pro 10.6.6 或更高版本。大型视频请用支持直接写盘的桌面浏览器独立标签页。
- 新密钥默认保存在当前标签页的 sessionStorage。勾选「在这台设备上记住密钥」后使用 localStorage。旧版已保存的密钥会继续生效，可清除或取消勾选后重新保存。同源脚本可以读取相应存储。使用真实密钥和私人素材时，推荐在本机或可信的独立域名部署。同一 GitHub Pages 域名下的其他项目也能访问相同的浏览器存储。选择 Gemini 转写并确认后，音轨会发给 Google，视频画面留在本地。应用结束转写时会请求删除远端文件，中断或失败时可能留有副本。Gemini 重录分析和章节生成仅发送保留文字与编号。精彩片段默认本地推荐，主动选择云端复选才会发送候选文稿和编号。长文稿可能分批请求，按 Google 的实际条款、配额与计费规则执行。

执行 `npm test` 运行单元测试，再用 `npm run build` 构建静态站点。构建后执行 `npm run test:browser`，会用本机 Chrome 稳定版访问 `localhost:4198`，使用内置素材测试，无需密钥。也可通过环境变量 `WORDCUT_CHROME` 指定 Chrome for Testing 可执行文件的绝对路径。首次执行 `npx playwright install webkit` 后，可用 `npm run test:safari` 检查 Safari 内核在桌面和手机屏幕上的核心流程。发布时请保留构建产物中的 `models/` 和 `ort/` 目录。源码发布请使用上面的 Git 打包命令。

[MIT 许可](./LICENSE) · [依赖许可与合成语音说明](./public/NOTICE.txt)
