import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, buildPlan, initial, edit } from '../src/edl'
import { fromTrack } from '../src/sequence'
import { tuneCut, cutDetails } from '../src/trim'
import { suggestEdges, readEnvelope } from '../src/acoustics'
import type { AudioSource } from '../src/source'
function material(rate = 16000, mode = 'voice') {
  const tokens = tokenize(
    ['left', 'gone', 'right'].map((text, i) => ({ text, speaker: 'A', start: i, end: i + 1 })),
    3,
  )
  const doc = fromTrack(edit(initial(tokens), { type: 'toggle', indices: [1] }).tokens, 3)
  const source: AudioSource = {
    numberOfChannels: 2,
    sampleRate: rate,
    duration: 3,
    length: 3 * rate,
    peaks: new Float32Array(),
    read: async (a, b) =>
      [0, 1].map((ch) =>
        Float32Array.from({ length: b - a }, (_, j) => {
          const t = (a + j) / rate
          if (mode === 'nonfinite') return NaN
          if (mode === 'quiet') return 0
          const breath = mode === 'breath' && t > 1.03 && t < 1.07
          if (breath) return 0.009
          if (mode === 'opposed' || (mode === 'right' && ch === 1)) return ch ? -0.2 : 0.2
          if ((t >= 1.03 && t < 1.15) || (t >= 1.85 && t < 1.96)) return 0
          return 0.15 * Math.cos(2 * Math.PI * 300 * t)
        }),
      ),
  }
  return { doc, source, cut: cutDetails(doc.tokens, 3)[0] }
}
test('move towards a confirmed valley, retain the breath and use the same boundaries for playback and export', async () => {
  for (const rate of [16000, 22050, 44100, 48000]) {
    for (const mode of ['voice', 'breath']) {
      const { doc, source, cut } = material(rate, mode)
      const { left, right } = await suggestEdges(doc, source, cut)
      assert.ok(left >= 50 && left <= 110)
      if (mode === 'breath') assert.ok(left >= 90)
      assert.ok(right <= -60 && right >= -100)
      const next = tuneCut(doc.tokens, 3, 0, left, right)
      assert.deepEqual(buildPlan(next, 3).cuts, [{ start: 1 + left / 1000, end: 2 + right / 1000 }])
      assert.deepEqual(await suggestEdges({ ...doc, tokens: next }, source, cutDetails(next, 3)[0]), {
        left,
        right,
      })
      assert.equal(buildPlan(doc.tokens, 3).total, 2)
    }
  }
})
test('no change without evidence, around protected speech or across a source boundary', async () => {
  for (const mode of [
    'quiet',
    'right',
    'opposed',
    'nonfinite',
    'downmix',
    'protected',
    'speaker',
    'boundary',
    'lead',
    'flag',
    'short',
    'read',
    'tight',
  ]) {
    const { doc, source, cut } = material(16000, mode)
    if (mode === 'downmix') source.downmixed = true
    if (mode === 'protected') doc.tokens[1].protected = true
    if (mode === 'speaker') doc.tokens[1].speaker = 'B'
    if (mode === 'lead') doc.tokens[1].breakBefore = true
    if (mode === 'flag') doc.tokens[1].reviewBefore = true
    if (mode === 'boundary')
      doc.sequence = [
        { asset: 0, start: 0, end: 1.05 },
        { asset: 1, start: 0, end: 1.95 },
      ]
    if (mode === 'short') source.read = async () => [new Float32Array(1)]
    if (mode === 'read')
      source.read = async () => {
        throw Error('offline')
      }
    if (mode === 'tight') cut.span = 45
    assert.deepEqual(await suggestEdges(doc, source, cut), { left: 0, right: 0 }, mode)
  }
})
test('do not restore a deleted filler hidden inside a cut with an unlabelled gap', async () => {
  const { doc, source } = material()
  doc.tokens[1].end = 1.1
  doc.tokens[2].start = 1.5
  source.read = async (a, b) =>
    [0, 1].map(() =>
      Float32Array.from({ length: b - a }, (_, j) => {
        const t = (a + j) / 16000
        return t < 1.1 || t >= 1.5 ? 0.15 * Math.sin((a + j) * 0.35) : 0
      }),
    )
  assert.deepEqual(await suggestEdges(doc, source, cutDetails(doc.tokens, 3)[0]), { left: 0, right: 0 })
})
test('cancel pending reads and never consume audio outside the window', async () => {
  const { source, cut, doc } = material()
  const ctrl = new AbortController()
  let asked = 0
  const read = source.read
  source.read = async (a, b) => {
    asked++
    assert.ok(a >= 0 && b <= source.length)
    return read(a, b)
  }
  const peaks = await readEnvelope(source, 0, 3, 5)
  assert.equal(peaks?.length, 600)
  assert.ok(asked >= 2)
  source.read = () => new Promise(() => {})
  const pending = suggestEdges(doc, source, cut, ctrl.signal)
  ctrl.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})

test('readEnvelope rejects truncated reader.length instead of leaving trailing zero peaks', async () => {
  const rate = 16000
  const truncated: AudioSource = {
    numberOfChannels: 2,
    sampleRate: rate,
    duration: 3,
    length: Math.round(1.03 * rate), // covers start (0.975s) + >=41 samples, but NOT end (1.18s)
    peaks: new Float32Array(),
    read: async (a, b) => [new Float32Array(b - a).fill(0.2), new Float32Array(b - a).fill(0.2)],
  }
  assert.equal(await readEnvelope(truncated, 0.975, 1.18, 5), undefined)

  let disposed = 0
  const downmixedTruncated: AudioSource = {
    ...truncated,
    numberOfChannels: 1,
    downmixed: true,
    length: 3 * rate,
    original: {
      sampleRate: rate,
      numberOfChannels: 2,
      open: () => ({
        ...truncated,
        dispose() {
          disposed++
        },
      }),
    },
  }
  assert.equal(await readEnvelope(downmixedTruncated, 0.975, 1.18, 5), undefined)
  assert.equal(disposed, 1)

  const { doc, cut } = material(rate, 'voice')
  assert.deepEqual(await suggestEdges(doc, truncated, cut), { left: 0, right: 0 })
})
