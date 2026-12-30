import { HANDLE_SECONDS, lastBefore, type Range } from './edl'
import type { AudioSource, Part } from './source'
import { tr } from './i18n'

// Borrow up to 15 ms on each side of a splice, centered on the EDL boundary.
export { HANDLE_SECONDS }
const OUTER_FADE_SECONDS = 0.003
export const HARD_JOIN_SECONDS = 0.0025
export type MicroFadeCurve = 'hard' | 'linear' | 'c1'

/** Smooth C¹ velocity-trapezoid (alpha = 0.25) interior micro-fade gain:
 * zero slope at 0 and 1 (suppressing HF corner splatter by >25 dB at 48 kHz)
 * with peak derivative 4/3 <= 1.34/N (keeping 8 kHz +-0.5 step < 0.032). */
export function microFadeGain(step: number, total: number, curve: MicroFadeCurve = 'c1'): number {
  if (total <= 0 || curve === 'hard') return 1
  if (curve === 'linear') return step / total
  const u = (step + 1) / (total + 1)
  if (u <= 0.25) return (8 / 3) * u * u
  if (u >= 0.75) {
    const d = 1 - u
    return 1 - (8 / 3) * d * d
  }
  return 1 / 6 + (4 / 3) * (u - 0.25)
}

type Kept = Range & { soft?: number; noBorrow?: true }
export interface MixerOptions {
  microFade?: MicroFadeCurve
  hardJoinSeconds?: number
}
interface Span {
  // All lengths are frames. offset and stop address the edited timeline.
  source: number
  offset: number
  stop: number
  before: number
  after: number
  // Fades to silence, where there is nothing to mix with.
  head: number
  tail: number
  // Cumulative duration and source positions round independently. Leave
  // any frame outside an isolated [start,end) silent without shifting phase.
  readableFrom: number
  readableTo: number
  outerHead?: boolean
  outerTail?: boolean
  part?: Part
}

function invalid() {
  return new Error(
    tr(
      '剪辑区间无效，请检查时间顺序和音频长度。',
      'Invalid edit ranges. Check the order and length of the recording.',
    ),
  )
}

/** Round the cumulative output cursor to avoid drift after thousands of cuts. */
function frameSpans(source: AudioSource, ranges: readonly Kept[], hardJoinSeconds = HARD_JOIN_SECONDS) {
  const rate = source.sampleRate
  if (
    !Number.isFinite(rate) ||
    rate <= 0 ||
    !Number.isSafeInteger(source.length) ||
    source.length < 1 ||
    !Number.isInteger(source.numberOfChannels) ||
    source.numberOfChannels < 1
  )
    throw invalid()
  const merged: Kept[] = []
  for (const { start, end, soft, noBorrow } of ranges) {
    const prev = merged.at(-1)
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end < start ||
      Math.round(end * rate) > source.length ||
      (prev && start < prev.end)
    )
      throw invalid()
    if (Math.round(start * rate) === Math.round(end * rate)) continue
    if (prev && Math.round(start * rate) === Math.round(prev.end * rate)) prev.end = end
    else merged.push({ start, end, soft, noBorrow })
  }
  let total = 0
  const spans: Span[] = []
  const parts = source.parts ?? []
  const place = (s: Span) => (s.part ? s.part.origin + s.source - s.part.start : s.source)
  const size = (s: Span) => s.stop - s.offset
  function add(span: Span, soft = 0, noBorrow = false) {
    const prev = spans.at(-1)
    spans.push(span)
    if (!prev) return
    // The handles fit inside the removed audio, and each retained island
    // has disjoint head and tail fades even if it is only a few samples.
    let room = Math.min(Math.floor(size(prev) / 2), Math.floor(size(span) / 2))
    const same = prev.part === span.part
    if (same || prev.part!.recording === span.part!.recording)
      room = Math.min(room, Math.floor(Math.abs(place(span) - place(prev) - size(prev)) / 2))
    if (!same) {
      const [left, right] = [prev.part!, span.part!]
      room = Math.min(room, left.stop - prev.source - size(prev) + left.after)
      room = Math.min(room, span.source - right.start + right.before)
    }
    // Only this recording is known to be quiet beyond the cut.
    const wanted = same ? Math.max(HANDLE_SECONDS, soft) : HANDLE_SECONDS
    const handle = Math.max(0, Math.min(Math.round(wanted * rate), room))
    const short = Math.max(0, Math.round(hardJoinSeconds * rate))
    const minBorrow = Math.max(1, Math.round(0.002 * rate))
    if (!noBorrow && (same || handle >= minBorrow)) prev.after = span.before = handle
    else {
      prev.tail = Math.min(short, Math.floor(size(prev) / 2))
      span.head = Math.min(short, Math.floor(size(span) / 2))
    }
  }
  for (const [i, { start, end, soft, noBorrow }] of merged.entries()) {
    let offset = Math.round(total)
    total += (end - start) * rate
    const stop = Math.round(total)
    if (offset === stop) continue
    let first = Math.min(Math.round(start * rate), source.length - (stop - offset))
    const readableFrom = noBorrow || (i === 0 && start > 0) ? offset + Math.ceil(start * rate) - first : -Infinity
    const readableTo = merged[i + 1]?.noBorrow || i === merged.length - 1
      ? offset + Math.ceil(end * rate) - first
      : Infinity
    let fade = soft,
      isolated = !!noBorrow
    let index = Math.max(
      0,
      lastBefore(parts, (p) => p.start <= first),
    )
    while (offset < stop) {
      const part: Part | undefined = parts[index++]
      const until = part && index < parts.length ? Math.min(stop, offset + part.stop - first) : stop
      if (until > offset)
        add(
          { offset, stop: until, source: first, readableFrom, readableTo, before: 0, after: 0, head: 0, tail: 0, part },
          fade,
          isolated,
        )
      first += until - offset
      offset = until
      fade = undefined
      isolated = false
    }
  }
  if (!spans.length)
    throw new Error(
      tr('没有可导出的音频，请先恢复部分内容。', 'Nothing to export. Restore some audio first.'),
    )
  // Outer fades belong only to a trimmed beginning/end of the program.
  const outer = (s: Span) => Math.min(Math.round(OUTER_FADE_SECONDS * rate), Math.floor((size(s) - 1) / 2))
  const first = spans[0],
    last = spans.at(-1)!
  if (place(first) > 0) {
    first.head = outer(first)
    first.outerHead = true
  }
  const rest = last.part
    ? last.part.stop + last.part.after - last.source - size(last)
    : source.length - last.source - size(last)
  if (rest > 0) {
    last.tail = outer(last)
    last.outerTail = true
  }
  return spans
}

// Accept only quiet broadband beds. Check each plane separately so a voice
// cannot disappear in a stereo downmix. A transient, a tone or a change in
// level on either side keeps the ordinary protected fade for every channel.
function steadyRoom(left: Float32Array, right: Float32Array, fade: number) {
  const block = left.length / 4
  let low = Infinity
  let high = 0
  for (const samples of [left, right]) {
    let energy = 0
    for (let start = 0; start < samples.length; start += block) {
      let sum = 0
      for (let i = start; i < start + block; i++) {
        const x = samples[i]
        if (Math.abs(x) > 0.07) return false
        sum += x * x
      }
      const power = sum / block
      if (!(power > 1e-7 && power < 0.001)) return false
      low = Math.min(low, power)
      high = Math.max(high, power)
      energy += sum
    }
    if (high > 2 * low) return false
    const edge = samples === left ? samples.length - fade : 0
    let local = 0
    for (let i = edge; i < edge + fade; i++) local += samples[i] ** 2
    if (local < low * fade * 0.5 || local > high * fade * 2) return false
    for (let lag = 1; lag <= 8; lag++) {
      let correlation = 0
      for (let i = lag; i < samples.length; i++) correlation += samples[i] * samples[i - lag]
      if (Math.abs(correlation) > 0.22 * energy) return false
    }
  }
  return true
}

/**
 * Render arbitrary subranges. At seam S, mix [S-h,S+h) with cos/sin gains.
 * Left and right both read h extra frames from the cut, so neither playback
 * nor either encoder changes the nominal duration or caption alignment.
 */
export function createMixer(source: AudioSource, ranges: readonly Kept[], options?: MixerOptions) {
  const curve: MicroFadeCurve = options?.microFade ?? 'c1'
  const joinSeconds =
    options?.hardJoinSeconds ?? (curve === 'hard' ? 0 : curve === 'linear' ? 0.002 : HARD_JOIN_SECONDS)
  const spans = frameSpans(source, ranges, joinSeconds)
  const length = spans.at(-1)!.stop
  const count = source.numberOfChannels
  const window = 4 * Math.round(source.sampleRate * 0.01)
  const checkRoom = curve === 'c1' && joinSeconds === HARD_JOIN_SECONDS && window >= 64
  // Use the same fixed retained windows for a one-frame seek and a full
  // export. Never extend the original clips or probe inside a removed gap.
  async function bridge(
    index: number,
    from: number,
    to: number,
    out: Float32Array[],
    edges: Map<number, Float32Array[]>,
    signal?: AbortSignal,
  ) {
    const left = spans[index - 1]
    const right = spans[index]
    const fade = right.head
    const seam = right.offset
    if (!fade || left.tail !== fade || from >= seam + fade || to <= seam - fade) return
    if (
      fade > window ||
      seam - window < Math.max(left.offset, left.readableFrom) ||
      seam + window > Math.min(right.stop, right.readableTo) ||
      seam > left.readableTo ||
      seam < right.readableFrom
    )
      return
    const end = left.source + seam - left.offset
    const a = edges.get(seam - window) ?? (await (left.part ?? source).read(end - window, end, signal))
    signal?.throwIfAborted()
    const b =
      edges.get(seam) ?? (await (right.part ?? source).read(right.source, right.source + window, signal))
    signal?.throwIfAborted()
    if (
      a.length !== count ||
      b.length !== count ||
      a.some(
        (plane, ch) =>
          plane.length !== window || b[ch].length !== window || !steadyRoom(plane, b[ch], fade),
      )
    )
      return

    // Reflect each retained edge across the seam. The two copies meet at
    // equal power, with original time and channel phase outside the fade.
    for (let i = Math.max(from, seam - fade); i < Math.min(to, seam + fade); i++) {
      const distance = i < seam ? seam - 1 - i : i - seam
      const angle = ((i - seam + fade) * Math.PI) / (2 * (2 * fade - 1))
      const l = Math.cos(angle)
      const r = Math.sin(angle)
      for (let ch = 0; ch < count; ch++)
        out[ch][i - from] = a[ch][window - 1 - distance] * l + b[ch][distance] * r
    }
  }
  async function read(from: number, to: number, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > length || from >= to)
      throw invalid()
    const out = Array.from({ length: count }, () => new Float32Array(to - from))
    const edges = new Map<number, Float32Array[]>()
    let index = Math.max(0, lastBefore(spans, (s) => s.offset <= from) - 1)
    for (; index < spans.length; index++) {
      const s = spans[index]
      if (s.offset - s.before >= to) break
      const a = Math.max(from, s.offset - s.before, s.readableFrom)
      const b = Math.min(to, s.stop + s.after, s.readableTo)
      if (b <= a) continue
      const first = s.source + a - s.offset
      const data = await (s.part ?? source).read(first, first + (b - a), signal)
      signal?.throwIfAborted()
      if (data.length !== count || data.some((c) => c.length !== b - a)) {
        throw new Error(
          tr('读取到不完整的音频，已停止处理。', 'Audio data was incomplete. Processing stopped.'),
        )
      }
      const { head, tail } = s
      // Reuse complete windows to avoid backward seeks on streaming decoders.
      if (checkRoom && b - a >= window) {
        if (head && !s.outerHead && a === s.offset)
          edges.set(
            a,
            data.map((plane) => plane.slice(0, window)),
          )
        if (tail && !s.outerTail && b === s.stop)
          edges.set(
            b - window,
            data.map((plane) => plane.slice(-window)),
          )
      }
      const plainStart = Math.min(b, Math.max(a, s.offset + s.before + head))
      const plainEnd = Math.max(a, Math.min(b, s.stop - s.after - tail))
      for (let ch = 0; ch < count; ch++) {
        const dest = out[ch],
          src = data[ch]
        for (let i = a; i < plainStart; i++) {
          const gain = s.before
            ? Math.sin(((i - (s.offset - s.before)) * Math.PI) / (2 * (2 * s.before - 1)))
            : s.outerHead
              ? (i - s.offset) / head
              : microFadeGain(i - s.offset, head, curve)
          dest[i - from] += src[i - a] * gain
        }
        if (plainEnd > plainStart) dest.set(src.subarray(plainStart - a, plainEnd - a), plainStart - from)
        for (let i = plainEnd; i < b; i++) {
          const gain = s.after
            ? Math.cos(((i - (s.stop - s.after)) * Math.PI) / (2 * (2 * s.after - 1)))
            : s.outerTail
              ? (s.stop - 1 - i) / tail
              : microFadeGain(s.stop - 1 - i, tail, curve)
          dest[i - from] += src[i - a] * gain
        }
      }
    }
    if (checkRoom) {
      const first = Math.max(
        1,
        lastBefore(spans, (s) => s.offset <= from),
      )
      for (let i = first; i < spans.length && spans[i].offset - spans[i].head < to; i++)
        if (spans[i].head) await bridge(i, from, to, out, edges, signal)
    }
    return out
  }
  return { length, read, numberOfChannels: count, sampleRate: source.sampleRate }
}

export function pcm16(value: number) {
  return Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767))
}

type Output = (bytes: Uint8Array<ArrayBuffer>) => Promise<void>
/**
 * When a writable is provided, commit only on success. Otherwise the
 * browser can spool immutable Blob parts instead of retaining PCM arrays.
 */
export async function writeAudio(
  source: AudioSource,
  ranges: readonly Kept[],
  mime: string,
  onProgress: ((fraction: number) => void) | undefined,
  signal: AbortSignal | undefined,
  stream: WritableStream<Uint8Array> | undefined,
  run: (
    mix: ReturnType<typeof createMixer>,
    write: Output,
    report: (n: number) => Promise<void>,
  ) => Promise<void>,
) {
  const writer = stream?.getWriter()
  const parts: Blob[] = []
  let lastYield = performance.now()
  const write: Output = async (bytes) => {
    signal?.throwIfAborted()
    if (!bytes.length) return
    if (writer) await writer.write(bytes)
    else parts.push(new Blob([bytes]))
  }
  const report = async (n: number) => {
    if (n < 1) onProgress?.(n)
    if (performance.now() - lastYield >= 16 || parts.length === 2) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      lastYield = performance.now()
    }
    signal?.throwIfAborted()
  }
  try {
    signal?.throwIfAborted()
    const mixer = createMixer(source, ranges)
    onProgress?.(0)
    await run(mixer, write, report)
    signal?.throwIfAborted()
    // A browser can accept every write and refuse the final commit for quota.
    const result = new Blob(parts, { type: mime })
    await writer?.close()
    onProgress?.(1)
    return result
  } catch (error) {
    await writer?.abort(error).catch(() => {})
    throw error
  } finally {
    writer?.releaseLock()
  }
}
