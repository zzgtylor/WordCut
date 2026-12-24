import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanTrack } from '../src/cleanTrack'
import { buildPlan, edit, initial, tokenize } from '../src/edl'
import { createMixer } from '../src/mix'
import type { Track } from '../src/project'
import { fromTrack, join } from '../src/sequence'
import { loudnessMeter } from '../src/soundCleanup'
import type { AudioSource } from '../src/source'

const RATE = 24000
function noise(length: number, seed: number, level: number) {
  let x = seed
  return Float32Array.from({ length }, () => {
    x = (x * 1103515245 + 12345) % 2147483648
    return level * ((2 * x) / 2147483648 - 1)
  })
}
/** Two seconds of tone, one second of pause, over steady noise. */
function talk(seconds: number, level: number, hiss: number, seed: number) {
  return noise(seconds * RATE, seed, hiss).map((v, i) => {
    const t = i / RATE
    return t % 3 < 2 ? v + level * Math.sin(2 * Math.PI * 500 * t) : v
  })
}
function track(planes: Float32Array[]): Track {
  const buffer: AudioSource = {
    sampleRate: RATE,
    length: planes[0].length,
    numberOfChannels: planes.length,
    duration: planes[0].length / RATE,
    peaks: new Float32Array(),
    read: async (a, b) => planes.map((p) => p.slice(a, b)),
  }
  return { buffer, duration: buffer.duration, title: 'x' } as unknown as Track
}
const words = (seconds: number) =>
  tokenize(
    Array.from({ length: seconds / 3 }, (_, i) => ({
      text: 'Word' + i,
      start: 3 * i,
      end: 3 * i + 2,
      speaker: 'A',
    })),
    seconds,
  )
async function heard(buffer: AudioSource, plan: ReturnType<typeof buildPlan>) {
  const mix = createMixer(buffer, plan.clips)
  return mix.read(0, mix.length)
}
const loudness = (planes: Float32Array[]) => {
  const meter = loudnessMeter(RATE, planes.length)
  meter.add(planes)
  return meter.result()
}
const level = (p: Float32Array, from: number, to: number) => {
  const part = p.subarray(Math.round(from * RATE), Math.round(to * RATE))
  return 10 * Math.log10(part.reduce((s, v) => s + v * v, 0) / part.length)
}

test('recordings of different volume end at the same loudness', async () => {
  const quiet = [talk(12, 0.02, 0, 1), talk(12, 0.02, 0, 1)]
  const loud = [talk(12, 0.5, 0, 2)]
  const doc = join([fromTrack(words(12), 12), fromTrack(words(12), 12, 1)])
  const plan = buildPlan(doc.tokens, 24)
  const { buffer } = await cleanTrack(
    [track(quiet), track(loud)],
    { ...doc, plan },
    { noise: false, loudness: true },
  )
  const out = await heard(buffer, plan)
  assert.equal(out.length, 2)
  const half = 12 * RATE
  assert.ok(Math.abs(loudness(out.map((p) => p.slice(0, half))) + 16) < 0.5)
  assert.ok(Math.abs(loudness(out.map((p) => p.slice(half))) + 16) < 0.5)
})

test('the loudness is that of the cleaned sound, also in a very noisy recording', async () => {
  const tokens = words(12)
  const plan = buildPlan(tokens, 12)
  // The noise is only about 3 dB below the voice.
  const noisy = track([talk(12, 0.05, 0.043, 6)])
  const { buffer } = await cleanTrack([noisy], { tokens, plan }, { noise: true, loudness: true })
  const [out] = await heard(buffer, plan)
  const result = loudness([out, out])
  assert.ok(Math.abs(result + 16) < 0.5, String(result))
})

test('a mono recording plays as loud as a stereo one', async () => {
  const tokens = words(12)
  const plan = buildPlan(tokens, 12)
  const { buffer } = await cleanTrack(
    [track([talk(12, 0.05, 0, 1)])],
    { tokens, plan },
    { noise: false, loudness: true },
  )
  const [out] = await heard(buffer, plan)
  assert.ok(Math.abs(loudness([out, out]) + 16) < 0.5)
})

test('each recording is compared with its own pauses, also after cuts and moves', async () => {
  const doc = join([fromTrack(words(12), 12, 1), fromTrack(words(12), 12)])
  // A removed word and a pause that ends inside the piece.
  const { tokens } = edit(
    { ...initial(doc.tokens), sequence: doc.sequence },
    { type: 'toggle', indices: [2] },
  )
  const plan = buildPlan(tokens, 24)
  const assets = [track([talk(12, 0.2, 0.002, 3)]), track([talk(12, 0.2, 0.05, 4)])]
  const how = { noise: true, loudness: false }
  const { buffer, noisy } = await cleanTrack(assets, { tokens, sequence: doc.sequence, plan }, how)
  assert.equal(noisy, 0)
  const raw = await cleanTrack(
    assets,
    { tokens, sequence: doc.sequence, plan },
    { noise: false, loudness: false },
  )
  const read = async (s: AudioSource) => (await s.read(0, s.length))[0]
  const [before, after] = [await read(raw.buffer), await read(buffer)]
  for (const at of [5, 17]) {
    const drop = level(before, at + 0.2, at + 0.8) - level(after, at + 0.2, at + 0.8)
    assert.ok(drop > 10 && drop < 14, at + ': ' + drop)
  }
  assert.ok(Math.abs(level(before, 18.2, 19.8) - level(after, 18.2, 19.8)) < 0.3)
})

test('recordings without a usable pause are counted and left as they are', async () => {
  const tokens = tokenize([{ text: 'All.', start: 0, end: 6, speaker: 'A' }], 6)
  const plan = buildPlan(tokens, 6)
  const source = track([talk(6, 0.2, 0.02, 1)])
  const { buffer, noisy } = await cleanTrack([source], { tokens, plan }, { noise: true, loudness: false })
  assert.equal(noisy, 1)
  assert.deepEqual(await buffer.read(0, 9999), await source.buffer.read(0, 9999))
})

test('voice without words is not mistaken for background', async () => {
  const tokens = words(12).map((t) => (t.kind === 'pause' ? { ...t, audible: true } : t))
  const plan = buildPlan(tokens, 12)
  const { noisy } = await cleanTrack(
    [track([talk(12, 0.2, 0.02, 1)])],
    { tokens, plan },
    { noise: true, loudness: false },
  )
  assert.equal(noisy, 1)
})

test('silence is not amplified, and a very quiet recording only up to a limit', async () => {
  const tokens = words(6)
  const plan = buildPlan(tokens, 6)
  const how = { noise: false, loudness: true }
  const silent = await cleanTrack([track([new Float32Array(6 * RATE)])], { tokens, plan }, how)
  assert.ok((await silent.buffer.read(0, 100))[0].every((v) => v === 0))
  const faint = await cleanTrack([track([talk(6, 0.001, 0, 1)])], { tokens, plan }, how)
  const [out] = await faint.buffer.read(0, 2 * RATE)
  assert.ok(Math.abs(level(out, 0.5, 1.5) - 10 * Math.log10(0.001 ** 2 / 2) - 20) < 0.1)
})

test('measuring can be canceled', async () => {
  const controller = new AbortController()
  controller.abort()
  const tokens = words(6)
  const args = [[track([talk(6, 0.1, 0.01, 1)])], { tokens, plan: buildPlan(tokens, 6) }] as const
  for (const how of [
    { noise: true, loudness: false },
    { noise: false, loudness: true },
  ])
    await assert.rejects(cleanTrack([...args[0]], args[1], how, controller.signal), { name: 'AbortError' })
})

test('the export uses the original quality, cleans it and closes what it opened', async () => {
  const { finishedAudio } = await import('../src/exportAudio')
  const tokens = words(12)
  const plan = buildPlan(tokens, 12)
  const full = track([talk(12, 0.05, 0.02, 1), talk(12, 0.05, 0.02, 1)])
  let open = 0
  const editing = track([talk(12, 0.05, 0.02, 1)])
  editing.buffer.original = {
    sampleRate: RATE,
    numberOfChannels: 2,
    open: () => {
      open++
      return { ...full.buffer, dispose: () => open-- }
    },
  }
  const how = { noise: true, loudness: true }
  for (const original of [true, false]) {
    const result = await finishedAudio(editing, { tokens, plan }, original, how)
    assert.equal(open, original ? 1 : 0)
    assert.equal(result.buffer.numberOfChannels, original ? 2 : 1)
    const planes = await heard(result.buffer, plan)
    const both = planes.length === 2 ? planes : [planes[0], planes[0]]
    assert.ok(Math.abs(loudness(both) + 16) < 0.5)
    result.close()
    assert.equal(open, 0)
  }
  // Nothing stays open after a cancellation.
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(finishedAudio(editing, { tokens, plan }, true, how, controller.signal), {
    name: 'AbortError',
  })
  assert.equal(open, 0)
  // Without any option the sound is untouched.
  const plain = await finishedAudio(editing, { tokens, plan }, false, { noise: false, loudness: false })
  assert.equal(plain.buffer, editing.buffer)
})

test('the comparison plays words and a pause of the edited recording', async () => {
  const { comparisonRange } = await import('../src/exportAudio')
  const tokens = words(60)
  // The first 30 seconds are removed. Times are on the edited clock.
  const indices = tokens.flatMap((t, i) => (t.end <= 30 ? [i] : []))
  const plan = buildPlan(edit(initial(tokens), { type: 'toggle', indices }).tokens, 60)
  const { start, end } = comparisonRange(tokens, plan)
  assert.ok(start >= 0 && end <= plan.total)
  assert.ok(Math.abs(end - start - 8) < 1e-9)
  const short = words(3)
  assert.deepEqual(comparisonRange(short, buildPlan(short, 3)), { start: 0, end: 3 })
  // A long talk before the first pause: the pause is inside.
  const late = tokenize(
    [
      { text: 'Long', start: 0, end: 40, speaker: 'A' },
      { text: 'talk.', start: 42, end: 60, speaker: 'A' },
    ],
    60,
  )
  const range = comparisonRange(late, buildPlan(late, 60))
  assert.ok(range.start < 39 && range.end > 42)
})
