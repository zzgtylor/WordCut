# Batch cuts and assistants · 批量粗剪与 AI 助手

[中文](#中文) · [Developer guide](./developers.md) · [Example script](../examples/agent-rough-cut.mjs)

## What an assistant can do

An assistant reads the transcript, proposes cuts and returns an edited job. You listen to the doubtful places and export. The sound and picture never leave your computer, because the [MCP server](./developers.md#local-mcp-server) has no access to files or the network. **The transcript does go to the assistant.** If its model runs in the cloud, the text goes to that provider. Use a local model for confidential conversations.

| Step | Who | How |
| --- | --- | --- |
| Create a job from a recording and its transcript | You | `wordcut init words.json --media talk.mp4 --listen --out talk.json` |
| Apply clear repeats, fillers and empty pauses | Assistant | `wordcut_rough_cut` |
| Read the rest and suggest cuts by meaning | Assistant | `wordcut_plan`, then `cut` operations by token index |
| Listen to doubtful places | You | Open the EDL in Studio with the recording |
| Render | You | `wordcut render talk-edited.json --media talk.mp4 --out talk-edited.mp4 --clean` |

## A prompt to start with

```text
Use the wordcut tools on the job in talk.json.
1. Call wordcut_rough_cut and keep the returned job.
2. Call wordcut_plan on it. Read the text and suggest up to five passages to cut
   because they repeat a point or leave the topic. Quote each one with its time.
3. Do not apply anything from "review". List those with their times so I can listen.
4. After I agree, add one cut operation per passage with the token indices from the
   latest plan. Then export the job as edl.
```

Token indices include pauses and stay the same after a cut. They change after `reorder`, so ask for a new plan first. A wrong index, a locked word or an edit that removes all speech is refused with a reason.

[This script](../examples/agent-rough-cut.mjs) shows the same steps without an assistant. After `npm run build:tools`, run `node examples/agent-rough-cut.mjs`.

## A whole folder

```sh
wordcut batch recordings --out cut --format srt --render mp3 --clean
```

Put a transcript with the same name next to each recording, such as `one.wav` and `one.json`. [Details](./developers.md#rough-cut-a-folder).

## 中文

AI 助手读文稿、提出剪辑建议并返回剪好的任务，你来听拿不准的地方，再导出。MCP 服务不能读文件，也不联网，声音和画面不会离开你的电脑。**文稿会交给助手。**如果助手的模型在云端，文字就会发给那家服务商。涉密内容请用本地模型。

1. 你运行 `wordcut init words.json --media talk.mp4 --listen --out talk.json`，把录音和文稿做成任务。`--listen` 会在本机听一遍停顿，标出可能有人说话的地方，需要 FFmpeg。不加它，助手不会缩短任何停顿。
2. 助手调用 `wordcut_rough_cut`，剪掉明确的重复、填充词和空停顿。拿不准的留在 `review` 里，不会自动剪。
3. 助手调用 `wordcut_plan` 读全文，按意思建议还能删哪几段。你同意后，它再按最新计划里的序号添加 `cut`。
4. 你在网页里打开导出的工程和原片，试听后导出，或用 `wordcut render` 在本机渲染。

可以这样对助手说：

```text
用 wordcut 工具处理 talk.json 里的任务。
1. 先调用 wordcut_rough_cut，后面都用它返回的任务。
2. 再调用 wordcut_plan 通读文稿，挑出最多五段重复或跑题的话，写明时间并引用原文，先不要剪。
3. review 里的建议一条都不要自动应用，列出时间让我去听。
4. 我同意后，按最新计划里的序号逐段添加 cut，最后导出 edl。
```

批量处理时，把每个录音和同名文稿放在一个文件夹里，运行上面的 `wordcut batch`。它会先听一遍停顿，可能有人说话的留给你。比底噪还轻得多的人声可能听不出来。某个文件失败不影响其他文件，再运行一次会接着做，已有文件不会被覆盖。命令行不负责转写。只有 SRT 或 VTT 时按整句剪，想去掉单个填充词需要逐词时间。
