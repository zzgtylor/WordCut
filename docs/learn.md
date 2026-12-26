# Learn WordCut · WordCut 上手教程

[English](#english) · [中文](#中文)

## English

### 1. Make your first cut in about 60 seconds

1. Open [Studio](https://zzgtylor.github.io/WordCut/) on desktop and choose **Import → EN demo**.
2. In Sam’s answer, drag from “Well,” through “Wait, let me start over.” Press **Backspace**.
3. Press **Space** and switch between **Original** and **Edited**. In the edit, Sam goes straight to “I found a bakery last spring” instead of saying “last Friday” first.

### 2. Rough-cut a spoken recording, listen and export

1. Import an interview or narration. Leave **Preview rough cut after transcription** checked and choose **Transcribe locally**.
2. In **AI Rough Cut**, use the play button beside a suggestion to hear it in context. Uncheck anything you want to keep. Leave uncertain pauses unchecked until you’ve listened for quiet speech.
3. Choose **Preview cut**. If the joins sound natural, choose **Apply selected** or **Apply all**, depending on your selection.
4. Choose **Export → MP3** for audio or **Export → MP4** for video.

### 3. Export the sample transcript with MCP

Use the public sample below. A cloud assistant receives the transcript even when the MCP server runs locally.

1. Connect your client to the [local MCP server](./developers.md#local-mcp-server). Paste the contents of [two-takes.json](../examples/two-takes.json) into the client, not the file path. The server can’t read local files.
2. Ask: “Call `wordcut_plan` with this JSON object as `job`. Then call `wordcut_export` with the same `job` and `format: "txt"`. Show the exported text.”
3. Check the result: Sam’s “Keep this.” and Mei’s “好。” remain. The sample already cuts token `1` (“um,”), so you shouldn’t see it in the export.

## 中文

### 1. 用英文示例，约 60 秒完成第一剪

1. 在电脑上打开 [Studio](https://zzgtylor.github.io/WordCut/)，选择**导入 → 英文示例**。
2. 在 Sam 的回答中，从“Well,”拖选到“Wait, let me start over.”末尾，按 **Backspace**。
3. 按**空格键**播放，在**原音**和**剪辑版**之间切换。剪完后，Sam 直接说“I found a bakery last spring”，不再先说“last Friday”。

### 2. 粗剪口播，试听后导出

1. 导入采访或口播素材，保持勾选**转写后预览智能粗剪**，选择**本地转写**。
2. 在**一键智能粗剪**中，点建议旁的播放按钮听上下文。想保留的内容就取消勾选。拿不准的停顿先别勾，听听有没有轻声说话。
3. 点**试听剪辑效果**。确认衔接自然后，根据勾选情况点**应用已选**或**全部应用**。
4. 需要音频就选**导出 → MP3**，需要视频就选**导出 → MP4**。

### 3. 用 MCP 导出示例文稿

请用下方的公开示例练习。即使 MCP 服务在本地运行，使用云端助手时，文稿仍会发给模型提供商。

1. 将客户端连接到[本地 MCP 服务](./developers.md#local-mcp-server)。把 [two-takes.json](../examples/two-takes.json) 的内容粘贴到客户端。服务不能读取本地文件，只给路径不行。
2. 告诉助手：“把这份 JSON 对象作为 `job` 调用 `wordcut_plan`。再用同一个 `job` 调用 `wordcut_export`，设置 `format: "txt"`，显示导出的文字。”
3. 核对结果：Sam 的“Keep this.”和 Mei 的“好。”都在。示例已剪掉序号为 `1` 的“um,”，所以导出的文稿里不应有这个词。
