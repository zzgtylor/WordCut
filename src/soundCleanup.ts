import type { Range } from './edl'
import type { AudioSource } from './source'
import { spread } from './voicePrints'

/** Mean power of the background in every band, summed over the channels. */
export type NoiseProfile = { size: number; power: Float32Array }
/** Common for podcasts. */
export const TARGET_LUFS = -16
export const CEILING = 10 ** (-1.5 / 20)
/** Leave a little of the room. Digital silence between words sounds broken. */
const FLOOR = 0.25
/** Random noise can be this much above its mean without being a voice. */
const MARGIN = 1.6
const TIME = 4
const BANDS = 2
const STEP = 32768

/** In-place transform of a power-of-two size. The inverse is not scaled. */
function transform(size: number) {
  const cos = new Float64Array(size / 2),
    sin = new Float64Array(size / 2),
    order = new Uint32Array(size)
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size)
    sin[i] = Math.sin((2 * Math.PI * i) / size)
  }
  const bits = Math.log2(size)
  for (let i = 0; i < size; i++) order[i] = (order[i >> 1] >> 1) | ((i & 1) << (bits - 1))
  return (re: Float64Array, im: Float64Array, inverse = false) => {
    for (let i = 0; i < size; i++) {
      const j = order[i]
      if (j <= i) continue
      const [a, b] = [re[i], im[i]]
      re[i] = re[j]
      im[i] = im[j]
      re[j] = a
      im[j] = b
    }
    for (let half = 1; half < size; half *= 2) {
      const stride = size / (2 * half)
      for (let start = 0; start < size; start += 2 * half) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * stride],
            wi = inverse ? sin[k * stride] : -sin[k * stride]
          const a = start + k,
            b = a + half
          const xr = re[b] * wr - im[b] * wi,
            xi = re[b] * wi + im[b] * wr
          re[b] = re[a] - xr
          im[b] = im[a] - xi
          re[a] += xr
          im[a] += xi
        }
      }
    }
  }
}

/** About 21 ms at every sample rate. */
const frameSize = (rate: number) => 2 ** Math.max(6, Math.round(Math.log2(rate * 0.0213)))

/** Two channels fit into one complex transform. The gains are the same for both. */
function spectra(size: number, channels: number) {
  const fft = transform(size)
  const window = Float64Array.from({ length: size }, (_, i) =>
    Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)),
  )
  const bins = size / 2 + 1
  const pairs = Math.ceil(channels / 2)
  return {
    fft,
    window,
    bins,
    read(planes: Float32Array[], at: number) {
      const power = new Float64Array(bins)
      const parts = Array.from({ length: pairs }, (_, p) => {
        const re = new Float64Array(size),
          im = new Float64Array(size)
        const left = planes[2 * p],
          right = planes[2 * p + 1]
        for (let i = 0; i < size; i++) {
          re[i] = left[at + i] * window[i]
          if (right) im[i] = right[at + i] * window[i]
        }
        fft(re, im)
        for (let f = 0; f < bins; f++) {
          const m = (size - f) % size
          power[f] += (re[f] * re[f] + im[f] * im[f] + re[m] * re[m] + im[m] * im[m]) / 2
        }
        return { re, im }
      })
      return { parts, power }
    },
  }
}

/** Learn the steady background from passages where nobody speaks. Undefined if
 * there is not enough of it, because a guess could damage the voice. */
export async function measureNoise(
  source: AudioSource,
  quiet: readonly Range[],
  signal?: AbortSignal,
): Promise<NoiseProfile | undefined> {
  signal?.throwIfAborted()
  const { sampleRate: rate, numberOfChannels: channels } = source
  const size = frameSize(rate)
  const { read, bins } = spectra(size, channels)
  // Word times are estimates. Stay away from the neighboring words.
  const spans = quiet
    .map(({ start, end }) => [Math.ceil((start + 0.08) * rate), Math.floor((end - 0.08) * rate)])
    .map(([a, b]) => [Math.max(0, a), Math.min(source.length, b, a + rate)])
    .filter(([a, b]) => b - a >= 2 * size)
  if (spans.reduce((sum, [a, b]) => sum + b - a, 0) < rate / 2) return
  const frames: Float64Array[] = []
  for (const [a, b] of spread(spans, 100)) {
    const planes = await source.read(a, b)
    signal?.throwIfAborted()
    for (let at = 0; at + size <= b - a; at += size / 2) frames.push(read(planes, at).power)
  }
  // A cough or a door is rare. The median of random noise is ln 2 of its mean.
  const power = new Float32Array(bins)
  const column = new Float64Array(frames.length)
  for (let f = 0; f < bins; f++) {
    frames.forEach((frame, i) => (column[i] = frame[f]))
    column.sort()
    power[f] = column[column.length >> 1] / Math.LN2
  }
  return { size, power }
}

type Read = AudioSource['read']

/** Lower every band where only the background is left. Each output sample
 * depends on the recording alone, never on where a read starts. */
function withoutNoise(source: AudioSource, { size, power: noise }: NoiseProfile): Read {
  const { length, numberOfChannels: channels } = source
  const hop = size / 4
  const { read, fft, window, bins } = spectra(size, channels)
  async function block(from: number, to: number) {
    // Frame k starts at (k - 3) * hop, so four frames cover every sample.
    const first = Math.floor(from / hop),
      last = Math.floor((to - 1) / hop) + 3
    const origin = (first - TIME - 3) * hop
    const stop = (last + TIME - 3) * hop + size
    const [a, b] = [Math.max(0, origin), Math.min(length, stop)]
    const raw = await source.read(a, b)
    const planes = raw.map((plane) => {
      const padded = new Float32Array(stop - origin)
      padded.set(plane, a - origin)
      return padded
    })
    const frames = []
    for (let k = first - TIME; k <= last + TIME; k++) {
      const frame = read(planes, (k - first + TIME) * hop)
      // How far each band and its neighbors are above the background.
      const above = new Float64Array(bins)
      for (let f = 0; f < bins; f++) {
        let sum = 0,
          count = 0
        for (let n = Math.max(0, f - BANDS); n <= Math.min(bins - 1, f + BANDS); n++) {
          sum += frame.power[n] / (noise[n] + 1e-12)
          count++
        }
        above[f] = sum / count
      }
      frames.push({ parts: frame.parts, above })
    }
    const out = Array.from({ length: channels }, () => new Float64Array(to - from))
    const gains = new Float64Array(bins)
    for (let k = first; k <= last; k++) {
      const index = k - first + TIME
      for (let f = 0; f < bins; f++) {
        let sum = 0
        for (let n = index - TIME; n <= index + TIME; n++) sum += frames[n].above[f]
        const voice = Math.max(0, sum / (2 * TIME + 1) - MARGIN)
        gains[f] = Math.max(FLOOR, voice / (1 + voice))
      }
      const start = (k - 3) * hop - from
      frames[index].parts.forEach(({ re, im }, p) => {
        for (let f = 0; f < size; f++) {
          const gain = gains[f < bins ? f : size - f]
          re[f] *= gain
          im[f] *= gain
        }
        fft(re, im, true)
        const [left, right] = [out[2 * p], out[2 * p + 1]]
        for (let i = Math.max(0, -start); i < Math.min(size, to - from - start); i++) {
          // The four squared windows add up to two.
          const scale = window[i] / (2 * size)
          left[start + i] += re[i] * scale
          if (right) right[start + i] += im[i] * scale
        }
      })
    }
    return out
  }
  return async (from, to) => {
    const out = Array.from({ length: channels }, () => new Float32Array(to - from))
    for (let at = from; at < to; at += STEP) {
      const part = await block(at, Math.min(to, at + STEP))
      part.forEach((plane, c) => out[c].set(plane, at - from))
    }
    return out
  }
}

/** Change the volume. Around a peak that would clip it goes down smoothly. */
function louder(read: Read, { length, sampleRate }: AudioSource, gain: number): Read {
  const size = Math.max(1, Math.round(sampleRate / 1000))
  const HOLD = 60
  const EASE = 50
  const REACH = HOLD + EASE + 2
  const ease = Float64Array.from(
    { length: 2 * EASE + 1 },
    (_, i) => 0.5 + 0.5 * Math.cos((Math.PI * (i - EASE)) / (EASE + 1)),
  )
  const total = ease.reduce((a, b) => a + b, 0)
  return async (from, to) => {
    if (to <= from) return read(from, to)
    // One gain for every millisecond, counted from the start of the recording.
    const first = Math.floor(from / size) - REACH
    const count = Math.floor((to - 1) / size) + REACH + 1 - first
    const a = Math.max(0, first * size),
      b = Math.min(length, (first + count) * size)
    const planes = await read(a, b)
    const allowed = new Float64Array(count).fill(1)
    let limited = false
    for (const plane of planes) {
      for (let i = 0; i < plane.length; i++) {
        const peak = Math.abs(plane[i]) * gain
        if (peak <= CEILING) continue
        limited = true
        const at = Math.floor((a + i) / size) - first
        allowed[at] = Math.min(allowed[at], CEILING / peak)
      }
    }
    if (!limited) return planes.map((plane) => plane.slice(from - a, to - a).map((v) => v * gain))
    const held = allowed.map((_, i) => {
      let low = 1
      for (let n = Math.max(0, i - HOLD); n <= Math.min(count - 1, i + HOLD); n++)
        low = Math.min(low, allowed[n])
      return low
    })
    const smooth = held.map((_, i) => {
      let sum = 0
      for (let n = -EASE; n <= EASE; n++) sum += ease[n + EASE] * (held[i + n] ?? 1)
      return sum / total
    })
    return planes.map((plane) => {
      const out = new Float32Array(to - from)
      for (let i = from; i < to; i++) {
        const place = (i + 0.5) / size - 0.5 - first
        const at = Math.floor(place)
        const part = place - at
        out[i - from] = plane[i - a] * gain * (smooth[at] * (1 - part) + smooth[at + 1] * part)
      }
      return out
    })
  }
}

/** The same recording with less noise or another volume, computed while it is read. */
export function polish(
  source: AudioSource,
  { noise, gain = 1 }: { noise?: NoiseProfile; gain?: number },
): AudioSource {
  if (!noise && gain === 1) return source
  let read: Read = (from, to) => source.read(from, to)
  if (noise) read = withoutNoise(source, noise)
  if (gain !== 1) read = louder(read, source, gain)
  return { ...source, original: undefined, read }
}

/** Channel weights of ITU-R BS.1770 for the usual order of channels: left,
 * right, center, bass, back and side. The bass channel does not count. */
const SURROUND: Record<number, number[] | undefined> = {
  4: [1, 1, 1.41, 1.41],
  5: [1, 1, 1, 1.41, 1.41],
  6: [1, 1, 1, 0, 1.41, 1.41],
  8: [1, 1, 1, 0, 1.41, 1.41, 1.41, 1.41],
}

/** Integrated loudness as in ITU-R BS.1770-4, in LUFS. */
export function loudnessMeter(rate: number, channels: number) {
  const shelf = (() => {
    const k = Math.tan((Math.PI * 1681.974450955533) / rate)
    const q = 0.7071752369554196
    const high = 10 ** (3.999843853973347 / 20)
    const band = high ** 0.4996667741545416
    const a0 = 1 + k / q + k * k
    return [
      (high + (band * k) / q + k * k) / a0,
      (2 * (k * k - high)) / a0,
      (high - (band * k) / q + k * k) / a0,
      (2 * (k * k - 1)) / a0,
      (1 - k / q + k * k) / a0,
    ]
  })()
  const pass = (() => {
    const k = Math.tan((Math.PI * 38.13547087602444) / rate)
    const q = 0.5003270373238773
    const a0 = 1 + k / q + k * k
    return [1, -2, 1, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0]
  })()
  const memory = Array.from({ length: channels }, () => new Float64Array(4))
  const weights = SURROUND[channels]
  // Blocks of 400 ms that start every 100 ms.
  const step = Math.round(rate / 10)
  const steps: number[] = []
  let energy = 0,
    filled = 0
  return {
    add(planes: Float32Array[]) {
      const length = planes[0].length
      for (let from = 0; from < length;) {
        const to = Math.min(length, from + step - filled)
        planes.forEach((plane, c) => {
          const m = memory[c]
          const weight = weights?.[c] ?? 1
          if (!weight) return
          for (let i = from; i < to; i++) {
            const x = plane[i]
            const y = shelf[0] * x + m[0]
            m[0] = shelf[1] * x - shelf[3] * y + m[1]
            m[1] = shelf[2] * x - shelf[4] * y
            const z = pass[0] * y + m[2]
            m[2] = pass[1] * y - pass[3] * z + m[3]
            m[3] = pass[2] * y - pass[4] * z
            energy += weight * z * z
          }
        })
        filled += to - from
        from = to
        if (filled === step) {
          steps.push(energy / step)
          energy = filled = 0
        }
      }
    },
    result() {
      const blocks = steps
        .slice(3)
        .map((_, i) => (steps[i] + steps[i + 1] + steps[i + 2] + steps[i + 3]) / 4)
      const level = (power: number) => -0.691 + 10 * Math.log10(power)
      const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length
      const audible = blocks.filter((b) => level(b) > -70)
      if (!audible.length) return -Infinity
      const gate = level(mean(audible)) - 10
      return level(mean(audible.filter((b) => level(b) > gate)))
    },
  }
}
