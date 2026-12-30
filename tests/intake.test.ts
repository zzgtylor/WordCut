import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, initial, edit, buildPlan, gapStatus } from '../src/edl'
import * as intake from '../src/intake'
import type { AudioSource } from '../src/source'

test('SRT import keeps whole cues, line breaks, nested markup text and millisecond positions', () => {
  const w = intake.parseCaptions(
    '\uFEFF1\r\n00:00:00,000 --> 00:00:01,250\r\n<i>Hello</i> &amp; welcome\r\nback!\r\n\r\n2\r\n00:00:01,400 --> 00:00:02,080\r\n世界',
    2,
  )
  assert.deepEqual(
    w.map((x) => [x.start, x.end, x.text]),
    [
      [0, 1.25, 'Hello & welcome back!'],
      [1.4, 2, '世界'],
    ],
  )
})
test('VTT header, metadata, styles, optional cue ids, positioning and voices survive as plain text', () => {
  const w = intake.parseCaptions(
    'WEBVTT - test\nKind: captions\n\nSTYLE\n::cue {color:red}\n\nNOTE foo\ncomment\n\nid42\n00:01.200 --> 00:03.200 align:middle\n<v Alice>Hello <00:02.000>there</v>\n\n00:02.600 --> 00:05.123\n<v Bob>Hi',
    6,
  )
  assert.deepEqual(
    w.map((x) => [x.start, x.end, x.speaker, x.text]),
    [
      [1.2, 3.2, 'Alice', 'Hello there'],
      [2.6, 5.123, 'Bob', 'Hi'],
    ],
  )
  assert.ok(
    tokenize(w, 6)
      .filter((t) => t.kind === 'word')
      .every((t) => t.protected),
  )
})
test('invalid, reversed, out of order, empty and mismatched cues fail without silently dropping lines', () => {
  for (const v of [
    '',
    '00:00:01,000 --> 00:00:00,000\nNo',
    '00:01.000 --> 00:09.001\nNo',
    '00:00.000 --> 00:01.000\nWord\n\nbroken',
    '00:00.000 --> 00:01.000\n<i></i>',
    '00:00:78.500 --> 00:00:79.000\nX',
    '00:01.100 --> 00:01.500\n1\n\n00:00.500 --> 00:00.900\n2',
  ])
    assert.throws(() => intake.parseCaptions(v, 2), /字幕|cue|caption/i)
})

function audio(): AudioSource {
  return {
    sampleRate: 8000,
    numberOfChannels: 2,
    length: 80000,
    duration: 10,
    peaks: new Float32Array(),
    async read(start, end) {
      assert.ok(end - start <= 16000)
      const voice = Float32Array.from({ length: end - start }, (_, i) => {
        const s = (start + i) / 8000
        return s > 1.4 && s < 2.5
          ? 0.08 * (0.6 + Math.sin(s * 20) * 0.3) * Math.sin(2 * Math.PI * 172 * s)
          : s > 4.1 && s < 4.12
            ? 0.25
            : 0
      })
      return [voice, voice.map((v) => -v)]
    },
  }
}
const script = () =>
  tokenize(
    [0, 3, 6, 9].map((start, i) => ({ text: 'W' + i, speaker: 'A', start, end: start + 1 })),
    10,
  )
test('an energetic unlabelled gap needs review even in opposite-phase stereo, silence and a click stay eligible', async () => {
  const tokens = script(),
    next = await intake.inspectGaps(tokens, audio())
  assert.equal(tokens[1].reviewBefore, undefined)
  assert.equal(next[1].audible, true)
  assert.deepEqual(
    [1, 3, 5].map((i) => gapStatus(next[i], 0.8, 0.2)),
    ['review', 'ready', 'ready'],
  )
  assert.deepEqual(
    buildPlan(edit(initial(next), { type: 'shorten', indices: [1], keep: 0.2 }).tokens, 10).cuts,
    [],
  )
})
test('failed audio inspection is conservative, respects cancellation and skips locked/unprocessed material', async () => {
  const t = script()
  t[3].protected = true
  const x = audio()
  x.read = async () => {
    throw Error('decode')
  }
  const checked = await intake.inspectGaps(t, x)
  assert.equal(checked[1].reviewBefore, true)
  assert.equal(checked[3].reviewBefore, undefined)
  const a = new AbortController()
  a.abort()
  await assert.rejects(intake.inspectGaps(t, x, a.signal), { name: 'AbortError' })
})

test('inspectGaps rejects missing stereo channels, non-finite samples, truncated audio length, and inspects >=1h downmixed stereo via original reader', async () => {
  // 1. Missing stereo channel 2 must NOT be treated as silence
  const missingCh2: AudioSource = {
    ...audio(),
    numberOfChannels: 2,
    async read(start, end) {
      return [new Float32Array(end - start)]
    },
  }
  const checkedMissing = await intake.inspectGaps(script(), missingCh2)
  assert.deepEqual(
    [1, 3, 5].map((i) => checkedMissing[i].reviewBefore),
    [true, true, true],
  )

  // 2. Non-finite samples (including trailing sub-frame samples) must mark reviewBefore: true
  const nonFinite: AudioSource = {
    ...audio(),
    async read(start, end) {
      const len = end - start
      const ch0 = new Float32Array(len)
      const ch1 = new Float32Array(len)
      ch1[len - 1] = NaN
      return [ch0, ch1]
    },
  }
  const checkedNaN = await intake.inspectGaps(script(), nonFinite)
  assert.deepEqual(
    [1, 3, 5].map((i) => checkedNaN[i].reviewBefore),
    [true, true, true],
  )

  // 3. Truncated source.length not covering a gap must mark reviewBefore: true instead of false (silence)
  const truncated: AudioSource = {
    ...audio(),
    length: 4 * 8000, // covers gap 1 (1..3s), does NOT cover gap 3 (4..6s) or gap 5 (7..9s)
    async read(start, end) {
      return [new Float32Array(end - start), new Float32Array(end - start)]
    },
  }
  const checkedTruncated = await intake.inspectGaps(script(), truncated)
  assert.equal(checkedTruncated[1].reviewBefore, undefined)
  assert.equal(checkedTruncated[3].reviewBefore, true)
  assert.equal(checkedTruncated[5].reviewBefore, true)

  // 4. >=1h downmixed stereo source inspects pause spans via source.original.open() and disposes it
  const longDuration = 3610
  const longRate = 24000
  const origRate = 48000
  const longTokens = tokenize(
    [
      { text: 'Start', speaker: 'A', start: 0, end: 1 },
      { text: 'Mid1', speaker: 'A', start: 1800, end: 1801 },
      { text: 'Mid2', speaker: 'A', start: 3600, end: 3601 },
      { text: 'Mid3', speaker: 'A', start: 3603, end: 3604 },
      { text: 'Mid4', speaker: 'A', start: 3606, end: 3607 },
      { text: 'End', speaker: 'A', start: 3609, end: 3610 },
    ],
    longDuration,
  )
  // Protect huge 30-min narrative pauses so we test realistic short candidate pauses at >=1h
  longTokens[1].protected = true
  longTokens[3].protected = true

  let openedCount = 0
  let disposedCount = 0
  let totalFramesRead = 0
  let downmixReads = 0

  const downmixedWithOriginal: AudioSource = {
    sampleRate: longRate,
    numberOfChannels: 1,
    downmixed: true,
    length: longDuration * longRate,
    duration: longDuration,
    peaks: new Float32Array(),
    async read(start, end) {
      downmixReads++
      return [new Float32Array(end - start)]
    },
    original: {
      sampleRate: origRate,
      numberOfChannels: 2,
      open() {
        openedCount++
        return {
          sampleRate: origRate,
          numberOfChannels: 2,
          length: longDuration * origRate,
          duration: longDuration,
          peaks: new Float32Array(),
          dispose() {
            disposedCount++
          },
          async read(start, end) {
            assert.ok(end - start <= 2 * origRate, 'bounded chunk read')
            totalFramesRead += end - start
            const voice = Float32Array.from({ length: end - start }, (_, idx) => {
              const s = (start + idx) / origRate
              // Opposite-phase speech L = +v, R = -v inside pause [3601, 3603] (token index 5)
              return s > 3601.4 && s < 3602.5
                ? 0.08 * (0.6 + Math.sin(s * 20) * 0.3) * Math.sin(2 * Math.PI * 172 * s)
                : 0
            })
            return [voice, voice.map((v) => -v)]
          },
        }
      },
    },
  }

  const checkedLong = await intake.inspectGaps(longTokens, downmixedWithOriginal)
  assert.equal(downmixReads, 0, 'must not trust mono downmix when original stereo is available')
  assert.equal(openedCount, 1)
  assert.equal(disposedCount, 1)
  assert.ok(totalFramesRead < 15 * origRate, `must read only pause spans, read ${totalFramesRead} frames`)
  assert.equal(checkedLong[5].audible, true)
  assert.equal(checkedLong[5].reviewBefore, true)
  assert.deepEqual(
    [5, 7, 9].map((i) => gapStatus(checkedLong[i], 0.8, 0.2)),
    ['review', 'ready', 'ready'],
  )

  // 5. Downmixed source without valid original (or when open() throws) conservatively marks unprotected non-deleted pauses
  const baseWithDeleted = script()
  baseWithDeleted[3].protected = true
  baseWithDeleted[5].deleted = true
  const downmixedNoOriginal: AudioSource = {
    ...downmixedWithOriginal,
    original: undefined,
  }
  const checkedNoOrig = await intake.inspectGaps(baseWithDeleted, downmixedNoOriginal)
  assert.equal(checkedNoOrig[1].reviewBefore, true)
  assert.equal(checkedNoOrig[3].reviewBefore, undefined)
  assert.equal(checkedNoOrig[5].reviewBefore, undefined)

  const downmixedThrowOrig: AudioSource = {
    ...downmixedWithOriginal,
    original: {
      sampleRate: origRate,
      numberOfChannels: 2,
      open() {
        throw new Error('cannot open original')
      },
    },
  }
  const checkedThrowOrig = await intake.inspectGaps(baseWithDeleted, downmixedThrowOrig)
  assert.equal(checkedThrowOrig[1].reviewBefore, true)
  assert.equal(checkedThrowOrig[3].reviewBefore, undefined)
  assert.equal(checkedThrowOrig[5].reviewBefore, undefined)
})

import { captions } from '../src/exports'
test('round-trip WordCut speaker labels without duplicating them or swallowing subtitle sound effects', () => {
  const t = tokenize(
    [
      { speaker: 'Alice', text: 'Hi!', start: 0, end: 1 },
      { speaker: '陈 & 莫', text: '你好。', start: 1, end: 2 },
    ],
    2,
  )
  for (const format of ['srt', 'vtt'] as const) {
    const file = captions(t, buildPlan(t, 2), format)
    const reopened = tokenize(intake.parseCaptions(file, 2), 2)
    assert.deepEqual(reopened, t)
    assert.equal(captions(reopened, buildPlan(reopened, 2), format), file)
  }
  for (const cue of ['[Music]', '[音乐] 她开口了', '[Laughter] Hi!', '[APPLAUSE] Thanks.']) {
    const [s] = intake.parseCaptions('00:00.000 --> 00:01.000\n' + cue, 2)
    assert.equal(s.text, cue)
  }
  const [voice] = intake.parseCaptions('WEBVTT\n\n00:00.000 --> 00:01.000\n<v Ann>[John] hello', 2)
  assert.equal(voice.speaker, 'Ann')
  assert.equal(voice.text, '[John] hello')
})

test('wrapped subtitles reimport intact across scripts and leave web addresses and identifiers whole', () => {
  for (const text of [
    '在那个路口向右转，经过两棵梧桐树就是这家店，然后继续沿着河边走。'.repeat(2),
    '请打开最新版本的WordCut👩🏽‍💻，看看Cafe\u0301里的〈视频〉和 <A&B>。',
    'https://example.com/abcdefghijklmnopqrstuvwxyz0123456789ABCDEF?alpha=123&beta=2',
    'Hello ' + 'a'.repeat(73) + ' …a long ID.',
    '资料处理 '.repeat(13).trim(),
    'Clip review 中文 English ' + 'word '.repeat(19).trim(),
    '🤝🏿👨‍👩‍👧‍👦'.repeat(24),
  ]) {
    const words = [{ speaker: '小林 & Ana', text, start: 0, end: 3 }]
    const input = tokenize(words, 3)
    for (const format of ['srt', 'vtt'] as const) {
      const file = captions(input, buildPlan(input, 3), format)
      const read = intake.parseCaptions(file, 3)
      assert.deepEqual(read, words, file)
      const again = tokenize(read, 3)
      assert.equal(captions(again, buildPlan(again, 3), format), file)
    }
  }
})
