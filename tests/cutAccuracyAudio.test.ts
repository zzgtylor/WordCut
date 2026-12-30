import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import voiceWords from '../public/voice/words.json'
import {
  classifyCoArticulatedCut,
  readAcousticProfile,
  suggestEdges,
  suggestEdgesWithStrategy,
} from '../src/acoustics'
import { buildPlan, edit, initial, tokenize } from '../src/edl'
import { makeTrack } from '../src/media'
import { createMixer } from '../src/mix'
import { fromTrack } from '../src/sequence'
import type { AudioSource } from '../src/source'
import { cutDetails } from '../src/trim'
import { encodeWav } from '../src/wav'

function pcmSource(channels: Float32Array[], sampleRate: number): AudioSource {
  const length = channels[0].length
  return {
    sampleRate,
    numberOfChannels: channels.length,
    length,
    duration: length / sampleRate,
    peaks: new Float32Array(),
    read: async (a, b) => channels.map((c) => c.slice(a, b)),
  }
}

/** Deterministic unvoiced fricative burst (4.8–7.4 kHz inharmonic turbulent mix). */
function fricativeSample(t: number, peak = 0.01) {
  const raw =
    0.42 * Math.sin(2 * Math.PI * 5380 * t + 0.3) +
    0.35 * Math.sin(2 * Math.PI * 6670 * t + 1.1) +
    0.23 * Math.sin(2 * Math.PI * 7390 * t + 2.4)
  return peak * raw
}

function bandEnergy(pcm: Float32Array, sampleRate: number, fromSec: number, toSec: number) {
  const a = Math.max(0, Math.round(fromSec * sampleRate))
  const b = Math.min(pcm.length, Math.round(toSec * sampleRate))
  let sum = 0
  for (let i = a; i < b; i++) sum += pcm[i] * pcm[i]
  return sum
}

test('Prototype 1 (1A vs 1B vs 1C): 2ms RMS + ZCR + zero-crossing snap preserves unvoiced fricative onsets and codas under +-55ms ASR bias', async () => {
  const rate = 48000
  const duration = 3
  const n = duration * rate
  const left = new Float32Array(n)
  const right = new Float32Array(n)

  for (let i = 0; i < n; i++) {
    const t = i / rate
    let v = 0
    if (t < 0.995) {
      // Kept word 1 voiced vowel
      v = 0.26 * Math.sin(2 * Math.PI * 195 * t) + 0.08 * Math.sin(2 * Math.PI * 390 * t)
    } else if (t < 1.048) {
      // Kept word 1 unvoiced /s/ fricative coda spilling +48ms past early ASR end (1.000s)
      v = fricativeSample(t, 0.011)
    } else if (t < 1.15) {
      // True inter-word silence valley [1.048, 1.150]
      v = 0
    } else if (t < 1.83) {
      // Deleted middle filler word [1.150, 1.830]
      v = 0.22 * Math.sin(2 * Math.PI * 165 * t)
    } else if (t < 1.944) {
      // True inter-word silence valley [1.830, 1.944]
      v = 0
    } else if (t < 2.0) {
      // Kept word 2 Mandarin/English unvoiced fricative onset (/x/, /sh/, /s/) starting 56ms before late ASR start (2.000s)
      v = fricativeSample(t, 0.01)
    } else {
      // Kept word 2 voiced vowel
      v = 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.06 * Math.sin(2 * Math.PI * 440 * t)
    }
    left[i] = v
    right[i] = v * 0.96
  }

  const source = pcmSource([left, right], rate)
  const tokens = tokenize(
    [
      { text: 'works', speaker: 'A', start: 0, end: 1 },
      { text: 'uh', speaker: 'A', start: 1, end: 2 },
      { text: '先', speaker: 'A', start: 2, end: 3 },
    ],
    duration,
  )
  const doc = fromTrack(edit(initial(tokens), { type: 'toggle', indices: [1] }).tokens, duration)
  const cut = cutDetails(doc.tokens, duration)[0]

  const p1A = await suggestEdgesWithStrategy(doc, source, cut, '1A-peak-5ms')
  const p1B = await suggestEdgesWithStrategy(doc, source, cut, '1B-rms-2ms')
  const p1C = await suggestEdgesWithStrategy(doc, source, cut, '1C-rms-zcr-zc')
  const prod = await suggestEdges(doc, source, cut)
  assert.deepEqual(prod, p1C)

  // Verify acoustic profile captures high ZCR (>= 0.20) on the fricative onset [1.95, 1.99]
  const onsetProfile = await readAcousticProfile(source, 1.95, 1.99, 2)
  assert.ok(onsetProfile)
  assert.ok(onsetProfile.zcr.every((z) => z >= 0.2), `expected high ZCR on fricative, got ${onsetProfile.zcr[0]}`)

  // Measure ground-truth fricative coda [0.995, 1.048] & onset [1.944, 2.000] energy retention
  const gtCodaEnergy = bandEnergy(left, rate, 0.995, 1.048)
  const gtOnsetEnergy = bandEnergy(left, rate, 1.944, 2.0)
  const retention = (edges: { left: number; right: number }) => {
    const cutStart = 1 + edges.left / 1000
    const cutEnd = 2 + edges.right / 1000
    const codaKept = bandEnergy(left, rate, 0.995, Math.min(1.048, cutStart)) / gtCodaEnergy
    const onsetKept = bandEnergy(left, rate, Math.max(1.944, cutEnd), 2.0) / gtOnsetEnergy
    const fillerLeak =
      (bandEnergy(left, rate, 1.15, Math.max(1.15, cutStart)) +
        bandEnergy(left, rate, Math.min(1.83, cutEnd), 1.83)) /
      bandEnergy(left, rate, 1.15, 1.83)
    return { codaKept, onsetKept, fillerLeak }
  }

  const m1A = retention(p1A)
  const m1B = retention(p1B)
  const m1C = retention(p1C)

  console.log(
    '[Prototype 1 Metrics]',
    JSON.stringify({
      '1A_peak_5ms': { edges: p1A, ...m1A },
      '1B_rms_2ms': { edges: p1B, ...m1B },
      '1C_rms_zcr_zc': { edges: p1C, ...m1C },
    }),
  )

  // 1A bails out because fricative peak < 0.018, clipping ~90% of coda and 100% of onset
  assert.equal(p1A.left, 0)
  assert.equal(p1A.right, 0)
  assert.ok(m1A.codaKept < 0.2)
  assert.equal(m1A.onsetKept, 0)

  // 1B (RMS-only without ZCR) mistakes the low-RMS fricative onset for quiet valley and clips part of it
  assert.ok(m1B.onsetKept < 0.65, `RMS-only without ZCR clipped fricative onset: ${m1B.onsetKept}`)

  // 1C (2ms RMS + ZCR + zero-crossing snap) retains 100% of coda & onset with 0% deleted filler leak
  assert.ok(p1C.left >= 64 && p1C.left <= 90, `expected left in [64, 90], got ${p1C.left}`)
  assert.ok(p1C.right <= -72 && p1C.right >= -98, `expected right in [-98, -72], got ${p1C.right}`)
  assert.equal(m1C.codaKept, 1)
  assert.equal(m1C.onsetKept, 1)
  assert.equal(m1C.fillerLeak, 0)
})

test('Product Choice 1: classifyCoArticulatedCut quantifies preserve-phoneme, tight-cut, and flag-review policies on before.wav and valley cuts', async () => {
  const { buffer } = await makeTrack(
    new File([await readFile('public/voice/before.wav')], 'voice.wav', { type: 'audio/wav' }),
  )
  try {
    // 1. Real co-articulated English boundary at 2.18s ("whether" -> "Sir") and 3.57s ("work" -> "is")
    const seamLeft = await readAcousticProfile(buffer, 2.18 - 0.025, 2.18 + 0.16, 2)
    assert.ok(seamLeft)

    const preserve = classifyCoArticulatedCut(seamLeft, 'preserve-phoneme')
    const tight = classifyCoArticulatedCut(seamLeft, 'tight-cut')
    const review = classifyCoArticulatedCut(seamLeft, 'flag-review')

    console.log(
      '[Product Choice 1 Metrics @ before.wav 2.18s]',
      JSON.stringify({ preserve, tight, review }),
    )

    assert.equal(preserve.coArticulated, true)
    assert.equal(preserve.shiftMs, 0)
    assert.equal(preserve.noBorrow, true)
    assert.equal(preserve.needsReview, false)

    assert.equal(tight.coArticulated, true)
    assert.ok(tight.shiftMs >= 2 && tight.shiftMs <= 12, `expected bounded tight shift, got ${tight.shiftMs}`)
    assert.equal(tight.noBorrow, true)
    assert.equal(tight.needsReview, false)

    assert.equal(review.coArticulated, true)
    assert.equal(review.shiftMs, 0)
    assert.equal(review.noBorrow, true)
    assert.equal(review.needsReview, true)

    // 2. When a true silence valley exists (e.g. pause after "all" at 5.58s -> "and" at 6.06s), all policies use the valley without review
    const valley = await readAcousticProfile(buffer, 5.56 - 0.025, 5.56 + 0.18, 2)
    assert.ok(valley)
    for (const policy of ['preserve-phoneme', 'tight-cut', 'flag-review'] as const) {
      const res = classifyCoArticulatedCut(valley, policy)
      assert.equal(res.coArticulated, false, policy)
      assert.equal(res.needsReview, false, policy)
      assert.ok(res.shiftMs > 0, policy)
    }
  } finally {
    buffer.dispose?.()
  }
})

test('Prototype 2 (2A hard vs 2B linear 2.0ms vs 2C C1 2.5ms): smooth C1 micro-fade suppresses HF corner discontinuity with 0 borrowed samples', async () => {
  // 1. Corner acceleration benchmark on active step discontinuity (+0.45 -> -0.45) at 48 kHz and 8 kHz
  for (const [rate, minCornerGain] of [
    [48000, 15],
    [8000, 4.5],
  ] as const) {
    const pcm = new Float32Array(3 * rate)
    pcm.fill(0.45, 0, rate)
    pcm.fill(0.9, rate, 2 * rate) // deleted [1, 2) has distinct loud 0.9 marker
    pcm.fill(-0.45, 2 * rate, 3 * rate)

    const zeroed = pcm.slice()
    zeroed.fill(0, rate, 2 * rate)

    const src = pcmSource([pcm], rate)
    const zeroSrc = pcmSource([zeroed], rate)
    const ranges = [
      { start: 0, end: 1 },
      { start: 2, end: 3, noBorrow: true as const },
    ]

    const measure = async (microFade: 'hard' | 'linear' | 'c1') => {
      const mix = createMixer(src, ranges, { microFade })
      const mixZero = createMixer(zeroSrc, ranges, { microFade })
      const [out] = await mix.read(0, mix.length)
      const [outZero] = await mixZero.read(0, mixZero.length)
      let leaked = 0
      for (let i = 0; i < out.length; i++) if (out[i] !== outZero[i]) leaked++
      assert.equal(leaked, 0, `${microFade} @ ${rate}Hz leaked ${leaked} samples`)

      const seam = rate
      const win = Math.round(0.006 * rate)
      let maxD1 = 0
      let maxD2 = 0
      for (let i = seam - win; i <= seam + win; i++) {
        maxD1 = Math.max(maxD1, Math.abs(out[i] - out[i - 1]))
        maxD2 = Math.max(maxD2, Math.abs(out[i + 1] - 2 * out[i] + out[i - 1]))
      }
      return { maxD1, maxD2 }
    }

    const m2A = await measure('hard')
    const m2B = await measure('linear')
    const m2C = await measure('c1')
    const [defaultOut] = await createMixer(src, ranges).read(0, 2 * rate)
    const [c1Out] = await createMixer(src, ranges, { microFade: 'c1' }).read(0, 2 * rate)
    assert.deepEqual(defaultOut, c1Out)

    console.log(
      `[Prototype 2 Metrics @ ${rate}Hz]`,
      JSON.stringify({ '2A_hard_0ms': m2A, '2B_linear_2ms': m2B, '2C_c1_2.5ms': m2C }),
    )

    assert.ok(m2C.maxD1 < m2A.maxD1 / 20)
    if (rate === 8000) assert.ok(m2C.maxD1 < 0.035)
    assert.ok(
      m2B.maxD2 / m2C.maxD2 >= minCornerGain,
      `expected >=${minCornerGain}x lower corner acceleration at ${rate}Hz, got ${m2B.maxD2 / m2C.maxD2}`,
    )
  }
})

test('Differential Zero-Leak & Click-Free Oracle on real before.wav across multi-cut connected English speech in preview and WAV', async () => {
  const { buffer, duration } = await makeTrack(
    new File([await readFile('public/voice/before.wav')], 'voice.wav', { type: 'audio/wav' }),
  )
  try {
    const [raw] = await buffer.read(0, buffer.length)
    const base = tokenize(voiceWords, duration)
    // 4 disjoint tight co-boundary cuts in connected speech: 'grave', 'Sir..work', 'really', 'little'
    const targets = new Set(['grave', 'Sir', 'Frederick', "Leighton's", 'work', 'really', 'little'])
    const indices = base.flatMap((t, i) => (targets.has(t.text) ? [i] : []))
    assert.equal(indices.length, 7)

    const edited = edit(initial(base), { type: 'toggle', indices }).tokens
    const plan = buildPlan(edited, duration)
    assert.equal(plan.cuts.length, 4)

    const zeroedPcm = raw.slice()
    for (const c of plan.cuts) {
      zeroedPcm.fill(0, Math.round(c.start * buffer.sampleRate), Math.round(c.end * buffer.sampleRate))
    }
    const zeroedSource = pcmSource([zeroedPcm], buffer.sampleRate)

    const mixReal = createMixer(buffer, plan.clips)
    const mixZero = createMixer(zeroedSource, plan.clips)
    const [pcmReal] = await mixReal.read(0, mixReal.length)
    const [pcmZero] = await mixZero.read(0, mixZero.length)

    let previewDiffs = 0
    for (let i = 0; i < pcmReal.length; i++) if (pcmReal[i] !== pcmZero[i]) previewDiffs++
    assert.equal(previewDiffs, 0, `multi-cut preview leaked ${previewDiffs} deleted samples`)

    // Verify every cut seam in pcmReal is free of hard discontinuity clicks
    for (const clip of plan.clips.slice(1)) {
      const seam = Math.round(clip.offset * buffer.sampleRate)
      const seamStep = Math.abs(pcmReal[seam] - pcmReal[seam - 1])
      assert.ok(seamStep < 0.005, `unexpected seam step ${seamStep} at offset ${clip.offset}s`)
    }

    const wavReal = new DataView(await (await encodeWav(buffer, plan.clips)).arrayBuffer())
    const wavZero = new DataView(await (await encodeWav(zeroedSource, plan.clips)).arrayBuffer())
    assert.equal(wavReal.byteLength, wavZero.byteLength)
    let wavDiffs = 0
    for (let byte = 44; byte < wavReal.byteLength; byte += 2) {
      if (wavReal.getInt16(byte, true) !== wavZero.getInt16(byte, true)) wavDiffs++
    }
    assert.equal(wavDiffs, 0, `multi-cut WAV leaked ${wavDiffs} deleted samples`)
  } finally {
    buffer.dispose?.()
  }
})

for (const gap of [0, 0.05, 0.5]) {
  test('preview and WAV never borrow deleted stereo speech at gap ' + gap, async () => {
    const rate = 8000
    const tokens = tokenize(
      [
        { text: '今', start: 0, end: 1 - gap, speaker: 'A' },
        { text: '嗯', start: 1, end: 1.4, speaker: 'A' },
        { text: '天', start: 1.4 + gap, end: 2.4, speaker: 'A' },
      ],
      2.4,
    )
    const result = edit(initial(tokens), {
      type: 'toggle',
      indices: [tokens.findIndex((t) => t.text === '嗯')],
    })
    const { clips } = buildPlan(result.tokens, 2.4)
    const signal = new Float32Array(rate * 2.4).fill(0.65, rate, rate * 1.4)
    const source = pcmSource([signal, signal.map((x) => -x)], rate)
    const mixer = createMixer(source, clips)
    const preview = await mixer.read(0, mixer.length)
    const wav = new Int16Array(await (await encodeWav(source, clips)).arrayBuffer(), 44)
    assert.deepEqual(
      [...preview.map((c) => c.filter(Boolean).length), wav.filter(Boolean).length],
      [0, 0, 0],
    )
  })
}

async function assertDeletedSilence(samples: Float32Array, plan: ReturnType<typeof buildPlan>) {
  const source = pcmSource([samples], samples.length)
  const mix = createMixer(source, plan.clips)
  assert.equal(mix.length, Math.round(plan.total * samples.length))
  const [pcm] = await mix.read(0, mix.length)
  const wav = new Int16Array(await (await encodeWav(source, plan.clips)).arrayBuffer(), 44)
  assert.equal(wav.length, mix.length)
  assert.deepEqual([pcm.filter(Boolean).length, wav.filter(Boolean).length], [0, 0])
}

for (const rate of [8000, 44100, 48000])
  test('audible wave deletion at ' + rate, async () => {
    const { cutWave } = await import('../src/wave')
    const tokens = tokenize(
      [
        { text: 'a', start: 0, end: 0.2, speaker: 'A' },
        { text: 'b', start: 0.8, end: 1, speaker: 'A' },
      ],
      1,
    )
    tokens[1].audible = tokens[1].reviewBefore = true
    const from = 0.3,
      to = rate === 44100 ? 0.700005 : 0.7
    const { plan } = cutWave(fromTrack(tokens, 1), from, to)
    assert.deepEqual(plan.cuts, [{ start: from, end: to }])
    const samples = new Float32Array(rate)
    for (let i = Math.ceil(from * rate); i < Math.ceil(to * rate); i++)
      samples[i] = 0.65 * Math.sin((2 * Math.PI * 440 * i) / rate)
    await assertDeletedSilence(samples, plan)
    assert.equal(plan.clips[1].noBorrow, true)
  })

test('cumulative sample rounding never reaches the next deleted half-open interval', async () => {
  const times = [0, 0.2, 0.405, 0.6, 0.8, 1]
  const tokens = tokenize(
    times.slice(1).map((end, i) => ({ start: times[i], end, text: 'word', speaker: 'A' })),
    1,
  )
  tokens[1].deleted = tokens[3].deleted = true
  const samples = new Float32Array(44100)
  samples[26460] = 0.99
  await assertDeletedSilence(samples, buildPlan(tokens, 1))
})
