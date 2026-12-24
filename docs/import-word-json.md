# Import a word-level JSON transcript

[English](#english) · [中文](#中文)

This walkthrough uses only the bundled 30.0 second English demo, its matching word array and a local build. No API key, upload or model call is needed. The Chinese demo and its array work the same way with `public/demo.mp3` and `src/demo.json`.

## English

### Open the bundled recording

1. Get the two files from the repository: [demo-en.mp3](../public/demo-en.mp3) and [demo-en.json](../src/demo-en.json). The JSON is an array of 79 words with `text`, `start`, `end` and an optional `speaker`. A word can also have `"unsure": true` if your recognizer was not confident. Studio underlines it for checking.
2. Start the app with `npm ci` and `npm run dev`, or open the [hosted demo](https://zzgtylor.github.io/WordCut/).
3. Choose **Import**, then the **Project / JSON** tab. Drop both files into the dialog, or use the media button for the MP3 and the JSON button for the array.
4. Click **Open project**. The title is **demo-en** (taken from the file name), the duration is 30.0 seconds and the transcript starts with "Sam, you get off the train two stops early just to walk home."

The audio stays on this device. The array supplies the words and their source times. WordCut builds the pauses between them from the recording duration.

To try an edit, drag from **Well** through **start over.** and press **Backspace**. Press **Space** to play the result. Choose **Export**, then **JSON** and **Export JSON** to save a `.wordcut.json` project if you want to keep the edit.

### Seconds, not milliseconds

Every `start` and `end` is a number of seconds from the beginning of the original recording. This tiny array is valid for a recording that is at least 2.3 seconds long:

```json
[
  { "text": "Wait.", "start": 0.1, "end": 0.55, "speaker": "Sam" },
  { "text": "Ready?", "start": 1.8, "end": 2.3, "speaker": "Alex" }
]
```

The same values written as milliseconds fail because WordCut reads them as seconds:

```json
[
  { "text": "Wait.", "start": 100, "end": 550, "speaker": "Sam" },
  { "text": "Ready?", "start": 1800, "end": 2300, "speaker": "Alex" }
]
```

On the 30 second demo this reports: "Word timestamps do not match the media. Check their order and duration."

To fix it, divide each value by 1000. For example, 7.3377 seconds on the demo is 7337.7 milliseconds:

```json
{ "text": "um,", "start": 7.3377, "end": 8.0273, "speaker": "Sam" }
```

Use decimal seconds in the JSON, not the `7337.7` millisecond value. Keep the values in the source recording's clock, even after you delete words in WordCut.

### Order and range

Words must be in source order and must fit inside the recording. This reversed pair is rejected:

```json
[
  { "text": "Ready?", "start": 1.8, "end": 2.3 },
  { "text": "Wait.", "start": 0.1, "end": 0.55 }
]
```

Fix it by sorting the array by `start`:

```json
[
  { "text": "Wait.", "start": 0.1, "end": 0.55 },
  { "text": "Ready?", "start": 1.8, "end": 2.3 }
]
```

An end time past the recording is also rejected. This entry is invalid for the 30 second demo because `31.0` is beyond the media:

```json
[{ "text": "Wait.", "start": 0.1, "end": 31.0 }]
```

Set the end to a real time in the source, for example `29.9`, or use the timestamps produced by your transcription tool. Each word needs nonempty text and a positive duration within the recording. Use nonnegative seconds, with `end` strictly after `start`. Keep the starts in order. Studio can attach a separate zero-duration punctuation mark to a preceding word when its timestamp is within the recording. For portable Job v1 files, include punctuation in the preceding word. A rejected import identifies the first invalid word, counting from one. WordCut allows a small 0.25 second tolerance when checking the end against the duration, but it does not convert milliseconds for you.

If a file does not open, check that it is a UTF-8 JSON array or a saved WordCut project object as described above. Errors appear in the import dialog.

### Word array versus saved project

| Input | Shape | Media check | What it contains |
| --- | --- | --- | --- |
| Word array | JSON array of `text`, `start`, `end`, optional `speaker` | None. Pick any media that matches the times. | Transcript only. Opens as an unsaved project. |
| Saved project | Object with `format: "wordcut-edl"`, `version`, `audio` and `tokens` | Yes. WordCut hashes the selected media and compares it with `audio.sha256`. | Edits, deleted words, shortened pauses and the original media hash. |

Exporting **JSON** produces a saved project. To reopen it, also select the original media file. If the hash differs, WordCut reports: "Media does not match this project. Please select its original file." Renaming or moving a file preserves the hash. Editing or re-encoding the file changes its bytes. Use the original, or import the word array again with the new media after checking the timing. For a version 5 sequence, supply all referenced originals together. WordCut matches each asset by content, in any file selection order. Version 1 projects can still be opened. A `.wordcut.json` file can include deleted speech, so keep it private.

A word array has no hash. It can open with any recording whose duration and timing fit the array, so you are responsible for pairing it with the correct source. That is why the bundled MP3 and array share the same 30 second timeline.

### Test in a fresh browser profile

Use a new browser profile, or a private window if you do not want to create one, so `localStorage` and IndexedDB start empty. The demo files are synthetic and no account is needed.

1. Open the app and choose **Import**, then **Project / JSON**. Select `public/demo-en.mp3` and `src/demo-en.json`, then click **Open project**. Confirm the 30.0 second duration and the transcript.
2. Cut **Well** through **start over.**, then export **JSON**. Reload the page. The draft may return from browser storage.
3. Open **Import** again with the saved `.wordcut.json` and a renamed, byte-identical copy of the MP3. Confirm the cut reopens. Then try the same project with a different audio file and confirm the media hash error.
4. Open **Import** with `src/demo-en.json` and any matching media, or with the same MP3. Confirm it opens without a hash check. This is the word-array path.
5. Repeat with the invalid examples above: a reversed array, an end past the recording and millisecond values. Confirm each shows an error, then fix it and confirm the same file opens.
6. Check that no key was requested. After the first import, keep the tab open, disconnect and repeat the import using local files. A fresh page load may still require a connection.

## 中文

### 打开内置录音

本说明使用内置的 30.0 秒英文示例及其逐词数组，也适用于中文示例 `public/demo.mp3` 与 `src/demo.json`。全程不需要 API 密钥、上传或模型调用。

1. 从仓库取得两个文件：[demo-en.mp3](../public/demo-en.mp3) 和 [demo-en.json](../src/demo-en.json)。JSON 是 79 个词的数组，每项包含 `text`、`start`、`end`，还可以带 `speaker`。
2. 执行 `npm ci` 和 `npm run dev` 启动本地版本，或打开[在线示例](https://zzgtylor.github.io/WordCut/)。
3. 点「导入」，选择「项目 / JSON」。把两个文件一起拖入，或分别用媒体按钮选择 MP3、用 JSON 按钮选择数组。
4. 点「打开项目」。标题取自文件名，显示为「demo-en」，时长为 30.0 秒，文稿开头是 "Sam, you get off the train two stops early just to walk home."。

音频只在本机读取。数组只提供词和原始时间，词之间的停顿由 WordCut 按录音时长生成。

想试剪一段，从 **Well** 拖选到 **start over.**，按 **Backspace**。按 **空格** 试听。选择「导出」中的「JSON」，点击「导出 JSON」即可保存 `.wordcut.json` 项目。

### 秒，不是毫秒

`start` 和 `end` 都表示从原始录音开头算起的秒数。下面这个很小的数组对时长至少 2.3 秒的录音有效：

```json
[
  { "text": "Wait.", "start": 0.1, "end": 0.55, "speaker": "Sam" },
  { "text": "Ready?", "start": 1.8, "end": 2.3, "speaker": "Alex" }
]
```

把同样的数值写成毫秒就会失败，因为 WordCut 仍按秒读取：

```json
[
  { "text": "Wait.", "start": 100, "end": 550, "speaker": "Sam" },
  { "text": "Ready?", "start": 1800, "end": 2300, "speaker": "Alex" }
]
```

在 30 秒示例上会提示：「逐词时间与录音不符，请检查词序和录音长度。」

修复方法是将每个数值除以 1000。例如示例中的 7.3377 秒就是 7337.7 毫秒：

```json
{ "text": "um,", "start": 7.3377, "end": 8.0273, "speaker": "Sam" }
```

JSON 里要写小数秒，不要写 `7337.7` 这样的毫秒值。即使已经在 WordCut 里删掉一些词，时间仍然要保留原始录音的时间轴。

### 顺序与范围

词必须按原始顺序排列，并且落在录音范围内。Studio 会把时间在录音内、时长为零的独立标点附到前一个词上。制作 Job v1 文件时，请直接将标点写在前一个词里。下面这个倒序数组会被拒绝：

```json
[
  { "text": "Ready?", "start": 1.8, "end": 2.3 },
  { "text": "Wait.", "start": 0.1, "end": 0.55 }
]
```

按 `start` 排序即可修复：

```json
[
  { "text": "Wait.", "start": 0.1, "end": 0.55 },
  { "text": "Ready?", "start": 1.8, "end": 2.3 }
]
```

结束时间超过录音长度也会被拒绝。对 30 秒示例，下面这项因为 `31.0` 超出媒体而无效：

```json
[{ "text": "Wait.", "start": 0.1, "end": 31.0 }]
```

请把结束时间改成原始录音里的真实时间，例如 `29.9`，或直接使用转写工具生成的时间。除前述可合并的独立标点外，每个词都需要非空文字和有效时长。起止时间不能为负数，`end` 必须晚于 `start`，每个词的开始时间必须在录音结束前，按时间先后排列。出错时会标出第一项不合要求的词，从第 1 项开始计数。WordCut 在检查结束时间时允许约 0.25 秒的余量，但不会自动把毫秒换算成秒。

如果文件完全无法打开，先确认它是 UTF-8 的 JSON 数组或上面所说的 WordCut 项目对象。错误会显示在导入窗口中。

### 逐词数组与保存项目的区别

| 输入 | 结构 | 媒体校验 | 内容 |
| --- | --- | --- | --- |
| 逐词数组 | 由 `text`、`start`、`end` 和可选 `speaker` 组成的 JSON 数组 | 不校验。选择时间范围匹配的任意媒体即可。 | 只有文稿。打开后是未保存项目。 |
| 保存的项目 | 含 `format: "wordcut-edl"`、`version`、`audio` 和 `tokens` 的对象 | 会校验。WordCut 对所选媒体计算哈希，并与 `audio.sha256` 比较。 | 剪辑、已删词、缩短的停顿和原始媒体哈希。 |

用「导出」中的「JSON」会生成保存的项目。重新打开时还需要选择原始媒体。如果哈希不同，WordCut 会提示：「项目与所选媒体不匹配，请使用原始文件。」仅修改文件名或移动文件不会改变哈希。编辑内容或重新编码会改变文件字节。请使用原片，或者核对新文件的时间后重新导入逐词数组。对于版本 5 的多素材项目，一次选齐项目引用的原片即可，系统按内容匹配，选择顺序不限。版本 1 的项目仍可打开。`.wordcut.json` 可能包含已删台词，请当作私人文件保管。

逐词数组没有哈希。只要录音的时长和时间与数组匹配，它就能打开，所以需要你自己确认配对的是正确原片。内置 MP3 和数组使用同一条 30 秒时间轴，正是为了方便对照。

### 在全新的浏览器配置中测试

请新建一个浏览器配置，或使用无痕窗口，确保 `localStorage` 和 IndexedDB 为空。示例文件都是合成内容，不需要账号。

1. 打开应用，选择「导入」中的「项目 / JSON」。同时选择 `public/demo-en.mp3` 和 `src/demo-en.json`，点「打开项目」。确认时长为 30.0 秒且文稿正常显示。
2. 剪掉 **Well** 到 **start over.**，导出「JSON」，再刷新页面。浏览器存储可能恢复当前草稿。
3. 再次打开「导入」，用保存的 `.wordcut.json` 和仅改了文件名的同一 MP3 打开，确认剪辑恢复。然后用同一个项目搭配另一个音频文件，确认出现媒体哈希错误。
4. 用 `src/demo-en.json` 搭配匹配的媒体，或再次使用同一个 MP3 打开，确认没有哈希检查。这就是逐词数组路径。
5. 依次用上面的错误示例测试：倒序数组、结束时间超出录音、毫秒数值。确认每种都报错，再修正并确认同一文件可以打开。
6. 确认没有要求填写密钥。首次导入后保持此标签页打开，断网后用本地文件重复导入。刷新页面仍可能需要网络。
