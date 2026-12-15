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

The [Mandarin regression tests](../tests/retakeReview.test.ts) also cover 12 spoken cues, each timed as one phrase, two parts and separate characters. These 36 variations share their wording and labels. The tests check the exact interval, preservation of earlier facts, explicit confirmation and undo. They also check quotations, changes of speaker, negation and meaningful repetition. Separate cases cover mixed digits and Latin text and seven written forms of an interruption (`……`, `⋯⋯`, `⋯`, `。。。`, `...`, `．．．`, `——`). A repeated opening after one of these marks still requires individual review. If a timestamp contains both a correction and a fact, split or realign the transcript before trying to cut the correction alone.

A match uses both inclusive, zero-based token boundaries exactly once. Partial overlaps, duplicate suggestions, extra words and any overlap with a protected reference count as false positives. Each unmatched cut is a miss. The English restart includes the discarded Friday take and the cue before the corrected spring take. The Chinese speaker changes the wording after the cue, so the date is kept. Both one-word stutters require a judgment call. Review edits in context.

The mock deliberately proposes deleting a question echoed by the next speaker, emphasis, and quoted speech. The editor filters the quote before selection. Tests uncheck the other two false positives and compare every retained token before and after applying the other two. The mock tests how suggestions are handled. No live model was evaluated. Reference labels only test the scorer and are excluded from the table. To compare another source, call `measure(source, language, proposals)` once per language, with the original token indices and a distinct source name.

## 中文

执行 `npm run --silent eval:rough` 可以离线评估本地重复检测。表中按语言和来源分别列出提议数、精确命中、误报和漏检。每个标注只能命中一次，首尾都要一致。少剪、多剪、重复提议或波及保留内容都算误报。

同一组样例里，旧版英文命中 1/2，中文命中 0/2。v0.5.1 两种语言都命中 2/2。中文两处和英文口吃都默认不勾选，全选也会跳过。另有 12 句中文重录提示，按整句、两段、逐字三种时间戳做 36 次回归检查。这些变体来自相同的句子，不能当作 36 位用户或 36 份独立录音。另有测试覆盖数字、中英文混写和七种中断标点。带有这些标点的重复开头仍需逐条确认。提示与事实共用一个时间戳时，请先校准边界。

英文样例中说话人把 Friday 改为 spring，标注包含第一次说错的内容和重录提示。中文样例后一句没有重复日期，因此保留日期，仅把重录提示标为可剪。两处单字口吃均留给用户判断。模拟模型的三处误报是刻意构造的测试输入，分别覆盖换人复述、强调和引用。编辑器先过滤引用，测试再取消勾选另外两项，核对保留内容，再执行整批撤销和重做。没有调用在线模型。只有两段合成对话，结果不能代表真实录音的总体准确率。
