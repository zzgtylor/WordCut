# WordCut for developers · 开发者指南

[中文快速上手](#中文快速上手) · [Example job](../examples/two-takes.json) · [Job schema](../schemas/job-v1.schema.json) · [Studio EDL schema](../schemas/edl-v5.schema.json) · [Releases](https://github.com/zzgtylor/WordCut/releases)

Use a timed transcript to write an edit once and reproduce it in code. This example removes a one-second hesitation. The plan has two clips, with the second starting at 1 s on the edited clock. The original media is unchanged.

## Try it in a checkout

Use Node.js 24. The package supports Node.js 22.12 or later. Only local media import and rendering require ffprobe and FFmpeg. These commands skip model downloads.

```sh
npm ci
npm run build:tools
node build/wordcut/cli.js validate examples/two-takes.json
node build/wordcut/cli.js plan examples/two-takes.json
node build/wordcut/cli.js export examples/two-takes.json --format srt
```

For a standalone installation download the npm tarball from the release, then run `npm install ./zzgtylor-wordcut-0.9.0.tgz`. In a source checkout you can create the same tarball with `npm pack ./build/wordcut`. The package is distributed through GitHub Releases. Run the local binary as `./node_modules/.bin/wordcut` or use the SDK in [this example](../examples/plan.mjs). No editor, model, key or browser is required.

## JavaScript and TypeScript

```js
import { plan, exportEdit } from '@zzgtylor/wordcut'
import job from './two-takes.json' with { type: 'json' }

const { clips, tokens, text, cues } = plan(job)
console.log(clips, text, cues)
console.log(exportEdit(job, 'vtt'))
const restored = plan({ ...job, edits: [...job.edits, { op: 'undo' }] })
console.log(restored.duration) // 4
```

`plan(job)` validates and returns an inspectable snapshot. `exportEdit(job, format, options?)` returns a string. Formats include `txt`, `srt`, `vtt`, `fcpxml`, `xml` (FCP 7 exchange), `edl` (Studio backup) and `plan`. For XML, pass `{fps: 25, paths: ['/absolute/path/to/interview.mov']}` or omit paths and relink later. Supply the real audio channel count and sample rate for XML. Without audio metadata the defaults are stereo at 48 kHz.

Inspect `plan(job).suggestions` before generating edits. Each suggestion uses inclusive, zero-based indices in the plan's token array. If `reviewFirst` is true, keep the item out of bulk actions and ask the editor to audition it. A retake can contain a date or negation missing from the next take. Some review-only repeats have an `alternate` with inclusive `start` and `end` indices for the other identical copy. Offer a choice of one interval, clear the prior confirmation on a change and never apply both. See the [bilingual evaluation](./evaluate-retakes.md) for examples.

For optional Mandarin review, call `roughItems(plan(job).tokens, [], { moreChinese: true })` and keep items with `supplemental === true` in a separate list. These require individual approval. Keep the user's ordinary selections separate when applying them. The default `plan(job)` omits this extra list.

Advanced integrations can use the same low-level functions as Studio, including `tokenize`, `edit`, `buildPlan`, `editedAt`, `sourceAt`, `roughItems`, `splitPlan` and `parseCaptions`. The low-level `cues(tokens, plan)` helper uses integer milliseconds internally. High-level `plan(job).cues` uses seconds like the rest of the public plan.

### Cut a cue from SRT and export WebVTT

After building the toolkit above, run the [transcript-only example](../examples/transcript-only.mjs):

```sh
node examples/transcript-only.mjs
```

The example prints the original tokens, including the pause before the second cue. It finds the one-second cue by its text rather than using its SRT number, then cuts that token. The export starts with `WEBVTT`, retains “Meet at the library.” and “Bring the blue notebook.”, and ends at `00:00:03.000`. The example checks those results without requiring a specific number of cues. No recording, model download, API key or media encoder is needed.

## Interchange and editing rules

- **Job v1** is a replayable recipe. Set `version` to 1. Each source needs `name`, positive `duration` in seconds and either `words` or one SRT/WebVTT string in `captions`. A caption cue is edited as a whole. Words require positive spans in start order, inside the original duration. Overlapping speech is locked. Set `locale` to `zh` for Chinese defaults and suggestions.
- **Plan v1** is derived data. `tokens` use the document clock, including removed material. `clips[].asset` identifies the source index, `start` and `end` locate media in that original, and `offset` locates the result in edited time. Times use seconds, start inclusive, end exclusive. `paragraphs[].first` and `last` are inclusive token indices. Suggested ranges also include their last token. Suggestions require human review and have no side effects.
- **Studio EDL v5** is the portable backup for a saved edit. It contains original SHA-256 values, asset metadata, spans and tokens. To reopen in Studio, choose **Import → Project / JSON** with all referenced originals. To load an existing v1–v5 backup in a job, provide it in `project` with one source metadata record per asset in stored order, including hashes, without words or captions. Use `init` below to hash actual files and match their order. The in-memory SDK can only check the metadata supplied by its caller.
- The high-level SDK exports v5. A protected preview tail stays locked. Keep the original preview project if you need to resume transcription in Studio. The EDL represents the current state. Replay the job to recover its sequence of operations.
- The [JSON schemas](../schemas/) cover structure. Run `wordcut validate` for semantic checks such as times, locked tokens and media references. **Jobs, plans, backups and suggestions can contain deleted speech and file names.** Share a reviewed clean export instead.

In v0.9.0, EDL v5 tokens can carry `chapter` and `reviewAfter`. A chapter follows its word on the edited timeline. The review flag marks audio to check after a word. A project can include up to ten named cuts in `versions`, each tied to its source hashes. Only versions that use the exported media can travel with the project. Check the export notice for versions that stay on the device. Job v1 also accepts `reviewAfter` on timed words. Keep a pre-upgrade backup for older strict readers. A project can contain earlier cuts and deleted speech.

Starting with v0.8.1, an EDL v5 sequence span can carry `noBorrow: true`. It tells the mixer to fade inside the kept audio at the start of that span. This prevents a copied clip or a highlight from bringing back deleted speech in the crossfade. Preserve this marker when transferring spans. Omit the field for the usual crossfade. A strict older schema can reject a project with this field. Use a matching validator and keep a backup before editing.

Studio v0.7.0 can store `spaceBefore` to preserve mixed-language spacing and `originalPart` to mark a shared original spelling in a split correction. Moved or copied pauses can also carry `keepSide` so the original start, end or both are retained even when a pause becomes the first or last item. Words that recognition was less sure about carry `unsure`. These fields are optional in the [v5 schema](../schemas/edl-v5.schema.json). Use the matching SDK, Python package and schema together. Older strict validators can reject newer fields. The v0.6.1 tools ignore `unsure` in a backup before v5. They refuse it in a v5 project or a job, and they refuse `listened` in a job. Retain the original files and a pre-upgrade JSON backup for use with older tools. A timing split or a multi-word correction can change the number of tokens.

Inspect the current tokens before applying the next operation. Indices are zero-based and include pauses. Cut and restore preserve token indices. Reordering changes the document order. A stale index, impossible edit or attempt to remove all speech fails the job. History keeps up to 100 undo steps.

| Operation | Example |
| --- | --- |
| Cut or restore selected tokens | `{"op":"cut","indices":[1,2]}` · `{"op":"restore","indices":[1]}` |
| Fix spelling without changing audio | `{"op":"correct","index":0,"to":"Hello"}` |
| Rename a speaker across the transcript | `{"op":"rename","from":"Sam","to":"Host"}` |
| Retain 300 ms of an editable pause | `{"op":"shorten","index":3,"keep":0.3}` |
| Change paragraph order | `{"op":"reorder","order":[1,0]}` |
| Step through the job history | `{"op":"undo"}` · `{"op":"redo"}` |

Listen before shortening a long or flagged gap. Only an individual `shorten` operation with `"reviewed": true` can shorten such a gap. Protected speech and untranscribed tails cannot be removed through these operations.

## CLI and real media

After building, use the repository's bundled recording and word array. These steps work locally with FFmpeg and ffprobe on PATH.

```sh
node build/wordcut/cli.js init src/demo-en.json --media public/demo-en.mp3 --out interview.json
node build/wordcut/cli.js plan interview.json --out review.json
```

Review the tokens. In this bundled example token 21 is “um,”. Create a new job with that token cut.

```sh
node -e "const j = require('./interview.json'); j.edits = [{op:'cut',indices:[21]}]; require('node:fs').writeFileSync('cut.json',JSON.stringify(j),{flag:'wx'})"
node build/wordcut/cli.js export cut.json --format edl --out interview.wordcut.json
node build/wordcut/cli.js render cut.json --media public/demo-en.mp3 --out edited.wav
node build/wordcut/cli.js init interview.wordcut.json --media public/demo-en.mp3 --out reopened.json
```

Use `-` for a job on stdin. Use `--media` once per original for rendering or relinking a project. File names in the job never select a local input. Media are matched by SHA-256. Outputs must use new paths. `render` supports WAV, MP3, M4A and MP4 with H.264/AAC. It uses 48 kHz stereo, short fades and, for video, a constant output frame rate. The first video sets the output size. Use `--fps` to specify the output rate. Larger plans use temporary media batches in the destination directory. Allow extra disk space. The CLI uses the same clip decisions and the same sound mixer as Studio, with FFmpeg as its own encoder. Add `--clean` to lower steady background noise and set the loudness to −16 LUFS. The result then reports `noiseKept`, the number of recordings with too few pauses to measure their noise. It requires an audio stream and does not transcribe files.

For HLG and PQ recordings the CLI needs FFmpeg with both `zscale` and `tonemap`. Check `ffmpeg -hide_banner -filters` before a long export. Rendered MP4 is 8-bit SDR. To keep the HDR originals for grading, export XML and reconnect the files in your editor. The toolkit always writes an SDR timeline. Only Studio writes an HDR one. [Reproduce the phone checks](./benchmarks.md#phone-recordings).

The CLI drops source metadata and chapters on each output, including intermediate batches. It still renders everything audible and visible in the retained intervals. Review the result before sharing. The editors use the same rounding rules near whole-number and NTSC rates. Where an arbitrary variable rate cannot be expressed in XML, select a supported constant rate for both outputs.

### Rough cut a folder

`rough` applies the suggestions that need no listening and lists the others under `review`. It returns a new job and does not touch the media. A word list says nothing about voices the transcript missed, so `rough` shortens pauses only if the recording was checked. Add `--listen` to `init`, also for a Studio project. It needs FFmpeg and sets `"listened": true` in the job.

```sh
node build/wordcut/cli.js init words.json --media interview.mp4 --listen --out interview.json
node build/wordcut/cli.js rough interview.json --out rough.json
```

`batch` does the same for every recording in a folder that has a JSON, SRT or VTT file with the same name. It listens to the pauses first and leaves those in which somebody may speak for you. A voice much quieter than the background noise can be missed. Each recording gets a `.wordcut.json` project to check in Studio.

```sh
node build/wordcut/cli.js batch recordings --out cut --format srt --format fcpxml --render mp3 --clean
```

The report lists seconds before and after, the applied suggestions and the number left for review. A failure does not stop the other recordings, and the exit code is 1. Run the command again to continue. Finished recordings are skipped and no file is replaced. With another `--format` or `--render`, only the missing files are added. They come from the project in the output folder, with the changes you saved there. The CLI does not transcribe. Subtitle files are cut by whole cues, so use word timings to remove single fillers.

## Python

Download `wordcut_studio-0.9.0-py3-none-any.whl` and use `python3 -m pip install ./wordcut_studio-0.9.0-py3-none-any.whl`. Python 3.9+ and Node.js 22.12+ are required. The wheel includes the engine and its validation library. Calls run in a local Node subprocess. See [build instructions](../python/README.md).

```python
import wordcut
job = wordcut.init("src/demo-en.json", ["public/demo-en.mp3"])
print(wordcut.plan(job)["suggestions"])
job["edits"] = [{"op": "cut", "indices": [21]}]
print(wordcut.export(job, "srt"))
wordcut.render(job, ["public/demo-en.mp3"], "edited.mp3", clean=True)
checked = wordcut.init("src/demo-en.json", ["public/demo-en.mp3"], listen=True)
rough = wordcut.rough_cut(checked)
print(len(rough["applied"]), "applied,", len(rough["review"]), "to review")
```

## Local MCP server

Configure a stdio client with `node` as the command and the absolute path to `build/wordcut/mcp.js` as its only argument. An installed package also provides `wordcut-mcp`. Adapt this sample to your client.

```json
{
  "mcpServers": {
    "wordcut": {
      "command": "node",
      "args": ["/absolute/path/to/WordCut/build/wordcut/mcp.js"]
    }
  }
}
```

`wordcut_plan`, `wordcut_suggest` and `wordcut_rough_cut` accept `{job}`. `wordcut_rough_cut` returns `{job, applied, review}`. [Prompts and a complete example](./agents.md). `wordcut_export` accepts `{job, format, fps?}`. Only supply `fps` for `xml` and `fcpxml` exports (up to 240). Other formats reject this option across the SDK, MCP, Python and CLI. The server works on supplied JSON over stdio. It does not read local media, render files or listen on a network port. Your client may share inputs and outputs with its model provider. Only supply material you are allowed to share.

## Docker

From the repository root, build either target. Initial builds download dependencies. The Studio build verifies the local models. Access the site at [localhost](http://127.0.0.1:8080/), with `/health` for readiness. Use HTTPS when self-hosting away from localhost so browser media APIs are available.

```sh
docker build --target studio -t wordcut-studio .
# Smaller image with one speech model: add --build-arg WORDCUT_MODELS=base
docker run --rm --read-only --tmpfs /tmp -p 127.0.0.1:8080:8080 wordcut-studio
```

The CLI image includes FFmpeg and uses `/work`. Mount a folder containing only the originals, transcripts and intended outputs when rendering.

```sh
docker build --target cli -t wordcut-cli .
docker run --rm --network none -i wordcut-cli export - --format srt < examples/two-takes.json
```

## 中文快速上手

安装 Node.js 24，在仓库执行 `npm ci` 和 `npm run build:tools`。运行 `node build/wordcut/cli.js plan examples/two-takes.json` 查看剪辑计划。示例会把 4 秒文稿剪成 3 秒，没有下载模型或调用在线转写服务的步骤。

1. 把逐词 JSON、SRT 或 WebVTT 和原片交给 `init`。它会读取本机文件、计算 SHA-256 并创建任务。导入真实原片和渲染还需要本机安装 FFmpeg 与 ffprobe。
2. 先检查 `plan` 返回的词和停顿。序号从 0 开始，停顿也占序号。时间以秒计。`cut` 删除片段，`restore` 恢复，`correct` 仅改文字，`reorder` 按段落重排。长停顿需要单独试听确认。重叠发言和未转写尾段受保护。
3. 用 `export` 导出文稿、字幕或时间线。选择 `edl` 会得到网页端可打开的 v5 工程。工程、任务和计划保留已删除文字，分享前请使用净稿或成片。用 `render` 将核验过的原片剪成音视频，不会覆盖已有文件。命令行导出会去掉原片的元数据标签和章节。分享前仍须检查保留的画面与声音。
4. [发行页](https://github.com/zzgtylor/WordCut/releases) 提供 npm 压缩包与 Python wheel。Python 仍需要 Node.js。MCP 服务只接收调用方传入的 JSON，请留意客户端模型的数据处理方式。批量粗剪用 `batch`，录音和文稿需要同名，[用法和示例](./agents.md#中文)。自托管网页和离线命令行的 Docker 命令见上方。

v0.9.0 的 EDL v5 可在词条上记录章节 `chapter` 和词后需复核的声音 `reviewAfter`。任务 v1 的词条也可带 `reviewAfter`。工程的 `versions` 最多保存 10 个命名版本，用原片摘要核对素材。导出时会提示哪些版本因依赖其他素材而仅保留在本机。旧版严格校验器可能拒绝新增字段，请保留升级前的工程和原片。工程可能含旧版剪辑和已删文字。

从 v0.8.1 起，v5 工程的序列片段可以带有 `noBorrow: true`。请保留该标记，避免淡入时混回剪掉的人声。旧版严格校验器可能拒绝带此字段的工程，请先保留备份。
