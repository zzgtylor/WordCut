import assert from 'node:assert/strict'
import test from 'node:test'
import type { AudioSource } from '../src/source'
import { CEILING, loudnessMeter, measureNoise, polish } from '../src/soundCleanup'

const RATE = 24000
function source(planes: Float32Array[], sampleRate = RATE): AudioSource {
  const length = planes[0].length
  return {
    sampleRate,
    length,
    numberOfChannels: planes.length,
    duration: length / sampleRate,
    peaks: new Float32Array(),
    async read(a, b) {
      assert.ok(a >= 0 && b <= length && a <= b, 'read outside the recording')
      return planes.map((p) => p.slice(a, b))
    },
  }
}
function noise(length: number, seed: number, level: number) {
  let x = seed
  return Float32Array.from({ length }, () => {
    x = (x * 1103515245 + 12345) % 2147483648
    return level * ((2 * x) / 2147483648 - 1)
  })
}
/** Something like a voice: a buzzing tone with a changing pitch, two seconds on, one off. */
function voice(length: number, rate = RATE) {
  let phase = 0
  return Float32Array.from({ length }, (_, i) => {
    const t = i / rate
    phase += (2 * Math.PI * (140 + 30 * Math.sin(2 * t))) / rate
    if (t % 3 >= 2) return 0
    let v = 0
    for (let n = 1; n < 20; n++) v += Math.sin(n * phase) / n
    return 0.12 * v * (0.6 + 0.4 * Math.sin(14 * t))
  })
}
const pauses = (seconds: number) =>
  Array.from({ length: Math.floor(seconds / 3) }, (_, i) => ({ start: 3 * i + 2, end: 3 * i + 3 }))
const power = (p: Float32Array, from = 0, to = p.length) => {
  let sum = 0
  for (let i = from; i < to; i++) sum += p[i] * p[i]
  return sum / (to - from)
}
const db = (ratio: number) => 10 * Math.log10(ratio)
const all = (s: AudioSource) => s.read(0, s.length)
const mixed = (a: Float32Array, b: Float32Array) => a.map((v, i) => v + b[i])

test('noise between the words drops by about 12 dB and the voice stays', async () => {
  const clean = voice(12 * RATE)
  const hiss = noise(clean.length, 3, 0.03)
  const input = source([mixed(clean, hiss)])
  const profile = await measureNoise(input, pauses(12))
  assert.ok(profile)
  const [out] = await all(polish(input, { noise: profile }))
  assert.equal(out.length, clean.length)
  const quiet = [52800, 67200] as const
  const drop = db(power(hiss, ...quiet) / power(out, ...quiet))
  assert.ok(drop > 10 && drop < 14, String(drop))
  const speech = [2400, 45600] as const
  const error = (p: Float32Array) =>
    power(
      p.map((v, i) => v - clean[i]),
      ...speech,
    )
  const before = db(power(clean, ...speech) / error(mixed(clean, hiss)))
  const after = db(power(clean, ...speech) / error(out))
  assert.ok(after > before + 3, [before, after].join(' '))
  assert.ok(Math.abs(db(power(out, ...speech) / power(clean, ...speech))) < 0.5)
})

test('a recording without noise comes out unchanged', async () => {
  const clean = voice(6 * RATE)
  const input = source([clean, clean.map((v) => -0.5 * v)])
  const profile = await measureNoise(input, pauses(6))
  const planes = await all(polish(input, { noise: profile }))
  planes.forEach((plane, c) => {
    const wanted = c ? -0.5 : 1
    // Only a rumble below the voice is removed.
    for (let i = RATE / 2; i < RATE; i++)
      assert.ok(Math.abs(plane[i] - wanted * clean[i]) < 0.01, c + ' ' + i)
  })
})

test('seeking anywhere gives exactly the samples of a continuous read', async () => {
  for (const rate of [16000, 24000, 48000]) {
    const pcm = mixed(voice(4 * rate, rate), noise(4 * rate, 5, 0.02))
    const input = source([pcm, noise(4 * rate, 6, 0.02), pcm], rate)
    const profile = await measureNoise(input, pauses(4).concat({ start: 2, end: 3 }))
    const s = polish(input, { noise: profile, gain: 5 })
    assert.deepEqual([s.length, s.numberOfChannels, s.sampleRate], [input.length, 3, rate])
    const whole = await all(s)
    for (const [a, b] of [
      [0, 1],
      [0, 700],
      [12345, 12999],
      [2 * rate - 3, 2 * rate + 9000],
      [s.length - 5, s.length],
      [777, 777],
    ]) {
      const part = await s.read(a, b)
      part.forEach((plane, c) => assert.deepEqual(plane, whole[c].slice(a, b), [rate, a, b, c].join(' ')))
    }
  }
})

test('too little silence gives no profile instead of a guess', async () => {
  const input = source([mixed(voice(6 * RATE), noise(6 * RATE, 3, 0.03))])
  assert.equal(await measureNoise(input, []), undefined)
  assert.equal(await measureNoise(input, [{ start: 2, end: 2.3 }]), undefined)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(measureNoise(input, pauses(6), controller.signal), { name: 'AbortError' })
})

test('a cough in one pause does not count as noise', async () => {
  const pcm = noise(30 * RATE, 3, 0.01)
  const quiet = pauses(30)
  const before = await measureNoise(source([pcm]), quiet)
  for (let i = 2.3 * RATE; i < 2.6 * RATE; i++) pcm[i] *= 60
  const after = await measureNoise(source([pcm]), quiet)
  const ratio = (a: Float32Array, b: Float32Array) =>
    a.reduce((s, v) => s + v, 0) / b.reduce((s, v) => s + v, 0)
  assert.ok(Math.abs(db(ratio(after!.power, before!.power))) < 0.7)
})

test('loudness matches the reference values of the broadcast standard', () => {
  const tone = (rate: number, level: number, seconds = 5) =>
    Float32Array.from(
      { length: rate * seconds },
      (_, i) => level * Math.sin((2 * Math.PI * 997 * i) / rate),
    )
  for (const rate of [24000, 44100, 48000]) {
    const loud = 10 ** (-23 / 20)
    const measure = (...planes: Float32Array[]) => {
      const meter = loudnessMeter(rate, planes.length)
      for (let i = 0; i < planes[0].length; i += 7001) meter.add(planes.map((p) => p.subarray(i, i + 7001)))
      return meter.result()
    }
    // EBU Tech 3341, case 1: a stereo tone at -23 dBFS reads -23 LUFS.
    assert.ok(Math.abs(measure(tone(rate, loud), tone(rate, loud)) + 23) < 0.1, String(rate))
    // One channel alone is 3 dB lower.
    assert.ok(Math.abs(measure(tone(rate, loud)) + 26) < 0.1)
    // Long pauses do not count.
    const gap = new Float32Array(rate * 10)
    const long = new Float32Array(rate * 15)
    long.set(tone(rate, loud))
    long.set(gap, rate * 5)
    assert.ok(Math.abs(measure(long, long) + 23) < 0.2)
    assert.equal(measure(gap), -Infinity)
  }
})

test('more volume never clips, and leaves everything below the limit in proportion', async () => {
  const pcm = voice(3 * RATE)
  pcm[RATE] = 0.9
  pcm[RATE + 1] = -0.9
  const [out] = await all(polish(source([pcm]), { gain: 4 }))
  let peak = 0
  for (const v of out) peak = Math.max(peak, Math.abs(v))
  assert.ok(peak <= CEILING + 1e-6, String(peak))
  assert.ok(peak > CEILING - 0.02)
  // Far from anything loud the volume is exactly the requested one.
  const soft = pcm.map((v) => v * 0.1)
  const [plain] = await all(polish(source([soft]), { gain: 4 }))
  for (let i = 0; i < soft.length; i += 11)
    if (Math.abs(i - RATE) > RATE / 4) assert.ok(Math.abs(plain[i] - 4 * soft[i]) < 1e-6)
})

test('surround sound is weighted like in the broadcast standard, without the bass channel', () => {
  const rate = 48000
  const tone = Float32Array.from(
    { length: 3 * rate },
    (_, i) => 0.1 * Math.sin((2 * Math.PI * 997 * i) / rate),
  )
  const alone = (channel: number, count: number) => {
    const meter = loudnessMeter(rate, count)
    meter.add(
      Array.from({ length: count }, (_, c) => (c === channel ? tone : new Float32Array(tone.length))),
    )
    return meter.result()
  }
  const front = alone(0, 2)
  const side = front + 10 * Math.log10(1.41)
  for (const [count, expected] of [
    [4, [front, front, side, side]],
    [5, [front, front, front, side, side]],
    [6, [front, front, front, -Infinity, side, side]],
    [8, [front, front, front, -Infinity, side, side, side, side]],
  ] as const)
    expected.forEach((level, channel) => {
      const measured = alone(channel, count)
      assert.ok(
        measured === level || Math.abs(measured - level) < 0.01,
        `${channel + 1}/${count}: ${measured}`,
      )
    })
})
