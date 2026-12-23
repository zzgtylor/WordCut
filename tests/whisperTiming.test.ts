import test from 'node:test'
import assert from 'node:assert/strict'
import { alignedWords, type Chunk } from '../src/localAsrAudio'
import { ACTIVITY_SAMPLES } from '../src/recognize'
import { correctTimes, recognizeWhisper } from '../src/whisperTiming'

const HZ = 16000
const word = (text: string, start: number, end: number | null): Chunk => ({ text, timestamp: [start, end] })
/** Audio with sound in the given stretches. */
function audio(seconds: number, ...spans: [number, number][]) {
  const samples = new Float32Array(seconds * HZ)
  for (const [from, to] of spans)
    for (let i = Math.round(from * HZ); i < Math.round(to * HZ); i++) samples[i] = i % 2 ? 0.1 : -0.1
  return samples
}
const sound = (...spans: [number, number][]) => audio(3, ...spans)
const times = (chunks: Chunk[]) =>
  chunks.flatMap((c) => c.timestamp).map((x) => (x === null ? null : Math.round(x * 100)))
/** Hears speech wherever there is sound. */
const activity = async (samples: Float32Array) =>
  Float32Array.from({ length: Math.floor(samples.length / ACTIVITY_SAMPLES) }, (_, i) =>
    Math.abs(samples[i * ACTIVITY_SAMPLES + 256]) > 0.01 ? 1 : 0,
  )
const place = (chunks: Chunk[], seconds: number, lost: number[] = []) =>
  alignedWords(chunks, { start: 0, end: seconds, from: 0, to: seconds }, 's', lost).map((w) => w.text)

test('Base hears words too early and Tiny too late, each by its own amount', () => {
  const words = [word('a', 1, 1.2), word('b', 1.2, 1.5)]
  assert.deepEqual(times(correctTimes(words, sound([1, 1.56]), 'base')), [106, 126, 126, 156])
  // Tiny places a word after a pause well. Only the words that follow are late.
  assert.deepEqual(times(correctTimes(words, sound([1, 1.44]), 'tiny')), [100, 114, 114, 144])
  assert.deepEqual(times(words), [100, 120, 120, 150], 'the input stays as it is')
  const open = [word('a', 1, 1.2), word('b', 1.2, null)]
  assert.deepEqual(times(correctTimes(open, sound(), 'base')), [106, 126, 126, null])
  const later = [...words, word('c', 2, 2.2), word('d', 2.2, 2.4)]
  assert.deepEqual(times(correctTimes(later, sound(), 'tiny')), [100, 114, 114, 144, 200, 214, 214, 234])
})

test('corrected words stay inside the audio, in order and apart', () => {
  for (const model of ['tiny', 'base'] as const) {
    const edges = [0, 0.04, 0.06, 0.1, 0.3, 1.5, 2.88, 2.92, 2.96, 2.98, 3]
    const words = edges.slice(1).map((end, i) => word('w' + i, edges[i], end))
    const out = correctTimes(words, sound([0, 3]), model)
    out.forEach(({ timestamp: [a, b] }, i) => {
      assert.ok(a >= 0 && b! > a && b! <= 3, `${model} ${i}: ${a} ${b}`)
      if (i) assert.ok(a >= out[i - 1].timestamp[1]! - 1e-9, `${model} ${i} overlaps`)
    })
    assert.equal(place(out, 3).length, words.length, 'no two words become one')
    // Times that collapsed to a point after the audio are detected later.
    const after = [word('a', 3, 3), word('b', 30, 30)]
    assert.deepEqual(times(correctTimes(after, sound(), model)), [300, 300, 3000, 3000])
  }
})

test('a word without a length gets none, so that its place still counts as unknown', () => {
  const heard = sound([0.2, 3])
  for (const model of ['tiny', 'base'] as const)
    for (let tick = 30; tick < 148; tick++) {
      const at = tick / 50
      const words = [word('one', 0.2, 0.5), word('two', at, at), word('three', at, at)]
      const out = correctTimes(words, heard, model)
      for (const { timestamp } of out.slice(1)) assert.equal(timestamp[0], timestamp[1], `${model} ${at}`)
      const lost: number[] = []
      assert.equal(place(out, 3, lost).join(' ').includes('two') || lost.length > 0, true, `${model} ${at}`)
    }
})

test('a word before one of unknown place does not grow towards it', () => {
  const words = [
    word('one', 5.3, 5.62),
    word('two', 6.16, 6.16),
    word('three', 6.16, 6.16),
    word('four', 7.2, 7.6),
  ]
  const lost = (chunks: Chunk[]) => {
    const at: number[] = []
    place(chunks, 9, at)
    return at.length
  }
  assert.equal(lost(words), 1)
  assert.equal(lost(correctTimes(words, audio(9, [5.3, 6.9], [7.2, 7.6]), 'base')), 1, 'still marked')
})

test('a word before a pause ends with its sound', () => {
  const words = [word('a', 0.4, 0.7), word('b', 2.2, 2.4)]
  const heard = sound([0.4, 0.94], [2.2, 2.6])
  assert.deepEqual(times(correctTimes(words, heard, 'base')), [46, 94, 226, 260])
  // Long voice after a word belongs to words that are missing.
  assert.equal(times(correctTimes(words, sound([0.4, 2.6]), 'base'))[1], 106)
  // The next word limits it, and silence does not make a word longer.
  const near = [word('a', 0.4, 0.7), word('b', 0.9, 1.2)]
  assert.equal(times(correctTimes(near, sound([0.4, 1.3]), 'base'))[1], 96)
  assert.equal(times(correctTimes(words, sound([0.4, 0.7]), 'base'))[1], 76)
  // The end never moves back, not even by a rounding step.
  for (let tick = 30; tick < 100; tick++) {
    const end = tick / 50 + 0.00002
    const [[a, b]] = correctTimes([word('a', 0.2, end)], sound(), 'base').map((c) => c.timestamp)
    assert.ok(b! >= end + 0.06 - 1e-9 && b! > a, String(tick))
  }
})

test('a pass whose times collapsed is read again', async () => {
  const samples = audio(30, [0.5, 29.5])
  let passes = 0
  const decode = async (s: Float32Array) => {
    passes++
    const seconds = s.length / HZ
    const chunks =
      s.length === samples.length
        ? Array.from({ length: 19 }, (_, i) => word('x' + i, 29.98, 29.98))
        : Array.from({ length: Math.floor(seconds) }, (_, i) => word('y' + i, i, i + 1))
    return { text: chunks.map((c) => c.text).join(' '), chunks }
  }
  const { chunks, unread } = await recognizeWhisper(samples, undefined, decode, activity, 'base')
  assert.equal(passes, 3)
  assert.ok(chunks.length > 25 && chunks.every((c) => c.text.startsWith('y')))
  assert.deepEqual(unread, [])
  assert.deepEqual(times(chunks.slice(0, 1)), [6, 106], 'its times are corrected')
})

test('voice without words is still marked next to a word that became longer', async () => {
  const samples = audio(8, [0.5, 4])
  const chunks = [word('a', 0.44, 1.44), word('b', 2.6, 3.94)]
  const decode = async (s: Float32Array) =>
    s.length === samples.length ? { text: 'a b', chunks } : { text: '', chunks: [] }
  const result = await recognizeWhisper(samples, undefined, decode, activity, 'base')
  assert.deepEqual(result.unread, [[1.44, 2.6]])
  assert.equal(times(result.chunks)[1], 180)
})

test('quiet speech is raised before its end is looked for', async () => {
  const samples = audio(3, [0.4, 0.94], [2.2, 2.6]).map((x) => x / 20)
  const chunks = [word('a', 0.4, 0.7), word('b', 2.2, 2.4)]
  const result = await recognizeWhisper(
    samples,
    undefined,
    async () => ({ text: 'a b', chunks }),
    activity,
    'base',
  )
  assert.deepEqual(times(result.chunks), [46, 94, 226, 260])
})
