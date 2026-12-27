import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPlan, edit, initial, tokenize, type Token } from '../src/edl'
import { createMixer } from '../src/mix'
import type { Track } from '../src/project'
import { fromTrack, reorderParagraphs, renderTrack } from '../src/sequence'
import type { AudioSource } from '../src/source'

const RATE = 8000
/** Steady room noise. Every recording has its own. */
function noise(seconds: number, seed: number, level = 0.1, rate = RATE) {
  let x = seed
  return Float32Array.from({ length: Math.round(seconds * rate) }, () => {
    x = (x * 1103515245 + 12345) % 2147483648
    return level * ((2 * x) / 2147483648 - 1)
  })
}
function recording(pcm: Float32Array, sampleRate = RATE): AudioSource {
  return {
    sampleRate,
    length: pcm.length,
    numberOfChannels: 1,
    duration: pcm.length / sampleRate,
    peaks: new Float32Array(),
    read: async (a, b) => [pcm.slice(a, b)],
  }
}
const track = (pcm: Float32Array, rate = RATE) =>
  ({ buffer: recording(pcm, rate), duration: pcm.length / rate, title: 'x' }) as unknown as Track
const db = (pcm: Float32Array, at: number, half: number) => {
  const part = pcm.subarray(Math.max(0, at - half), at + half)
  return 10 * Math.log10(part.reduce((s, v) => s + v * v, 0) / part.length + 1e-12)
}
const words = (list: [string, number, number][], end: number) =>
  tokenize(
    list.map(([text, start, end]) => ({ text, start, end, speaker: 'A' })),
    end,
  )
async function render(t: Track, tokens: Token[]) {
  const mix = createMixer(t.buffer, buildPlan(tokens, t.duration).clips)
  return { mix, pcm: (await mix.read(0, mix.length))[0] }
}

test('the room noise does not drop out where paragraphs or recordings are joined', async () => {
  // Pieces from the middle of each recording, so there is sound beyond their edges.
  const sequence = Array.from({ length: 61 }, (_, i) => ({
    asset: i % 2,
    start: 1 + i * 0.3,
    end: 1.1 + i * 0.3,
  }))
  for (const rate of [RATE, 6000]) {
    const t = renderTrack([track(noise(21, 1)), track(noise(21, 2, 0.1, rate), rate)], sequence)
    const mix = createMixer(t.buffer, [{ start: 0, end: 6.1 }])
    const [pcm] = await mix.read(0, mix.length)
    assert.equal(mix.length, 6.1 * RATE)
    const level = (ms: number) => {
      let sum = 0
      for (let n = 1; n <= 60; n++) sum += 10 ** (db(pcm, Math.round((n * 0.1 + ms / 1000) * RATE), 8) / 10)
      return 10 * Math.log10(sum / 60)
    }
    for (const ms of [-10, -5, -1, 0, 1, 5, 10])
      assert.ok(Math.abs(level(ms) - level(40)) < 1.5, [rate, ms, level(ms), level(40)].join(' '))
    // Seeking gives exactly the same sound.
    for (let i = 0.9 * RATE; i < 1.1 * RATE; i += 37)
      assert.deepEqual((await mix.read(i, i + 37))[0], pcm.slice(i, i + 37))
  }
})

test('a join continues each recording, and never the piece on the other side', async () => {
  const a = new Float32Array(3 * RATE).fill(0.5)
  const b = new Float32Array(3 * RATE).fill(0.25)
  const t = renderTrack(
    [track(a), track(b)],
    [
      { asset: 0, start: 1, end: 2 },
      { asset: 1, start: 1, end: 2 },
    ],
  )
  const mix = createMixer(t.buffer, [{ start: 0, end: 2 }])
  const [pcm] = await mix.read(0, mix.length)
  const h = 0.015 * RATE
  for (let i = -h; i < h; i++) {
    const angle = ((i + h) * Math.PI) / (2 * (2 * h - 1))
    const wanted = 0.5 * Math.cos(angle) + 0.25 * Math.sin(angle)
    assert.ok(Math.abs(pcm[RATE + i] - wanted) < 1e-6, String(i))
  }
  assert.equal(pcm[RATE - h - 1], 0.5)
  assert.equal(pcm[RATE + h], 0.25)
})

test('without sound beyond a join, both sides fade briefly instead of clicking', async () => {
  const flat = (v: number) => track(new Float32Array(RATE).fill(v))
  const t = renderTrack(
    [flat(0.5), flat(-0.5)],
    [
      { asset: 0, start: 0, end: 1 },
      { asset: 1, start: 0, end: 1 },
    ],
  )
  const mix = createMixer(t.buffer, [{ start: 0, end: 2 }])
  const [pcm] = await mix.read(0, mix.length)
  let step = 0
  for (let i = 1; i < pcm.length; i++) step = Math.max(step, Math.abs(pcm[i] - pcm[i - 1]))
  assert.ok(step < 0.04, String(step))
  assert.equal(pcm[RATE - 0.003 * RATE], 0.5)
  assert.equal(pcm[RATE + 0.003 * RATE], -0.5)
})

test('pieces of one recording are joined exactly like a cut in it', async () => {
  const one = track(noise(4, 7))
  for (const gap of [0.004, 0.02, 0.5]) {
    const joined = renderTrack(
      [one],
      [
        { asset: 0, start: 0.5, end: 1.5 },
        { asset: 0, start: 1.5 + gap, end: 2.5 + gap },
      ],
    )
    const a = createMixer(joined.buffer, [{ start: 0, end: 2 }])
    const b = createMixer(one.buffer, [
      { start: 0.5, end: 1.5 },
      { start: 1.5 + gap, end: 2.5 + gap },
    ])
    assert.equal(a.length, b.length)
    assert.deepEqual((await a.read(0, a.length))[0], (await b.read(0, b.length))[0])
  }
})

test('a removed first word of a moved paragraph is not heard at the join', async () => {
  const pcm = noise(12, 5, 0.02)
  const say = (from: number, to: number, hz: number) => {
    for (let i = Math.round(from * RATE); i < to * RATE; i++)
      pcm[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE)
  }
  // Only the word that will be removed has this tone.
  say(6, 6.6, 1000)
  const base = tokenize(
    [
      { text: 'One.', start: 0.5, end: 1, speaker: 'A' },
      { text: 'Two.', start: 3, end: 3.5, speaker: 'B' },
      { text: 'Well', start: 6, end: 6.6, speaker: 'C' },
      { text: 'three.', start: 7.2, end: 7.8, speaker: 'C' },
    ],
    12,
  )
  const moved = reorderParagraphs(fromTrack(base, 12), [2, 0, 1])
  const t = renderTrack([track(pcm)], moved.sequence)
  const index = moved.tokens.findIndex((w) => w.text === 'Well')
  const history = edit(
    { ...initial(moved.tokens), sequence: moved.sequence },
    { type: 'toggle', indices: [index] },
  )
  const { pcm: out } = await render(t, history.tokens)
  let loudest = 0
  for (const v of out) loudest = Math.max(loudest, Math.abs(v))
  assert.ok(loudest < 0.08, String(loudest))
})

test('a cut inside a pause fades slowly, one next to a word stays short', () => {
  const list: [string, number, number][] = [
    ['One', 0.2, 1],
    ['two', 1.05, 1.5],
    ['three', 1.55, 2],
    ['four.', 4, 5],
  ]
  const base = words(list, 6)
  const gap = base.findIndex((t) => t.kind === 'pause' && t.start === 2)
  const shorter = edit(initial(base), { type: 'rough', indices: [], gaps: [gap], keep: 0.3 })
  const soft = buildPlan(shorter.tokens, 6).clips
  assert.equal(soft.length, 2)
  assert.equal(soft[0].soft, undefined)
  assert.ok(Math.abs(soft[1].soft! - 0.08) < 1e-9)
  // 60 ms remain on each side. 40 ms of them are left alone next to the words.
  const tight = buildPlan(
    edit(initial(base), { type: 'rough', indices: [], gaps: [gap], keep: 0.12 }).tokens,
    6,
  )
  assert.ok(Math.abs(tight.clips[1].soft! - 0.02) < 1e-9)
  const word = edit(initial(base), { type: 'toggle', indices: [base.findIndex((t) => t.text === 'two')] })
  assert.equal(buildPlan(word.tokens, 6).clips[1].soft, undefined)
  // Voice without words could be in this pause.
  const voiced = shorter.tokens.map((t, i) => (i === gap ? { ...t, audible: true } : t))
  assert.equal(buildPlan(voiced, 6).clips[1].soft, undefined)
})

test('a slow fade between two noise levels has no sudden step', async () => {
  const pcm = noise(6, 9, 0.02)
  // An air conditioner starts during the pause.
  for (let i = 3 * RATE; i < pcm.length; i++) pcm[i] *= 4
  const base = words(
    [
      ['One.', 0.2, 2],
      ['Two.', 4, 5],
    ],
    6,
  )
  const gap = base.findIndex((t) => t.kind === 'pause' && t.start === 2)
  const { tokens } = edit(initial(base), { type: 'rough', indices: [], gaps: [gap], keep: 0.3 })
  const t = track(pcm)
  const { pcm: out, mix } = await render(t, tokens)
  assert.equal(mix.length, 4.3 * RATE)
  const seam = 2.15 * RATE
  const early = db(out, seam - 0.05 * RATE, 80)
  const late = db(out, seam + 0.05 * RATE, 80)
  const quiet = db(out, seam - 0.13 * RATE, 80)
  const loud = db(out, seam + 0.13 * RATE, 80)
  assert.ok(loud - quiet > 10)
  assert.ok(early > quiet + 1.5 && late < loud + 1, JSON.stringify({ quiet, early, late, loud }))
})

test('highlight export cannot crossfade the removed word back into a flattened pause', async () => {
  const { extractHighlights } = await import('../src/highlights')
  const { planPauseEdit } = await import('../src/autoPause')
  for (const before of [true, false]) {
    const a = before ? 2.3 : 1
    const samples = new Float32Array(5 * RATE)
    samples.fill(0.7, Math.round(a * RATE), Math.round((a + 0.5) * RATE))
    const original = track(samples)
    const tokens = words(
      [
        ['Today', 0, 1],
        ['um', a, a + 0.5],
        ['again', 2.8, 5],
      ],
      5,
    )
    const doc = fromTrack(tokens, 5)
    const action = await planPauseEdit(doc, [tokens.findIndex((t) => t.text === 'um')], original.buffer)
    assert.equal(action.type, 'compose')
    const clip = extractHighlights(action.document, [{ first: 0, last: 3 }])
    const asset = renderTrack([original], clip.sequence)
    const { pcm } = await render(asset, clip.tokens)
    assert.equal(pcm.length, 28000)
    assert.equal(pcm.filter((v) => v !== 0).length, 0)
    const { projectData, openDocument } = await import('../src/project')
    const { edlSchema } = await import('../src/job')
    const { capture } = await import('../src/sequence')
    const saved = { ...original, name: 'a.wav', hash: 'a'.repeat(64) }
    const copy = capture(clip, 0, clip.tokens.length - 1)
    const portable = JSON.parse(projectData(renderTrack([saved], copy.sequence), copy.tokens))
    assert.equal(edlSchema.safeParse(portable).success, true)
    const old = openDocument(portable, saved)
    assert.ok(old.sequence?.[1].noBorrow)
    const replay = await render(renderTrack([saved], old.sequence), old.tokens)
    assert.deepEqual(replay.pcm, pcm)
    portable.sequence[1].noBorrow = 'no'
    assert.throws(() => openDocument(portable, saved))
  }
})
