import test from 'node:test'
import assert from 'node:assert/strict'
import { groupVoices, voiceClip, type VoicePrint } from '../src/voicePrints'
import { detectSpeakers } from '../src/speakers'
import { tokenize } from '../src/edl'
import type { AudioSource } from '../src/source'

// Distinct voices are nearly orthogonal. Every passage adds its own offset.
function print(voice: number, i: number, weight = 2): VoicePrint {
  const vector = new Float32Array(32)
  vector[voice] = 1
  vector[12 + (i % 20)] = 0.5
  return { vector, weight }
}
const labels = (groups: number[]) => {
  const seen = [...new Set(groups)]
  return groups.map((g) => seen.indexOf(g)).join('')
}

test('voices are grouped without a count, whatever order they speak in', () => {
  const order = [0, 1, 0, 2, 2, 1, 0, 1, 2, 0]
  const { groups, uncertain } = groupVoices(order.map((v, i) => print(v, i)))
  assert.equal(labels(groups), '0102210120')
  assert.ok(uncertain.every((u) => !u))
  assert.deepEqual(new Set(groupVoices([0, 0, 0].map((v, i) => print(v, i))).groups).size, 1)
  assert.deepEqual(groupVoices([]), { groups: [], uncertain: [] })
  assert.deepEqual(groupVoices([print(0, 0)]), { groups: [0], uncertain: [false] })
})

test('a stray sound joins the closest voice and is flagged instead of becoming a speaker', () => {
  const prints = [0, 1, 0, 1, 0, 1, 0, 1].map((v, i) => print(v, i, 3))
  prints.push(print(7, 3, 0.4))
  const { groups, uncertain } = groupVoices(prints)
  assert.equal(new Set(groups).size, 2)
  assert.equal(uncertain.at(-1), true)
  assert.equal(uncertain.filter(Boolean).length, 1)
})

test('a chosen count counts people, not stray sounds', () => {
  const prints = [0, 1, 2, 0, 1, 2, 0, 1, 2].map((v, i) => print(v, i, 3))
  prints.push(print(7, 3, 0.4))
  assert.equal(labels(groupVoices(prints, 3).groups.slice(0, 9)), '012012012')
  for (const n of [1, 2, 3, 4]) assert.equal(new Set(groupVoices(prints, n).groups).size, n)
  assert.equal(new Set(groupVoices(prints.slice(0, 2), 5).groups).size, 2)
})

test('a long recording is grouped in bounded time', () => {
  const start = performance.now()
  const { groups } = groupVoices(Array.from({ length: 6000 }, (_, i) => print(i % 5, i)))
  assert.equal(new Set(groups).size, 5)
  assert.ok(groups.every((g, i) => g === groups[i % 5]))
  assert.ok(performance.now() - start < 5000)
})

function source(seconds: number, rate: number, read?: AudioSource['read']): AudioSource {
  return {
    sampleRate: rate,
    numberOfChannels: 2,
    length: seconds * rate,
    duration: seconds,
    peaks: new Float32Array(),
    read:
      read ??
      (async (a, b) => {
        assert.ok(a >= 0 && b <= seconds * rate && b - a <= rate * 5)
        const x = Float32Array.from({ length: b - a }, (_, i) => 0.2 * Math.sin(((i + a) * 880) / rate))
        return [x, x.map((v) => -v)]
      }),
  }
}

test('a voice sample has enough context, stays bounded and survives opposite channels', async () => {
  const s = source(20, 48000)
  assert.equal((await voiceClip(s, 10, 10.4)).length, 1.5 * 16000)
  assert.equal((await voiceClip(s, 2, 15)).length, 4.5 * 16000)
  const edge = await voiceClip(s, 0, 0.4)
  assert.ok(edge.length > 0.9 * 16000 && edge.length < 1.5 * 16000)
  assert.ok(edge.some((v) => Math.abs(v) > 0.1))
})

test('detection uses voice prints when a model is available and reports their progress', async () => {
  const tokens = tokenize(
    Array.from({ length: 6 }, (_, i) => ({ start: i * 2, end: i * 2 + 2, text: 'Turn.', speaker: 'S' })),
    12,
  )
  // Pitch and loudness are identical, so only the voice print can separate them.
  let n = 0
  const progress: number[] = []
  const turns = await detectSpeakers(
    source(12, 16000),
    tokens,
    0,
    undefined,
    (r) => progress.push(r),
    async () => print(n++ % 2, n).vector,
  )
  assert.deepEqual(
    turns.map((t) => t.group),
    [0, 1, 0, 1, 0, 1],
  )
  assert.equal(n, 6)
  assert.equal(progress.at(-1), 1)
})
