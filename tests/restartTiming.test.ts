import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Word } from '../src/edl'
import { alignRestartCues } from '../src/restartTiming'
import type { AudioSource } from '../src/source'

function speech(offset: number, width: number, separated = 0): Word[] {
  return [
    { text: '我们在西门见面', start: offset + 0.1, end: offset + 1 },
    { text: '等等，', start: offset + 1 + separated, end: offset + 1 + width },
    { text: '我重新说一遍。', start: offset + 1 + width, end: offset + 2.64 },
    { text: '咱们在北门见面', start: offset + 2.94, end: offset + 3.5 },
  ].map((w) => ({ ...w, speaker: 'A' }))
}

function source(offset: number, rate: number, silence: number) {
  const lo = offset * rate + Math.round((rate * (1000 + silence)) / 1000)
  const hi = offset * rate + Math.round((rate * (1120 + silence)) / 1000)
  const audio: AudioSource = {
    duration: offset + 4,
    length: (offset + 4) * rate,
    numberOfChannels: 1,
    sampleRate: rate,
    peaks: new Float32Array(),
    async read(start, end) {
      assert.ok(start >= offset * rate && end <= this.length && end - start <= rate * 0.461)
      return [
        Float32Array.from({ length: end - start }, (_, i) =>
          start + i >= lo && start + i < hi ? 0 : 0.09,
        ),
      ]
    },
  }
  return audio
}

test('a 120 ms quiet interval at the probe limit stays audible on clocks shifted by hours', async () => {
  for (const rate of [16000, 22050, 44100, 48000]) {
    for (const offset of [0, 60, 3600, 28800]) {
      for (const ms of [50, 70, 100, 140]) {
        const words = speech(offset, (ms + 150) / 1000)
        await alignRestartCues(words, source(offset, rate, ms), offset, offset + 4)
        assert.ok(
          Math.abs(words[1].start - offset - 1 - (ms + 30) / 1000) < 1e-7,
          JSON.stringify({ rate, offset, ms, observed: words[1].start - offset }),
        )
        assert.equal(words[0].end, words[1].start)
      }
    }
  }
})

test('two window clocks may touch within rounding, real gaps remain unchanged', async () => {
  for (const gap of [1e-14, 0.001]) {
    const words = speech(0, 0.36, gap)
    await alignRestartCues(words, source(0, 16000, 70), 0, 4)
    assert.ok(Math.abs(words[1].start - (gap > 1e-7 ? 1 + gap : 1.1)) < 1e-7)
  }
})

test('time out one stalled optional read without touching the transcript or starting another', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const words = speech(0, 0.46)
  const audio = source(0, 16000, 70)
  let calls = 0
  let finish!: (value: Float32Array[]) => void
  audio.read = () => {
    calls++
    return new Promise((resolve) => {
      finish = resolve
    })
  }
  const done = alignRestartCues(words, audio, 0, 4)
  assert.equal(calls, 1)
  t.mock.timers.tick(2500)
  const result = await Promise.race([
    done.then(() => 'done'),
    new Promise((resolve) => setImmediate(resolve, 'pending')),
  ])
  assert.equal(result, 'done')
  finish([new Float32Array(7360)])
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1)
  assert.deepEqual(words, speech(0, 0.46))
})

test('abort a stalled probe even when the audio decoder never settles', async () => {
  const words = speech(0, 0.46)
  const audio = source(0, 16000, 70)
  const controller = new AbortController()
  audio.read = () => new Promise(() => {})
  const probe = alignRestartCues(words, audio, 0, 4, controller.signal)
  controller.abort()
  await assert.rejects(Promise.race([probe, new Promise((resolve) => setImmediate(resolve))]), {
    name: 'AbortError',
  })
  assert.deepEqual(words, speech(0, 0.46))
})
test('a repeated opening still aligns the explicit spoken cue with the quiet boundary', async () => {
  const words = speech(0, 0.25)
  words[0].text = '今天我们介绍一下苹果，'
  words[3].text = '今天我们介绍一下香蕉。'
  await alignRestartCues(words, source(0, 16000, 100), 0, 4)
  assert.ok(Math.abs(words[1].start - 1.13) < 1e-7)
  assert.equal(words[0].end, words[1].start)
})
