# Cut a recording in Microsoft Word

[Open WordCut](https://wordcut-studio-an7.pages.dev/) · [Backup site](https://zzgtylor.github.io/WordCut/) · [中文](#中文)

Give a reviewer a transcript while you keep the original video, recording and project on your computer. The reviewer only needs the Word document. You decide which changes reach the timeline.

## Try a prepared revision

Download the [audio examples](https://github.com/zzgtylor/WordCut/releases/download/v0.9.0/wordcut-word-demo-0.9.0.zip) or the [video example](https://github.com/zzgtylor/WordCut/releases/download/v0.9.0/wordcut-word-video-0.9.0.zip). Extract the ZIP. Start with the matching unedited demo for audio. For video, open `before.mp4` and `words.json` together. Go straight to **Edit in Word → Import edits** and choose `02-tracked.docx`. Listen before you apply. The included result shows the same edit.

## Try a 30-second edit

1. Open the English demo in WordCut. Select **Edit in Word → Download .docx**. Leave this project open or save a project ZIP so you can return to this exact edit.
2. Open the document in Word. Leave **Review → Track Changes** on. In Sam's first answer, delete **Wait, let me start over.** Leave the numbered heading and the codes above and below the transcript intact. Save as a Word document.
3. In the same project, choose **Edit in Word → Import edits** or drop the saved document into the Word dialog. The preview shows **00:30.0 → 00:27.6**. Turn off **Auto-tighten pauses** to compare with **00:28.3**. Choose **Before** and **After** to listen around the join. **Play edit** plays the proposed sequence.
4. Choose **Apply edits**. You can undo the entire import in one step. Export a WAV, MP3 or captions. With a video project you can also render an MP4. Your source files stay intact.

![WordCut review of a tracked deletion saved in Microsoft Word. Five timed words are marked for removal, with before and after listening controls.](./word-review.png)

## Listen to the pause

The transcript and Word use the same rule. Between two kept words by the same speaker, WordCut checks the remaining labeled pauses next to the deletion. If they add up to more than 0.8 seconds, it keeps 0.3 seconds per eligible pause. For example, a 1.19-second pause becomes 0.30 seconds, saving 0.89 seconds. A second, unrelated pause stays where it was.

The switch starts on in a new editor session. Use **All pauses → Pause settings** to change the threshold and time kept. These settings apply to future cuts and full cleanup. In Word review, the switch compares just this import and appears only when it changes the result. **Reset** under **All pauses** restores all shortened pauses in the project. Use **Undo** for the last edit alone.

WordCut checks the audio on every available channel. It leaves the timing alone around protected or uncertain words, at the start or end, across speakers, source joins or moved paragraphs, and if the gap has audible activity or cannot be read reliably. It respects explicit edits to pauses. Listen at the join, especially with imperfect word timestamps. Clip moves, waveform edits and caption corrections do not trigger this check.

## What each change does

| In the document | In the editor |
| --- | --- |
| Delete complete timed words or a numbered paragraph | Cut the corresponding picture and sound. Pauses that need listening stay available for review. |
| Move a whole paragraph together with its numbered heading | Play the associated source clips in their new order. The printed times describe the exported draft. |
| Correct a spelling, a split name across adjacent words, or part of a timed word | Update the text and captions. The recorded voice stays the same. If part of a shared timestamp was deleted, use **Align words** to split timing before cutting audio. |
| Highlight text in yellow | Use **Export highlights** for a separate selection of clips. |
| Add a comment | Use **Save notes** for a text file with times on the edited sequence. |

Save notes and highlights from the review window before applying. They remain in the document. Check the confirmation box if the proposed cuts remove more than half the duration. Choose **Cancel** to keep editing the document.

## Keep the time references

- Start with a copy exported from your current project. WordCut checks the source recording, word timings, text and sequence. A document from an older cut, even with the same title, can be refused. Reopen the matching backup or download a fresh copy and repeat your edits.
- A recording transcribed with word timestamps can be cut word by word. With SRT or WebVTT, each subtitle cue may be a single timed unit. Delete the whole cue for a media cut. For finer control, start with a [timed transcript](./import-word-json.md) or transcribe locally.
- Keep revisions for repeated words. If Word has already accepted all changes, two identical takes may be impossible to distinguish. Redo that deletion on a fresh copy with tracking enabled. Keep a little context around every cut and audition it.
- New sentences have no recorded sound. To add speech, import the additional recording into the editor, then export another document. Keep the paragraph labels intact. Avoid tables, fields, embedded objects, password protection and macros. Use .docx up to 24 MiB with a main document XML up to 16 MiB.
- The exported file contains the retained text, speaker labels, timings and a matching code. It excludes the media and previously cut words. Editing in Word may add author names, deleted passages, comments and revision history. Choose a local save location if the transcript is confidential. Share only with people authorized to see it. A project ZIP may contain the original media and every outtake.

## 中文

下载[中英文音频示例](https://github.com/zzgtylor/WordCut/releases/download/v0.9.0/wordcut-word-demo-0.9.0.zip)或[视频示例](https://github.com/zzgtylor/WordCut/releases/download/v0.9.0/wordcut-word-video-0.9.0.zip)并解压。音频请打开相应语言的未剪辑示例，视频请一起导入 `before.mp4` 和 `words.json`。直接点「用 Word 剪辑 → 导入修改稿」，选择 `02-tracked.docx`。先试听，再应用。压缩包里也有剪后的文件供对照。

删词时，WordCut 在本机检查同一位说话人前后两个保留词之间、紧邻本次删除的已标记停顿。默认合计超过 0.8 秒时，每处保留 0.3 秒。例如 1.19 秒的停顿缩到 0.30 秒，节省 0.89 秒。远处的停顿保持原样。

新开编辑器默认启用。可在「全篇停顿 → 停顿设置」调整阈值和保留时间。参数用于接下来的删词和全篇缩短。Word 预览只在可以缩短时显示开关，切换只影响本次导入。「全篇停顿 → 还原」会还原全部缩短的停顿。只想还原本次编辑，请点撤销。

首尾、换人、跨素材、重排段落、手动修过的停顿和受保护或存疑的片段会保留原节奏。检查各声道时发现声音或读取不可靠，也会保留。移动片段、波形编辑和单纯改字不会触发优化。时间标注本身有误时，请重点试听剪口。

审稿人只需拿到 Word 文稿。原片和工程由剪辑者保管，导回后可以先听再决定。

1. 打开英文示例，选 **用 Word 剪辑 → 下载 .docx**。保留当前工程，或先导出工程 ZIP 作为备份。
2. 在 Word 的「审阅」里保持「修订」打开。删去 Sam 说的 **Wait, let me start over.**，保留段落编号和文稿首尾的校验码，保存为 .docx。
3. 回到同一工程，选 **用 Word 剪辑 → 导入修改稿**，或把文件拖入这个窗口。预览会从 **00:30.0** 变为 **00:27.6**。关闭「删词时优化停顿」，可以对比保留原停顿的 **00:28.3** 版本。点击「修改前」「修改后」对听剪口，再选「试听剪辑」连起来听。
4. 点「应用剪辑」后，整次导入可以一步撤销。剪掉超过一半的时长需要再次确认。最后从「导出」保存音视频或字幕。

删除完整带时间的词句会剪掉相应的声音和画面。改错字只改文稿和字幕。整段连编号一起移动会调整播放顺序。标黄用于导出摘录，批注会定位到剪辑后的时间。应用前请在预览窗口单独导出标黄片段、保存批注。

SRT 和 WebVTT（或未拆分的中文多字词）往往多个字共用一个时间段，只删其中几个字只会改字幕、保留原声；预览界面会单独标明「共用时间段（原声未剪）」，并可直接点「逐字对齐」拆开时间后再精剪声音。开启修订记录时，连续删词后紧跟改字、或含句末标点的跨字人名更正都能区分剪声与仅改字幕。新写的句子没有原声，需要另录并在编辑器中添加素材。

如果提示无法对齐，请回到导出时的工程，重新下载文稿，保留修订记录再改。特别是连续说了两次相同的话，接受全部修订后可能无法判断删的是哪一遍。不要改动编号或时间标签。文件上限 24 MiB，正文 XML 上限 16 MiB。

文稿不含原片和导出前已经剪掉的词。Word 保存的文件可能包含修订前的文字、批注和作者姓名。处理保密内容时，请选择本地保存，分享前检查修订记录和文件属性。工程 ZIP 可能包含全部原片。
