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

| Set and build                    | Model |  Failed | Character error rate |
| -------------------------------- | ----- | ------: | -------------------: |
| Read, before                     | Tiny  | 1 of 90 |   34.3% [30.6, 38.1] |
| Read, before                     | Base  | 2 of 90 |   19.0% [16.1, 22.5] |
| Read, unreleased                 | Base  | 0 of 90 |   16.9% [14.7, 19.3] |
| Development meetings, before     | Base  |  2 of 3 |  74.2% [29.8, 100.0] |
| Development meetings, unreleased | Base  |  0 of 3 |   45.4% [27.5, 60.9] |
| Other meetings, unreleased       | Base  |  0 of 3 |   51.5% [43.6, 64.7] |
| Other meetings, unreleased       | Small |  0 of 3 |   33.0% [23.2, 44.7] |

About half the characters in a distant meeting are still wrong or missing with Base. Use Small, or import a better transcript, for such recordings. Names and rare words are often wrong with every local model. Of the 27 longer numbers in the read sentences, Base got 23 right, and 24 in the previous build. Check numbers and names before you cut.

The previous build read a difficult 22-second passage again in two halves. If either half also failed, the whole job stopped. It was not run on the other meetings. Applying its rule to their decoding logs would have stopped two of the three.

The unreleased build keeps what it can read and marks the gap for listening. The marks survive a canceled and resumed job. It also raises quiet speech, retries at the original volume, reads voiced gaps again and rejects word times after the end of the audio. This test found one read sentence that disappeared without a warning. All sets were measured again after the last change.

The rows marked “before” ran in the browser. The unreleased rows ran the same recognition code and model files in Node.js 26.15.1 with the native ONNX Runtime. Results can differ slightly between the two.

### Speed

One 60-second meeting clip in Chromium on an Apple M5 with 16 GB of memory, CPU mode, nothing else running. Times include loading the cached model.

| Model |  Time | Per second of audio |
| ----- | ----: | ------------------: |
| Base  |  34 s |               0.6 s |
| Small | 106 s |               1.8 s |

An older laptop or a phone can be much slower. Try the first 60 seconds before a long recording.

## Speakers

Each passage goes through a 7 MB [WeSpeaker](https://huggingface.co/onnx-community/wespeaker-voxceleb-resnet34-LM/tree/6a61a1833ff2583aabeba044f5c8221f00b67ceb) voice model on the device. Similar voices are grouped. The number of people was set to **Auto**, and the passages came from the unreleased Base transcripts above.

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

| 测试                    | 模型  |            旧版 |      未发布版本 |
| ----------------------- | ----- | --------------: | --------------: |
| 朗读 90 句              | Base  | 19.0%，2 句失败 | 16.9%，0 句失败 |
| 开发用会议 3 场         | Base  | 74.2%，2 场失败 | 45.4%，0 场失败 |
| 开发时未使用的会议 3 场 | Base  |            未测 | 51.5%，0 场失败 |
| 开发时未使用的会议 3 场 | Small |        无此选项 | 33.0%，0 场失败 |

用 Base 识别远距离会议，仍有约一半的字出错或遗漏，建议改用 Small 或导入更准确的文稿。人名和生僻词在各个本地模型上都常出错。朗读句子里的 27 个较长数字，新版 Base 认对 23 个，旧版 24 个，剪辑前请核对人名和数字。旧版在浏览器里测，新版用相同的识别代码和模型文件在 Node.js 里测，两种环境的结果可能略有差别。

同一段 60 秒会议录音，在空闲的 Apple M5、16 GB 内存电脑上用浏览器 CPU 模式识别，Base 用 34 秒，Small 用 106 秒。旧电脑和手机可能慢得多，长录音请先试前 60 秒。

说话人识别改用约 7 MB 的本机声纹模型，人数设为自动。把所有单人发言时间都算上，归对人的比例六场会议平均从 70.0% 升到 85.5%，其中 M_R003S02C01 一场略降。没转写出来的发言无法区分，按错误计，所以上限是 89.1%。只看已转写的部分，平均从 79.2% 升到 96.1%。相似度阈值参考了其中四场，只有另外两场算独立检验，提升较小，分别是 66.6% 到 70.3%、85.2% 到 88.6%。自动模式有时会多分出几个很小的组，请核对后合并。多人同时说话的片段仍会锁定。
