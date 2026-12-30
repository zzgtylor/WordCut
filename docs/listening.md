# Can you hear the splice?

**[Compare A and B in your browser](https://zzgtylor.github.io/WordCut/voice/)** · [Original WAV](../public/voice/before.wav) · [Edited WAV](../public/voice/after.wav) · [Word timings](../public/voice/words.json) · [Project](../public/voice/edit.json)

John Rose reads Oscar Wilde’s *A 'Jolly' Art Critic*. In this sentence, try removing the aside “after all”. Listen for the final /k/ of “Greek”, then the breath before “and”. Both comparison buttons start at 3.25 seconds and cover the same surrounding words. The audio controls play the full clips.

| Recording | Duration | Frames at 24 kHz |
| --- | ---: | ---: |
| A · Original passage | 9.90 s | 237,600 |
| B · WordCut WAV export | 9.07 s | 217,680 |
| Removed | 0.83 s | 19,920 |

## Reproduce the cut

1. Download the original WAV and word timings above. In [WordCut](https://zzgtylor.github.io/WordCut/), select **Import → Project / JSON** and provide both files.
2. Select “after all” and press **Backspace**. Keep the 0.48-second pause after “all”. Choose **Export → WAV**.
3. Alternatively, open the original WAV with the [saved project](../public/voice/edit.json). The two words are already struck through. Switch between **Original** and **Edited** to compare them in context.

## What we measured

The edit removes source time 4.750–5.580 s. The noBorrow join fades out the last 60 retained frames and fades in the next 60 (2.5 ms per side), using only retained samples. These 120 frames peak at −36.89 dBFS. Neither file contains a sample at full scale. No extra gain, denoising or compression was applied.

We checked the exported WAV against an independent calculation of the two independent, smooth fade envelopes. The maximum difference was below one 16-bit quantization step. The saved project reproduced the same clip plan, and undo restored the starting tokens. These checks cover one human reading and one manual edit. Listener judgments, live Gemini transcription and multi-speaker recording conditions remain separate tests.

To repeat the export and the independent sample check, run this from the repository root after `npm ci` with Node.js 24. The script reads the supplied WAVs and leaves them unchanged.

```sh
node --import tsx --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { makeTrack } from './src/media.ts'
import { openDocument } from './src/project.ts'
import { buildPlan, edit, initial } from './src/edl.ts'
import { encodeWav } from './src/wav.ts'

const read = name => readFileSync('public/voice/' + name)
const source = new File([read('before.wav')], 'before.wav', { type: 'audio/wav' })
const track = await makeTrack(source)
const open = name => openDocument(JSON.parse(read(name)), track).tokens
const words = open('words.json')
const indices = words.flatMap((w,i) => ['after','all'].includes(w.text) ? [i] : [])
const cut = edit(initial(words), { type: 'toggle', indices })
const plan = buildPlan(cut.tokens, track.duration)
assert.deepEqual(plan, buildPlan(open('edit.json'), track.duration))
assert.deepEqual(edit(cut, { type: 'undo' }).tokens, words)
const wav = await encodeWav(track.buffer, plan.clips)
const bytes = Buffer.from(await wav.arrayBuffer())
assert.equal(bytes.length, 44 + 217680 * 2)
assert.equal(plan.clips[1].noBorrow, true)
const seam = 114000, right = 133920, h = 60
const original = read('before.wav')
const pcm = original.indexOf('data') + 8
const muted = Buffer.from(original)
muted.fill(0, pcm + seam * 2, pcm + right * 2)
const control = await makeTrack(new File([muted], 'muted.wav', { type: 'audio/wav' }))
const silent = await encodeWav(control.buffer, plan.clips)
assert.ok(bytes.equals(Buffer.from(await silent.arrayBuffer())))
control.buffer.dispose?.()

// Integrate a ramp / plateau / ramp velocity profile over the retained frames.
let error = 0, peak = 0
for (let i = 0; i < 217680; i++) {
  const distance = i < seam ? seam - i : i - seam + 1
  const u = Math.min(1, distance / (h + 1))
  const gain = u < 0.25 ? 8*u*u/3 : u > 0.75 ? 1 - 8*(1-u)**2/3 : (8*u-1)/6
  const frame = i < seam ? i : right + i - seam
  const sample = original.readInt16LE(pcm + frame * 2) / 32768
  const expected = sample * gain * (sample < 0 ? 32768 : 32767)
  const actual = bytes.readInt16LE(44 + i * 2)
  assert.equal(actual, Math.round(expected) || 0)
  error = Math.max(error, Math.abs(actual - expected))
  if (distance <= h) peak = Math.max(peak, Math.abs(actual))
}
assert.ok(error < 1)
const peakDbFS = 20 * Math.log10(peak / 32768)
assert.equal(peakDbFS.toFixed(2), '-36.89')
assert.ok(bytes.equals(read('after.wav')))
console.log({ seconds: plan.total, error, peakDbFS })
track.buffer.dispose?.()
JS
```

## Source and license

The audio and accompanying timing data in this example are available under [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Keep this attribution when redistributing the example.

- **Reading** by John Rose for [LibriVox, Oscar Wilde’s *Reviews*, chapter 35](https://librivox.org/reviews-by-oscar-wilde/).
- **Corpus** by Vassil Panayotov with the assistance of Daniel Povey, [LibriSpeech ASR corpus, OpenSLR 12](https://www.openslr.org/12), clean development set, utterance `1272-128104-0003`. The [individual FLAC](https://huggingface.co/kehanlu/interspeech-tutorial/blob/main/samples/1272-128104-0003.flac) and [transcription](https://huggingface.co/kehanlu/interspeech-tutorial/blob/main/samples/samples.json) were retrieved from Kehan Lu’s tutorial mirror. FLAC SHA-256 is `60d72657439cd3092fc2313efe0fabd31f0cd2f28f8ca46a21380c290b2e031d`.
- **Changes** by WordCut contributors. The original 16 kHz FLAC was resampled to 24 kHz mono PCM for the player. PocketSphinx 5.0.4 aligned the reference transcript at 10 ms resolution. We normalized punctuation, added a pronunciation for “Leighton’s” and moved the boundary before “after” from 4.77 to 4.75 s after examining the waveform. B removes two words and fades the retained audio at the join. The timestamps are estimates.

## 中文试听说明

[点此对听真人朗读](https://zzgtylor.github.io/WordCut/voice/)。先听 A，再听 B，注意 “Greek” 的尾音与 “and” 前的呼吸。手动删除 “after all” 后，原录音从 9.90 秒缩短至 9.07 秒，保留了 0.48 秒的停顿。剪口两侧各用保留区的 60 帧（2.5 毫秒）淡出和淡入，峰值为 −36.89 dBFS。将原始 WAV 与逐词 JSON 一起导入可自行剪辑，换成工程 JSON 则能查看已有剪点。该样本采用本地强制对齐，未调用 Gemini。音频及配套时间数据遵循上面的 CC BY 4.0 许可。

## Blind listening with matched playback levels

On the [main listening page](https://wordcut-studio-an7.pages.dev/listening), listen to both versions and record your impressions before revealing the order. **Send anonymous comparison** is optional. Only the first comparison from that round is used. It records the format and which version had a reported problem (WordCut, the hard cut, both or neither). Notes and anything typed about your device stay local. The [mirror](https://zzgtylor.github.io/WordCut/listening.html) supports local listening and copying.

[主站盲听](https://wordcut-studio-an7.pages.dev/listening)支持自愿匿名提交。先听完两版、勾选听到的问题，再揭晓顺序和决定是否提交。计数使用揭晓前的第一次选择，只记录格式和哪一版有问题。不会发送手填的设备信息或备注。

[Open the listening test](https://zzgtylor.github.io/WordCut/listening.html). This is a separate cut of the same reading. Choose Preview, WAV or MP3, then play both versions to the end before looking at the mapping. The page randomizes the mapping independently for each round. Switching formats discards the last note. Copy it first if you want to compare rounds. Nothing is sent to the project automatically.

The test uses three seconds of 24 kHz mono audio starting at 2.900 seconds. Both versions remove “really” from “work is really Greek”. We deliberately marked the start of “Greek” 30 ms late to simulate a timing error. One version removes 3,840–4,400 ms and joins the PCM directly. WordCut protects the onset, removes 3,840–4,370 ms and uses a 30 ms equal-power overlap across the join. The two changes are tested together. This test cannot attribute a difference to either change alone.

Preview reads the same floating-point mixer as playback. WAV and MP3 encode those excerpts with the Studio codecs and decode them in the browser. Playback gains match the RMS of the two decoded excerpts with peak headroom. This controls a level cue, without claiming a calibrated loudness measurement. The two edited files above remain unchanged.

For a quick result, copy your choices after revealing the clips and paste them into [discussion #21](https://github.com/zzgtylor/WordCut/discussions/21) if you want to share. The copy button omits the free-text device field. GitHub displays your account name. The [feedback page](https://zzgtylor.github.io/WordCut/feedback.html) also accepts a short report on an edit, a draft or an export.

For [issue #4](https://github.com/zzgtylor/WordCut/issues/4), include the mode, playback device, listener count, click, missing attack, doubled syllable or odd pause for each letter, and the revealed mapping. Include a round with no perceived difference if that is what you heard. Do not submit private speech or identifying details. Automated playback checks do not count as listeners.

[中文盲听](https://zzgtylor.github.io/WordCut/listening.html)使用上方的授权朗读，删掉 “really”，将下一个词的标注故意推迟 30 毫秒。播放两版后再揭晓随机分组，分别记录是否有爆音、吞字、音节重复或停顿不自然。切换格式会开始新一轮，请先复制想保留的记录。页面不会自动上传答案。复制结果时会略过手填的设备信息。你可以自行粘贴到[公开讨论](https://github.com/zzgtylor/WordCut/discussions/21)，GitHub 会显示你的账号。
