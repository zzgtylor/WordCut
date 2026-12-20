import test from 'node:test'
import assert from 'node:assert/strict'
import { readMono, quietSplit } from '../src/localAsrAudio'
import { quietZones, alignPauses, retryBoundary } from '../src/speechGaps'
import { buildPlan, tokenize, initial, edit, type Word } from '../src/edl'
import { roughItems, roughAction } from '../src/rough'

const range = { start: 2, from: 2, to: 6, end: 6 }
const spoken = (end = 3, start = 3.4): Word[] => [
  { text: 'sentence.', start: 2.3, end, speaker: 'a' },
  { text: 'And', start, end: 5.1, speaker: 'a' },
]
async function envelope(noise = 0, rate = 22050) {
  const peaks = new Float32Array(400)
  const pcm = await readMono(
    {
      numberOfChannels: 2,
      duration: 6,
      length: 6 * rate,
      sampleRate: rate,
      peaks: new Float32Array(),
      read: async (lo, hi) => {
        const ch = Float32Array.from({ length: hi - lo }, (_, i) => {
          const t = (lo + i) / rate
          return t >= 3 && t < 4.8 ? noise : 0.1
        })
        return [ch, ch.map((x) => -x)]
      },
    },
    range,
    undefined,
    peaks,
  )
  if (Number.isFinite(noise)) assert.ok(pcm.every((v) => v === 0))
  else assert.ok(pcm.some(Number.isNaN))
  return peaks
}

test('use every channel even when the mono signal cancels, with fractional frames and bounded retries', async () => {
  for (const rate of [16000, 22050, 44100, 48000]) {
    const peaks = await envelope(0, rate)
    const zones = quietZones(peaks)
    assert.deepEqual(zones, [{ start: 1, end: 2.8 }])
    assert.equal(retryBoundary(zones, 4), 1.9)
    assert.equal(quietSplit(new Float32Array(64000), 1.9), 30400)
    assert.deepEqual(quietZones(await envelope(0.004, rate)), [])
    assert.deepEqual(quietZones(await envelope(NaN, rate)), [])
    peaks.fill(0.1, 140, 190)
    assert.deepEqual(quietZones(peaks), [{ start: 1.9, end: 2.8 }])
  }
  assert.deepEqual(quietZones(new Float32Array(1000)), [])
  assert.equal(retryBoundary([{ start: 0.1, end: 1 }], 10), undefined)
  assert.equal(
    retryBoundary(
      [
        { start: 2, end: 3 },
        { start: 5, end: 6.5 },
      ],
      10,
    ),
    5.75,
  )
})
test('repair a stretched first or final syllable without eating into the adjacent speech', () => {
  for (const words of [spoken(), spoken(4.5, 4.6), spoken(2.9, 3.5)]) {
    alignPauses(words, [{ start: 1, end: 2.8 }], range)
    assert.equal(words[0].end, 3.04)
    assert.equal(words[1].start, 4.76)
    const state = initial(tokenize(words, 6))
    const rows = roughItems(state.tokens).filter((r) => r.kind === 'gap' && r.start === 2)
    assert.equal(rows.length, 1)
    const next = edit(state, roughAction(rows, 0.3))
    const cut = buildPlan(next.tokens, 6).cuts[0]
    assert.ok(cut.start >= 3 && cut.end <= 4.8)
    assert.deepEqual(edit(next, { type: 'undo' }).tokens, state.tokens)
  }
})
test('long gaps require individual review even when their measured quiet interior is shorter', () => {
  const words = spoken(1, 6.05)
  words[0].start = 0
  words[1].end = 7
  alignPauses(words, [{ start: 1.21, end: 5.83 }], { start: 0, end: 7, from: 0, to: 7 })
  const gap = roughItems(tokenize(words, 7)).find((r) => r.kind === 'gap')
  assert.equal(gap?.reviewFirst, true)
})
test('never guess which words to relocate across a seam, overlap or speech on both sides of a long label', () => {
  for (const [list, scope] of [
    [spoken(3.5, 3.4), range],
    [spoken(2.7, 2.8), range],
    [spoken(3, 3), { ...range, from: 3.4 }],
    [spoken(), { ...range, to: 4 }],
    [spoken().map((x) => ({ ...x, reviewBefore: true })), range],
    [spoken().map((w, i) => ({ ...w, speaker: String(i) })), range],
    [spoken().slice(1), range],
  ] as [Word[], typeof range][]) {
    const snapshot = structuredClone(list)
    alignPauses(list, [{ start: 1, end: 2.8 }], scope)
    assert.deepEqual(list, snapshot)
  }
})
