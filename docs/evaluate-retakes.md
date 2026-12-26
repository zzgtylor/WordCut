# Measuring retake suggestions · 评估重录建议

Run `npm ci` once and then `npm run --silent eval:rough` for a JSON report from the real local retake detector. Run `node --import tsx --test tests/eval.test.ts` to exercise scoring, mocked suggestions, rejection, apply, undo and redo. Neither evaluation sends media or needs an API key.

These are two synthetic conversations contributed by [Flavio Martil](https://github.com/flaviomartil) in [#10](https://github.com/zzgtylor/WordCut/pull/10). They test a few editorial decisions and cannot estimate performance on recordings in general. [English words](../src/eval-en.json) · [Chinese words](../src/eval.json) · [Labels and scorer](../src/eval.ts)

| Source | Language | Proposals | Exact matches | False positives | Misses |
| --- | --- | ---: | ---: | ---: | ---: |
| Local retake detector | English | 2 | 2 | 0 | 0 |
| Local retake detector | Chinese | 2 | 2 | 0 | 0 |
| Scripted mock response | English | 5 | 2 | 3 | 0 |
| Scripted mock response | Chinese | 5 | 2 | 3 | 0 |

On these same examples the previous detector matched one English edit and neither Chinese edit. In v0.5.1 both Chinese suggestions and the English stutter have `reviewFirst: true`. Studio leaves them unchecked even when you select a group. The table counts suggestions. The user decides whether to cut.

The [Mandarin regression tests](../tests/retakeReview.test.ts) also cover 20 spoken cues, each timed as one phrase, two parts and separate characters. These 60 variations share their wording and labels. The tests check the exact interval, preservation of earlier facts, explicit confirmation and undo. They also check quotations, changes of speaker, negation and meaningful repetition. Separate cases cover mixed digits and Latin text and seven written forms of an interruption (`……`, `⋯⋯`, `⋯`, `。。。`, `...`, `．．．`, `——`). A repeated opening after one of these marks still requires individual review. If a timestamp contains both a correction and a fact, split or realign the transcript before trying to cut the correction alone.

A short false start can lead into the same opening across a pause of up to 750 ms. The pause must be unmodified and belong to the same speaker. Review the pause separately. A repeated opening may be deliberate, especially around quoted words, questions and numbers. When the detector recognizes an amount, date or identifier in a proposed cut, it requires individual approval. This also applies to model suggestions. Check the amounts you want to keep before applying a correction.

A match uses both inclusive, zero-based token boundaries exactly once. Partial overlaps, duplicate suggestions, extra words and any overlap with a protected reference count as false positives. Each unmatched cut is a miss. The English restart includes the discarded Friday take and the cue before the corrected spring take. The Chinese speaker changes the wording after the cue, so the date is kept. Both one-word stutters require a judgment call. Review edits in context.

The mock deliberately proposes deleting a question echoed by the next speaker, emphasis, and quoted speech. The editor filters the quote before selection. Tests uncheck the other two false positives and compare every retained token before and after applying the other two. The mock tests how suggestions are handled. No live model was evaluated. Reference labels only test the scorer and are excluded from the table. To compare another source, call `measure(source, language, proposals)` once per language, with the original token indices and a distinct source name.

## Local Mandarin audio

Three **synthesized** recordings exercised the path from audio to a saved edit and a downloaded WAV in Chrome on macOS. We used the Tingting voice at 180 words per minute, mono 16 kHz WAV, on-device transcription in Chinese and each of the Base and Tiny models. To repeat the check, record or synthesize these lines separately. Listen before approving each highlighted span. Reload the saved draft, export WAV, undo and export once more.

| Input | What to check |
| --- | --- |
| 周五下午，我们在西门见面。等等，让我重新说一遍。咱们在北门见面，记得带好材料。 | Approve only 等等，让我重新说一遍. Listen to 面 and 咱 on either side. Both locations should remain. If the second corrects the first, select the superseded words yourself. |
| 明天早上，本来打算，本来打算坐火车去北京。现在我决定改坐飞机。 | The separate short-repeat list offered the first 本来打算. Confirming it left one copy. |
| 明天早上，我们在车站见。请慢慢说。这件事非常非常重要。出发前不要忘记带钥匙。 | Neither model offered to cut 慢慢 or 非常非常. |

On the first recording, the estimated cut began during 面 with Base and ended during 咱 with Tiny. The new Base cut started at 2.64 s instead of 2.44 s. The Tiny cut ended at 5.42 s instead of 5.55 s. Both corrected boundaries landed in quiet audio. The four exports after undo matched the previous uncut renders byte for byte. Recognition errors remained, including 西门 transcribed as 新闻. These cases measure a few joins on synthetic speech. They cannot establish accuracy on human recordings.

Only new local Mandarin transcriptions can adjust the edges of an explicit restart cue. The [timing check](../src/restartTiming.ts) looks for at least 120 ms of quiet on every available channel and can reduce the proposed cut by up to 210 ms per edge. It skips downmixed previews, preserves imported timestamps and leaves the choice to you. Speech in noise, internal pauses and incorrect labels can still mislead it. Use **Fine trim** to adjust a join by ear.

## Public Mandarin conversations

[Guo et al. (EMNLP 2023)](https://aclanthology.org/2023.emnlp-main.241/) annotate spoken Mandarin for rewriting. We used the [CS2W transcripts at a fixed revision](https://github.com/guozishan/CS2W/tree/be6e0519b433cfa9d8388b23308f1380716254fd) to check which repeated strings the local detector finds. A contiguous run of label `2` is one reference span. These include repairs that a speaker might want to keep. The corpus has no WordCut cut decisions or acoustic boundaries.

| Split and detector | Reference spans | With an adjacent copy | Suggestions | Exact | Other copy | Unmatched suggestions | Missed spans |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Validation, before short repeats | 588 | 359 | 52 | 3 | 46 | 3 | 585 |
| Validation, v0.5.1 default | 588 | 359 | 88 | 34 | 46 | 8 | 554 |
| Validation, v0.5.1 with extra review | 588 | 359 | 264 | 168 | 55 | 41 | 420 |
| Test, before short repeats | 553 | 280 | 18 | 0 | 17 | 1 | 553 |
| Test, v0.5.1 default | 553 | 280 | 53 | 23 | 19 | 11 | 530 |
| Test, v0.5.1 with extra review | 553 | 280 | 208 | 144 | 22 | 42 | 409 |
| Validation, v0.6.0 default | 588 | 359 | 88 | 34 | 46 | 8 | 554 |
| Validation, v0.6.0 with extra review | 588 | 359 | 268 | 172 | 55 | 41 | 416 |
| Test, v0.6.0 default | 553 | 280 | 53 | 23 | 19 | 11 | 530 |
| Test, v0.6.0 with extra review | 553 | 280 | 209 | 145 | 22 | 42 | 408 |
| Validation, v0.6.1 with extra review | 588 | 359 | 271 | 175 | 55 | 41 | 413 |
| Test, v0.6.1 with extra review | 553 | 280 | 209 | 145 | 22 | 42 | 408 |
| Validation, v0.7.0 in development, with extra review | 588 | 359 | 281 | 184 | 56 | 41 | 404 |
| Test, v0.7.0 in development, with extra review | 553 | 280 | 216 | 150 | 22 | 44 | 403 |
| Validation, v0.7.0 with extra review, also across a pause | 588 | 359 | 304 | 204 | 56 | 44 | 384 |
| Test, v0.7.0 with extra review, also across a pause | 553 | 280 | 236 | 165 | 22 | 49 | 388 |
| Validation, v0.8.0 with extra review | 588 | 359 | 314 | 212 | 56 | 46 | 376 |
| Test, v0.8.0 with extra review | 553 | 280 | 240 | 169 | 22 | 49 | 384 |

**v0.8.0.** Extra review offers more interrupted openings and conservatively checks repeated phrases with separate timings. A sentence already completed before a similar opening is protected. All 314 validation and 240 test proposals need a decision. Against v0.7.0, exact matches increased by eight and four respectively. Unmatched proposals increased by two on validation and stayed at 49 on test. These are reruns of previously seen text with simulated timing. They measure neither listener preference nor performance on unseen audio.

**v0.7.0, repeats across a pause.** The optional pass now also compares two identical takes separated by a comma, a few hesitations such as 嗯, or a quiet pause of up to 0.75 seconds. A single syllable on both sides of a silence is not offered. We developed this on training and validation text. It added 20 exact and 3 unmatched suggestions on validation. The test split was run once with the finished rule and gained 15 exact and 5 unmatched suggestions. Default counts were unchanged. The corpus has no real pauses, so the silence rule is covered only by [handwritten tests](../tests/moreRepeats.test.ts). We also measured suggestions for changed openings, where the speaker restarts with different words. About 12% were correct, so they were left out.

**v0.7.0, longer phrases, Node.js 26.15.1.** Any negation or number used to block the optional pass, even inside a longer phrase where both takes read the same. In the training split 300 of the 336 unproposed adjacent pairs were labeled. The pass can now offer identical phrases of three or more characters that contain a negation, plus a few words such as 一些 and 最近. Real numbers such as 第一名 and 星期一, counted repeats such as 一个一个, and short emphatic forms such as 没有没有 still stay out. On the training split this added 43 exact and 8 unmatched suggestions. The test split gained five exact and two unmatched suggestions. It was run twice: a review after the first run found that numbers ending in 一 were being offered, and the rule was tightened. Earlier versions also reused that split, so it is not independent evidence. Default counts were unchanged, and default proposals were identical to v0.6.1 across 60,000 generated transcripts.

**v0.6.1, Node.js 26.15.1.** Rerunning v0.6.0 on this runtime reproduced both splits. The optional pass now considers repeated function words in context (他｜被｜被｜选中了) and a separately timed pronoun before a joined restart (我｜我当时还在北京). The latter can only offer the isolated pronoun and is covered by [handwritten tests](../tests/moreRepeats.test.ts), not the character-timed scorer. After development on training and validation examples, validation gained three exact matches; the test split showed no aggregate improvement. Default counts were unchanged. All proposals on these splits still required individual confirmation.

The [baseline](https://github.com/zzgtylor/WordCut/commit/d3b7e5d81e396674cf56f4b5123ad7116d5513d5) is a development build immediately before the short repeat rule. We used training and validation data for development and then fetched the test split to measure the default rule. Its low aggregate match count prompted an extra review option. We developed that pass with training and validation text and handwritten cases before rerunning the same test split. Both results use the same transcripts. An independent replication still needs new data.

In v0.6.0 the optional pass also checks repeated subjects and interrupted openings. We reran the same splits. This added four exact matches on validation and one on test. All 209 test proposals still require a choice. The separate [Mandarin correction rules](../src/mandarinRepairs.ts) recognize selected explicit cues and compatible replacements, for example “我们下周三上线，不对，是下周五上线”. Check which fact is kept. When a whole phrase shares a timestamp, align it first. More open-ended corrections can still be missed.

In v0.5.1 the 280 test spans next to an identical copy include all 23 exact default matches and all 144 exact matches with extra review. **136 adjacent repeats still lack an exact match.** Extra review adds 155 suggestions. Of those, 121 match exactly, three point to the other copy and 31 are unmatched. Each row counts all suggestions in that configuration. Each reference can match once. We score the initial interval even when you can choose another take. An adjacent copy may sound different, so we leave the original reference missed. Unmatched suggestions include partial overlaps.

In **AI Rough Cut**, choose **Check more short repeats** when the editor finds additional Mandarin pairs. It looks for short, adjacent openings at separate word timestamps. Both takes need clear boundaries. Only checked takes in this separate view are applied. Going back clears extra checks and restores your ordinary selection.

The extra pass can recognize a restarted word such as “经 | 经 | 济方面” when the two copies of 经 have separate timestamps. It checks that the rest of the word stays intact and skips common deliberate repetitions such as “读读书”. This check depends on the platform’s Chinese word segmentation. The rows up to v0.6.0 use Node.js 24.18.1 and the later ones Node.js 26.15.1. Another browser may show different suggestions. If the platform cannot confirm a boundary, fewer suggestions are offered. Conflicting model cuts on both adjacent syllables are blocked independently of that check.

To reproduce with your own local copy of the dataset, run the [scorer](../scripts/eval-spoken.mjs) from the WordCut checkout.

```sh
node --import tsx scripts/eval-spoken.mjs < /path/to/CS2W/data/val.jsonl
node --import tsx scripts/eval-spoken.mjs < /path/to/CS2W/data/test.jsonl
node --import tsx scripts/eval-spoken.mjs --more-chinese < /path/to/CS2W/data/val.jsonl
node --import tsx scripts/eval-spoken.mjs --more-chinese < /path/to/CS2W/data/test.jsonl
```

Only the transcript enters detection. Each Unicode code point gets 0.25 seconds and the same speaker. Rows with whitespace or unequal character and label counts are skipped. We used 724 of 724 validation rows and 723 of 724 test rows. The script prints aggregate counts and does not copy the dataset. These results cannot measure speech recognition, the quality of a join, or the rate of accidental cuts in actual recordings.

## 中文

v0.8.0 额外补查在同一批验证文本和测试文本上分别精确命中 212 和 169 处，比 v0.7.0 多 8 和 4 处。测试集 240 条建议全部需要人工确认。还有 384 处未精确匹配，其中一些是值得保留的自然重复。语料用每个字符 0.25 秒模拟时间，不能据此判断真实剪口的听感。

执行 `npm run --silent eval:rough` 可以离线评估本地重复检测。表中按语言和来源分别列出提议数、精确命中、误报和漏检。每个标注只能命中一次，首尾都要一致。少剪、多剪、重复提议或波及保留内容都算误报。

同一组样例里，旧版英文命中 1/2，中文命中 0/2。v0.5.1 两种语言都命中 2/2。中文两处和英文口吃都默认不勾选，全选也会跳过。另有 20 句中文重录提示，按整句、两段、逐字三种时间戳做 60 次回归检查。这些变体来自同一组句子。另有测试覆盖数字、中英文混写和七种中断标点。带有这些标点的重复开头仍需逐条确认。提示与事实共用一个时间戳时，请先校准边界。

同一人停顿不超过 750 毫秒后重新开口，编辑器可以跨过未剪过的短停顿检查重复开头，停顿本身保留。系统识别到拟剪内容包含金额、日期或编号时，会要求逐条确认，模型建议也遵循这一规则。口述数字有多种表达方式，应用前请试听并核对要保留的内容。

英文样例中说话人把 Friday 改为 spring，标注包含第一次说错的内容和重录提示。中文样例后一句没有重复日期，因此保留日期，仅把重录提示标为可剪。两处单字口吃均留给用户判断。模拟模型的三处误报是刻意构造的测试输入，分别覆盖换人复述、强调和引用。编辑器先过滤引用，测试再取消勾选另外两项，核对保留内容，再执行整批撤销和重做。没有调用在线模型。只有两段合成对话，结果不能代表真实录音的总体准确率。

### 试听中文剪口

用三段[合成普通话](#local-mandarin-audio)分别跑过 Base 和 Tiny 本地转写。示例里的「面」和「咱」曾被截短，校准后两处剪口都落在静音内。两种模型都只提示剪掉「等等，让我重新说一遍」，保留前后两处地点。要把「西门」改成「北门」，仍要试听并选中说错的那句话。识别也会把「西门」听成「新闻」。

只有新做的中文本地转写会检查重录提示两侧的声音。每个声道都至少有 120 毫秒连续静音、两旁有明显声音时，才可能缩小建议移除的范围。每侧最多调整 210 毫秒。已经混成单声道的预览会跳过这一步。导入的文稿和已经保存的剪口保持原时间。噪声、词内停顿和转写错误仍会影响判断，请先试听，必要时打开「剪口微调」。

### 公开普通话对话

上表还对照了 [CS2W 公开语料](https://github.com/guozishan/CS2W/tree/be6e0519b433cfa9d8388b23308f1380716254fd)。开发阶段使用训练集和验证集，确定规则后再取独立测试集。输入只有文字，按单一说话人、每个字符 0.25 秒模拟时间。连续的 `2` 标注算一处，包含重复和自我修正，不能直接当成应删除的音频。含空白或字数和标注长度不一致的记录会跳过。验证集用到 724 条，测试集用到 723 条，跳过 1 条。

测试集共 553 处标注，其中 280 处紧邻相同文字。默认模式精确命中 23 处。看到这个结果后，我们用训练集、验证集和手写样例开发了补查功能，再用同一测试集复测。v0.5.1 加上补查后共精确命中 144 处，仍有 136 处相邻重复没能精确命中。另有 22 条建议指向另一遍，42 条未匹配，均不计为精确命中。两次结果来自同一批文字，尚需用新数据复验。

在「AI Rough Cut · 一键智能粗剪」里，如果出现「补查短重复」，可以打开独立列表试听。两遍都要有明确的时间边界。切换要剪的一遍后请重新确认。v0.6.0 新增部分主语重复、未说完的开头和明确的更正提示。复测同一批文字，补查后的验证集精确命中从 168 增至 172，测试集从 144 增至 145，仍漏掉 408 处。测试集 209 条建议都需要单独勾选。补查仅应用当前列表里的选择，返回常规粗剪会清空补查勾选并保留原选择。v0.7.0 还会比较被逗号、「嗯」等语气词或 0.75 秒以内停顿隔开的相同重复，补查后的验证集精确命中增至 204，测试集增至 165，仍漏掉 388 处，未匹配的建议为 49 条。规则定稿后测试集只跑了一次。说话人换了说法的改口，实测只有约 12% 正确，因此没有加入。此评估不衡量真实录音的转写准确率或剪口听感。

例如“经｜经｜济方面”中的两个“经”都有独立时间戳时，补查会检查剪掉一个字后“经济”是否完整。“读读书”这类正常叠词会跳过。表格里 v0.6.0 及更早的结果使用 Node.js 24.18.1，之后的使用 Node.js 26.15.1，浏览器的中文分词结果可能不同。即使浏览器无法判断词界，也会阻止模型建议同时剪掉这两个相邻的字。

**v0.6.1（Node.js 26.15.1）**：在同一环境复测 v0.6.0，结果与表格一致。补查结合后文识别“他｜被｜被｜选中了”一类重复。遇到“我｜我当时还在北京”，只提示试听单独的第一个“我”，不剪后面共用时间戳的整句。后者由手写样例验证，逐字计时的语料不能衡量这种情况。补查在验证集多命中 3 处，测试集仍为 145/553，未匹配建议仍为 42 条；默认模式的统计没有变化。

**v0.7.0，较长短语（Node.js 26.15.1）**：补查以前遇到否定词或数字就停止，现在可以提示三个字以上、两遍完全相同的短语，例如「我不知道｜我不知道」，也包括「一些」「最近」等词。真实数字、「一个一个」和「没有没有」仍不提示。验证集精确命中从 175 增至 184，未匹配保持 41 条；测试集从 145 增至 150，未匹配从 42 增至 44。测试集运行了两次：第一次之后的复查发现「第一名」「星期一」这类数字也会被提示，因此收紧了规则。这批文字此前也多次使用，不算独立证据。默认建议在 6 万份随机文稿上与 v0.6.1 完全一致。每条建议仍需单独确认。
