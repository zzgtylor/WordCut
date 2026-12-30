import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import voiceWords from '../public/voice/words.json'
import { buildPlan, edit, initial, tokenize, type Token } from '../src/edl'
import { makeTrack } from '../src/media'
import { createMixer } from '../src/mix'
import type { Track } from '../src/project'
import { fromTrack, reorderParagraphs, renderTrack } from '../src/sequence'
import type { AudioSource } from '../src/source'
import { encodeWav } from '../src/wav'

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

test('continuous Chinese words and split shared-timing characters do not borrow back the deleted character across a zero-gap boundary', async () => {
  const { applyTiming, fineTiming } = await import('../src/textTiming')
  // 1. Continuous ASR Chinese characters sharing exact boundaries: 今 (0..0.4), 嗯 (0.4..0.8), 天 (0.8..1.2)
  const samples1 = new Float32Array(Math.round(1.2 * RATE))
  samples1.fill(0.65, Math.round(0.4 * RATE), Math.round(0.8 * RATE))
  const t1 = track(samples1)
  const tok1 = words(
    [
      ['今', 0, 0.4],
      ['嗯', 0.4, 0.8],
      ['天', 0.8, 1.2],
    ],
    1.2,
  )
  const cut1 = edit(initial(tok1), { type: 'toggle', indices: [1] })
  const out1 = await render(t1, cut1.tokens)
  assert.equal(out1.mix.length, Math.round(0.8 * RATE))
  assert.equal(out1.pcm.filter((v) => Math.abs(v) > 1e-7).length, 0, 'deleted touching Mandarin syllable must not leak')

  // 2. Shared-timing word “就是这家” (0..1.0) split via Align words, then “是” (0.25..0.50) deleted
  const baseDoc = fromTrack(words([['就是这家', 0, 1]], 1), 1)
  const splitDoc = applyTiming(baseDoc, 0, 0, fineTiming(baseDoc, 0, 0))
  const samples2 = new Float32Array(RATE)
  samples2.fill(0.2, 0, Math.round(0.25 * RATE))
  samples2.fill(-0.75, Math.round(0.25 * RATE), Math.round(0.5 * RATE)) // deleted “是” has negative signal
  samples2.fill(0.2, Math.round(0.5 * RATE), RATE)
  const t2 = track(samples2)
  const cut2 = edit(initial(splitDoc.tokens), { type: 'toggle', indices: [1] })
  const out2 = await render(t2, cut2.tokens)
  assert.equal(out2.mix.length, Math.round(0.75 * RATE))
  assert.ok(out2.pcm.every((v) => v >= -1e-7), 'deleted sub-word after Align words must not be borrowed back')
})

test('language-independent co-boundary protection yields 0 sample diffs against zeroed cut on before.wav in preview and WAV, even when labels are redacted', async () => {
  const { buffer, duration } = await makeTrack(
    new File([await readFile('public/voice/before.wav')], 'voice.wav', { type: 'audio/wav' }),
  )
  try {
    const [raw] = await buffer.read(0, buffer.length)
    const cutFrom = Math.round(2.18 * buffer.sampleRate)
    const cutTo = Math.round(3.57 * buffer.sampleRate)
    // Verify before.wav actually contains audible speech right inside [2.18, 3.57]
    assert.ok(raw.subarray(cutFrom, cutFrom + 360).some((v) => Math.abs(v) > 0.005))
    assert.ok(raw.subarray(cutTo - 360, cutTo).some((v) => Math.abs(v) > 0.005))

    const zeroedPcm = raw.slice()
    zeroedPcm.fill(0, cutFrom, cutTo)
    const zeroedSource = recording(zeroedPcm, buffer.sampleRate)

    const base = tokenize(voiceWords, duration)
    const dropSet = new Set(['Sir', 'Frederick', "Leighton's", 'work'])
    const indices = base.flatMap((t, i) => (dropSet.has(t.text) ? [i] : []))
    assert.equal(indices.length, 4)

    const cutTokens = edit(initial(base), { type: 'toggle', indices }).tokens
    const redactedTokens = cutTokens.map((t) =>
      t.kind === 'word' ? { ...t, text: 'x', originalText: undefined, originalPart: undefined } : t,
    )

    for (const [label, variant] of [
      ['english', cutTokens],
      ['redacted', redactedTokens],
    ] as const) {
      const plan = buildPlan(variant, duration)
      assert.deepEqual(plan.cuts, [{ start: 2.18, end: 3.57 }], label)

      const mixReal = createMixer(buffer, plan.clips)
      const mixZero = createMixer(zeroedSource, plan.clips)
      assert.equal(mixReal.length, mixZero.length, label)
      const [pcmReal] = await mixReal.read(0, mixReal.length)
      const [pcmZero] = await mixZero.read(0, mixZero.length)
      let previewDiffs = 0
      for (let i = 0; i < pcmReal.length; i++) if (pcmReal[i] !== pcmZero[i]) previewDiffs++
      assert.equal(previewDiffs, 0, `${label}: preview mixer differed by ${previewDiffs} samples`)

      const wavReal = new DataView(await (await encodeWav(buffer, plan.clips)).arrayBuffer())
      const wavZero = new DataView(await (await encodeWav(zeroedSource, plan.clips)).arrayBuffer())
      assert.equal(wavReal.byteLength, wavZero.byteLength, label)
      let wavDiffs = 0
      for (let byte = 44; byte < wavReal.byteLength; byte += 2) {
        if (wavReal.getInt16(byte, true) !== wavZero.getInt16(byte, true)) wavDiffs++
      }
      assert.equal(wavDiffs, 0, `${label}: encoded WAV differed by ${wavDiffs} samples`)
    }
  } finally {
    buffer.dispose?.()
  }
})

test('cuts trimmed >=15ms outside the deleted word boundaries keep normal crossfade handles while <15ms trims stay protected', async () => {
  const { tuneCut } = await import('../src/trim')
  const base = words(
    [
      ['one.', 0, 1],
      ['removed.', 1, 2],
      ['two.', 2, 3],
    ],
    3,
  )
  const deleted = edit(initial(base), { type: 'toggle', indices: [1] }).tokens

  // Trimmed 60ms before first.start (0.94) and 75ms after last.end (2.075): neither 15ms handle touches [1, 2]
  const wideTrim = tuneCut(deleted, 3, 0, -60, 75)
  assert.equal(buildPlan(wideTrim, 3).clips[1].noBorrow, undefined)

  // Trimmed only 10ms outside [1, 2] (0.99..2.01): 15ms handles (0.99..1.005 and 1.995..2.01) still reach [1, 2]
  const tightTrim = tuneCut(deleted, 3, 0, -10, 10)
  assert.equal(buildPlan(tightTrim, 3).clips[1].noBorrow, true)
})

for (const rate of [8000, 44100, 48000]) {
  test(`protected room tone stays continuous, isolated and chunk independent at ${rate}`, async () => {
    const pcm = noise(3, 87, 0.035, rate)
    const ranges = [
      { start: 0, end: 1 },
      { start: 2, end: 3, noBorrow: true as const },
    ]
    const stereo = (samples: Float32Array): AudioSource => ({
      ...recording(samples, rate),
      numberOfChannels: 2,
      async read(a, b) {
        assert.ok(b <= rate || a >= 2 * rate)
        const left = samples.slice(a, b)
        return [left, left.map((v) => -v)]
      },
    })
    const mix = createMixer(stereo(pcm), ranges)
    assert.equal(mix.length, 2 * rate)
    const [left, right] = await mix.read(0, mix.length)
    const half = Math.round(rate * 0.001)
    assert.ok(Math.abs(db(left, rate, half) - db(left, rate / 2, rate / 4)) < 3)
    assert.deepEqual(
      right,
      left.map((v) => -v),
    )
    const muted = stereo(pcm.slice().fill(0, rate, 2 * rate))
    const control = createMixer(muted, ranges)
    for (let a = rate - 200; a < rate + 200; a += 17) {
      const chunk = await control.read(a, a + 17)
      assert.deepEqual(chunk, [left.slice(a, a + 17), right.slice(a, a + 17)])
    }
    const wav = async (s: AudioSource) => new Uint8Array(await (await encodeWav(s, ranges)).arrayBuffer())
    assert.deepEqual(await wav(stereo(pcm)), await wav(muted))
  })
}

test('a quiet real voice on either channel keeps the protected fade on both channels', async () => {
  const { buffer } = await makeTrack(
    new File([await readFile('public/voice/before.wav')], 'voice.wav', { type: 'audio/wav' }),
  )
  try {
    const rate = buffer.sampleRate
    const [voice] = await buffer.read(0, 3 * rate)
    const room = noise(3, 87, 0.035, rate)
    const ranges = [
      { start: 0, end: 1 },
      { start: 2, end: 3, noBorrow: true as const },
    ]
    const boundary = Math.round(rate * 2.3)
    const speech = voice.map((v) => v / 5)
    speech.set(speech.slice(boundary - rate, boundary), 0)
    const silent = new Float32Array(room.length)
    const tone = room.map((_, i) => 0.02 * Math.sin((880 * Math.PI * i) / rate))
    for (const channels of [
      [room, speech],
      [speech, room],
      [speech, speech.map((x) => -x)],
      [silent, room],
      [room, tone],
    ]) {
      const stereo = (planes: Float32Array[]) => ({
        ...recording(room, rate),
        numberOfChannels: 2,
        read: async (a: number, b: number) => planes.map((pcm) => pcm.slice(a, b)),
      })
      const mix = createMixer(stereo(channels), ranges)
      const muted = createMixer(stereo(channels.map((c) => c.slice().fill(0, rate, 2 * rate))), ranges)
      const fade = Math.round(rate * 0.0025)
      const actual = await mix.read(rate - fade, rate + fade)
      assert.deepEqual(actual, await muted.read(rate - fade, rate + fade))
      for (const [ch, values] of actual.entries()) {
        for (let i = -fade; i < fade; i++) {
          const u = (i < 0 ? -i : i + 1) / (fade + 1)
          const gain = u < 0.25 ? (8 * u * u) / 3 : u > 0.75 ? 1 - (8 * (1 - u) ** 2) / 3 : (8 * u - 1) / 6
          const sample = channels[ch][(i < 0 ? rate : 2 * rate) + i]
          assert.ok(Math.abs(values[i + fade] - sample * gain) < 1e-7)
        }
      }
    }
  } finally {
    buffer.dispose?.()
  }
})
