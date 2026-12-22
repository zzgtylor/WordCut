# Local transcription and speaker evaluation

[中文](#中文)

These are small tests on public Mandarin recordings. They find failures and compare builds. They do not predict the result for your microphone, accent or room.

## Recordings

| Set                                             | Source                                                                                                                                       | Used here                                                                |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Read sentences                                  | [FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/cmn_hans_cn) test split, CC BY 4.0 | 90 sentences, 999 s                                                      |
| Meetings, development                           | [AISHELL-4](https://huggingface.co/datasets/AISHELL/AISHELL-4) test split, CC BY-SA 4.0                                                      | First five minutes of L_R004S01C01, M_R003S02C01 and S_R003S01C01, 841 s |
| Meetings, not used while developing recognition | Same                                                                                                                                         | First five minutes of L_R003S01C02, M_R003S05C01 and S_R004S01C01, 856 s |

The meetings are hard on purpose. One channel of a table microphone records five to seven people who are far away and talk over each other. The recordings are not included in this repository.

## Transcription

Character error rate counts wrong, missing and added characters against the reference, so lower is better. The same number written as digits or characters counts as equal. The range in brackets is a 95% bootstrap interval over clips. With three meetings it is wide. A recording that fails counts as 100%.

| Set and build                    | Model      |  Failed | Character error rate |
| -------------------------------- | ---------- | ------: | -------------------: |
| Read, before                     | Tiny       | 1 of 90 |   34.3% [30.6, 38.1] |
| Read, before                     | Base       | 2 of 90 |   19.0% [16.1, 22.5] |
| Read, unreleased                 | Base       | 0 of 90 |   16.9% [14.7, 19.3] |
| Read, unreleased                 | SenseVoice | 0 of 90 |      3.6% [2.6, 4.8] |
| Development meetings, before     | Base       |  2 of 3 |  74.2% [29.8, 100.0] |
| Development meetings, unreleased | Base       |  0 of 3 |   45.4% [28.3, 60.1] |
| Development meetings, unreleased | SenseVoice |  0 of 3 |    12.1% [7.6, 16.4] |
| Other meetings, unreleased       | Base       |  0 of 3 |   51.5% [42.9, 64.7] |
| Other meetings, unreleased       | SenseVoice |  0 of 3 |    10.3% [6.1, 13.0] |

Use SenseVoice for Mandarin. With Base, about half the characters in a distant meeting are wrong or missing. SenseVoice still gets about one in ten wrong there, and names and rare words are the most likely. Of the 27 longer numbers in the read sentences SenseVoice got 25 right, Base 23. Check numbers and names before you cut. These sets have no English, Cantonese, Japanese or Korean. On one short English sample SenseVoice and Base made the same number of mistakes.

The previous build read a difficult 22-second passage again in two halves. If either half also failed, the whole job stopped. It was not run on the other meetings. Applying its rule to their decoding logs would have stopped two of the three.

The unreleased build keeps what it can read and marks the gap for listening. The marks survive a canceled and resumed job. It also raises quiet speech, retries at the original volume, reads voiced gaps again and rejects word times after the end of the audio. A small voice detector, [Silero VAD](https://huggingface.co/onnx-community/silero-vad/tree/e71cae966052b992a7eca6b17738916ce0eca4ec), marks shorter passages that have voice but no words. In our test with added white noise it found at least 99% of passages of 1 to 5 seconds, even with noise as loud as the voice, and gave no false alarm in 72 pauses with noise alone. Voices in the background count as voice. This test found one read sentence that disappeared without a warning. The meetings were measured with the voice detector. The Base result for read sentences is from just before it was added, because these sentences have almost no gaps for it to mark.

The rows marked “before” ran in the browser. The unreleased rows ran the same recognition code and model files in Node.js 26.15.1 with the native ONNX Runtime. Results can differ slightly between the two.

### Words to check

SenseVoice reports how sure it is of each character. WordCut underlines words below 80%. The threshold was chosen on the read sentences and the development meetings, then checked on the other three.

| Set                  | Words marked | Marked words that are wrong | Wrong words that are marked | Wrong among unmarked words | Wrong overall |
| -------------------- | -----------: | --------------------------: | --------------------------: | -------------------------: | ------------: |
| Read sentences       |         4.4% |                         32% |                         47% |                       1.7% |          3.0% |
| Development meetings |         9.0% |                         41% |                         61% |                       2.6% |          6.1% |
| Other meetings       |         9.1% |                         39% |                         67% |                       1.9% |          5.3% |

Wrong here means a replaced or added character. A mark is a hint. More than half of the marked words are right, and a third to a half of the mistakes have no mark. Missing words cannot be marked this way. Whisper has no such marks.

### Speed

One 60-second meeting clip in Chromium on an Apple M5 with 16 GB of memory, CPU mode, with other apps open. Times include loading the cached model.

| Model      | Time | Per second of audio |
| ---------- | ---: | ------------------: |
| SenseVoice | 26 s |               0.4 s |
| Base       | 60 s |               1.0 s |

Base reads a difficult passage several times, so its time depends on the recording. It took 34 s for another clip on an idle computer. An older laptop or a phone can be much slower. Try the first 60 seconds before a long recording.

## Speakers

Each passage goes through a 7 MB [WeSpeaker](https://huggingface.co/onnx-community/wespeaker-voxceleb-resnet34-LM/tree/6a61a1833ff2583aabeba044f5c8221f00b67ceb) voice model on the device. Similar voices are grouped. The number of people was set to **Auto**, and the passages in the table came from the unreleased Base transcripts above.

The table shows how much of the time with one active voice was given to the right person. Speech that was never transcribed counts as wrong.

| Meeting                                   | Pitch and timbre, before | Voice model | Transcribed |
| ----------------------------------------- | -----------------------: | ----------: | ----------: |
| L_R004S01C01                              |                    76.6% |       90.4% |       96.7% |
| M_R003S02C01                              |                    87.7% |       86.0% |       92.1% |
| S_R003S01C01                              |                    56.8% |       94.8% |       97.3% |
| L_R003S01C02                              |                    47.4% |       83.0% |       86.2% |
| M_R003S05C01, not used to choose settings |                    66.6% |       70.3% |       70.3% |
| S_R004S01C01, not used to choose settings |                    85.2% |       88.6% |       91.9% |
| **Average**                               |                **70.0%** |   **85.5%** |   **89.1%** |

The voice model can only label passages that have a transcript, so the last column is its upper limit. Within those passages the average rose from 79.2% to 96.1%. One meeting, M_R003S02C01, got slightly worse.

The similarity threshold was chosen on the first four meetings. Only the last two are an independent check, and their gain is small. In these excerpts one or two people do most of the talking, so the old method could score well by finding only two groups. **Auto** found two to six groups. Some were small extra groups, so check the list and merge people if needed. Overlapping speech stays locked and keeps its label.

With SenseVoice transcripts the voice model gave 96.2% to 98.9% of the transcribed time to the right person, 97.8% on average, and found two or three groups. The word times of SenseVoice end where the voice ends, so pauses inside a turn have no label. The transcribed share is therefore lower, 76.7%, and the total of 75.0% cannot be compared with the table.

## Background voices

A local model writes down everyone it can understand, also a television or people nearby. The volume of a passage and its voice can tell them apart. **Check much quieter passages** lists passages that are at least 8 dB quieter than the clear speech, in a voice that does not match any of the main ones. If a project has several recordings, each is compared with its own volume. Nothing is removed until you choose.

It was tested on scenes mixed from [LibriSpeech](https://www.openslr.org/12) dev-clean, CC BY 4.0. One person speaks near the microphone. Other voices come from the same room with reverberation, or from a television with a narrow frequency range. The rules were chosen on scenes with 20 of the speakers. The table shows 12 scenes with the other 20. The words come from SenseVoice.

| Background voices below the speaker | Background words transcribed |  Listed | Speaker words listed by mistake |
| ----------------------------------- | ---------------------------: | ------: | ------------------------------: |
| 6 dB                                |                          143 |     56% |                        5 of 417 |
| 10 dB                               |                           90 |     92% |                        1 of 260 |
| 14 dB                               |                           40 |     95% |                        0 of 387 |
| 20 dB                               |                           47 |     96% |                        0 of 282 |
| 26 dB                               |                           64 |     81% |                        0 of 498 |
| **All**                             |                      **384** | **78%** |                   **6 of 1844** |

Four more scenes had a guest instead of a background voice. Where the guest was as loud as the host or 4 dB quieter, nothing was listed. Where the guest was 8 dB quieter, 35 of 210 words were listed. Listen before removing anything if a guest sits far from the microphone. In the three meetings that were not used while developing, 2.1 s of 881 s were listed by mistake.

A voice that is about as loud as the speaker is not listed. A voice that talks at the same time as the speaker cannot be separated, and its words can still replace the speaker’s. These scenes are mixed on a computer and in English. Real rooms were only tested for mistakes, with the Mandarin meetings.

## Cuts inside a sentence

People speak without pauses inside a sentence, so a cut there can damage the next word or leave a bit of the removed one. In Review cuts, **Let the speech model find clearer edges** moves the edges of such a cut by up to 100 ms and compares how clearly SenseVoice hears the words that stay. It makes a suggestion only for a clear gain.

SenseVoice cannot be the judge of its own suggestions. The table uses Whisper Base instead. It compares how likely the kept words are in the sound before and after the change, as a difference of log-likelihoods. Zero means no difference, and more than zero means the words became clearer. Each cut removes one to four characters, or one to three English words, from the middle of a phrase.

| Recordings                                        | Cuts | Changed | Clearer | Less clear |      Average gain |
| ------------------------------------------------- | ---: | ------: | ------: | ---------: | ----------------: |
| FLEURS Mandarin, not used to choose the limit     |  136 |      41 |      28 |          9 | 2.11 [1.05, 3.20] |
| LibriSpeech English, not used to choose the limit |  246 |      77 |      56 |         19 | 1.95 [1.26, 2.67] |

About one suggestion in four made the words less clear to Whisper, so listen to each one. The Mandarin half was measured once before with a lower limit. It then changed 69 cuts, 45 clearer and 20 less clear. The limit was raised after looking at the other half only. A plain transcription by Whisper Base was no better after the changes than before, at that earlier limit. Cantonese, Japanese and Korean were not tested. Nobody has compared the cuts by ear.

For cuts between whole clauses there is little to gain. SenseVoice misread a word next to 1 of 39 such cuts, but next to 51 of the 136 Mandarin cuts inside a phrase. Part of the second number comes from sentences that no longer make sense. Where you can, cut at a pause.

## Reproduce

Put `test.tsv` and the extracted `test/` folder of FLEURS in `<folder>/fleurs/` and `<folder>/fleurs/x/`. Put 16 kHz mono WAV files and their TextGrid files from AISHELL-4 in `<folder>/meet/`. FFmpeg must be installed.

```sh
node --import tsx scripts/eval-asr.ts prepare <folder>
node --import tsx scripts/eval-asr.ts serve <folder>
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://127.0.0.1:5173/scripts/eval-asr.html?model=base&label=my-test` and press **Start**. The page runs the app's own code and sends results only to the local server. Then score them.

```sh
node --import tsx scripts/eval-asr.ts score <folder>
```

## 中文

这是在公开普通话录音上做的小规模测试，用来发现故障和比较版本，不能代表你的麦克风、口音或环境。朗读部分用 FLEURS 的 90 句，会议部分用 AISHELL-4 的 6 场录音，各取前五分钟。会议由桌面麦克风远距离收音，5 到 7 人参加，常有抢话，难度很高。

错误率按字计算，包括错字、漏字和多字，越低越好。整段失败按 100% 计。

| 测试                    | 模型       |            旧版 |      未发布版本 |
| ----------------------- | ---------- | --------------: | --------------: |
| 朗读 90 句              | Base       | 19.0%，2 句失败 | 16.9%，0 句失败 |
| 朗读 90 句              | SenseVoice |        无此选项 |  3.6%，0 句失败 |
| 开发用会议 3 场         | Base       | 74.2%，2 场失败 | 45.4%，0 场失败 |
| 开发用会议 3 场         | SenseVoice |        无此选项 | 12.1%，0 场失败 |
| 开发时未使用的会议 3 场 | Base       |            未测 | 51.5%，0 场失败 |
| 开发时未使用的会议 3 场 | SenseVoice |        无此选项 | 10.3%，0 场失败 |

中文录音请用 SenseVoice。用 Base 识别远距离会议，约有一半的字出错或遗漏。SenseVoice 仍会错约十分之一，人名和生僻词最容易错。朗读句子里的 27 个较长数字，SenseVoice 认对 25 个，Base 认对 23 个，剪辑前请核对人名和数字。这些录音里没有英语、粤语、日语和韩语。在一段很短的英语样本上，两个模型错得一样多。旧版在浏览器里测，新版用相同的识别代码和模型文件在 Node.js 里测，两种环境的结果可能略有差别。

SenseVoice 会给出每个字的把握程度，低于 80% 的字词会加波浪线。这个界线用朗读句子和开发用会议选定，再用另外三场会议检验。在那三场会议里，9.1% 的字词被标出，其中 39% 确实有错，67% 的错字能被标到。没标出的字词错误率为 1.9%，全部字词为 5.3%。朗读句子里标出 4.4%，能找到 47% 的错字。这里只算错字和多字，漏掉的字无法这样标出。标记只是提示，没有标记不代表一定正确。Whisper 没有这种标记。

同一段 60 秒会议录音，在开着其他应用的 Apple M5、16 GB 内存电脑上用浏览器 CPU 模式识别，SenseVoice 用 26 秒，Base 用 60 秒。Base 遇到难听清的片段会重读，耗时随录音变化，另一段录音在空闲电脑上用了 34 秒。旧电脑和手机可能慢得多，长录音请先试前 60 秒。

说话人识别改用约 7 MB 的本机声纹模型，人数设为自动。把所有单人发言时间都算上，归对人的比例六场会议平均从 70.0% 升到 85.5%，其中 M_R003S02C01 一场略降。没转写出来的发言无法区分，按错误计，所以上限是 89.1%。只看已转写的部分，平均从 79.2% 升到 96.1%。相似度阈值参考了其中四场，只有另外两场算独立检验，提升较小，分别是 66.6% 到 70.3%、85.2% 到 88.6%。自动模式有时会多分出几个很小的组，请核对后合并。多人同时说话的片段仍会锁定。

改用 SenseVoice 的文稿后，已转写部分平均有 97.8% 归对人。它的词尾时间贴着人声，句中停顿不带说话人标签，因此已转写时间的占比较低，为 76.7%，不能和上表的总比例直接比较。

另有一个很小的人声检测模型，会标出有人声却没有文字的位置。加入白噪声测试时，即使噪声和人声一样响，1 到 5 秒的片段也能找到 99% 以上，72 段只有噪声的停顿没有误报。背景里的说话声也会算作人声。

本地模型会把听得懂的人声都写进文稿，包括电视声和旁人说话。「检查明显更轻的话」会列出比主讲人至少轻 8 分贝、声音又和主讲人对不上的段落，由你决定是否去掉。工程里有多段录音时，每段只和自己的音量比较。测试用 LibriSpeech 英语朗读混成的场景：一人离麦克风近，其他人声来自同一房间或电视。规则用其中 20 位说话人选定，再用另外 20 位的 12 个场景检验。背景人声被写成的 384 个词里找出 78%，主讲人的 1844 个词误列 6 个。背景声比主讲人轻 10 到 20 分贝时能找出 92% 到 96%，只轻 6 分贝时为 56%。

另外四个场景把背景人声换成嘉宾。嘉宾只轻 4 分贝或一样响时没有误列，轻 8 分贝时 210 个词里误列 35 个，所以嘉宾离麦克风远时请先试听。开发时未使用的三场中文会议共 881 秒，误列 2.1 秒。和主讲人差不多响的旁人声不会列出，同时响起的人声也无法分开，仍可能让主讲人的字认错。这些场景由电脑混成，真实环境只用中文会议检查过误列。

句子中间没有停顿，剪在那里容易剪伤旁边的字，或留下一点被剪掉的字音。「复核剪口」里的「让模型听剪口」会在 100 毫秒内移动分界，比较 SenseVoice 听保留文字的清楚程度，明显更清楚时才提出建议。SenseVoice 不能给自己的建议当裁判，所以改用 Whisper Base 比较改动前后保留文字的可能性（对数似然差，大于零表示更清楚）。

| 录音                           | 剪口 | 有改动 | 更清楚 | 更不清楚 |          平均提升 |
| ------------------------------ | ---: | -----: | -----: | -------: | ----------------: |
| FLEURS 普通话，未用于选门槛    |  136 |     41 |     28 |        9 | 2.11 [1.05, 3.20] |
| LibriSpeech 英语，未用于选门槛 |  246 |     77 |     56 |       19 | 1.95 [1.26, 2.67] |

约四分之一的建议反而更不清楚，请逐处试听。这一半普通话录音先用较低的门槛测过一次，当时改动 69 处，45 处更清楚，20 处更不清楚。之后只看另一半录音提高了门槛。按当时的门槛，让 Whisper Base 直接转写，改动前后没有差别。粤语、日语和韩语没有测过，也还没有人用耳朵对比过这些剪口。

整句之间的剪口本来就很少出错。SenseVoice 在 39 处这样的剪口里只有 1 处认错旁边的字，在 136 处句中剪口里有 51 处，其中一部分是因为剪完的句子不通顺。能剪在停顿处时，请优先剪在停顿处。
