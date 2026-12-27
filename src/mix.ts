import { lastBefore, type Range } from './edl'
import type { AudioSource, Part } from './source'
import { tr } from './i18n'

// Borrow up to 15 ms on each side of a splice, centered on the EDL boundary.
export const HANDLE_SECONDS = 0.015
const OUTER_FADE_SECONDS = 0.003
const HARD_JOIN_SECONDS = 0.002
type Kept = Range & { soft?: number; noBorrow?: true }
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
function frameSpans(source: AudioSource, ranges: readonly Kept[]) {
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
    const short = Math.round(HARD_JOIN_SECONDS * rate)
    if (!noBorrow && (same || handle >= short)) prev.after = span.before = handle
    else {
      prev.tail = Math.min(short, Math.floor(size(prev) / 2))
      span.head = Math.min(short, Math.floor(size(span) / 2))
    }
  }
  for (const { start, end, soft, noBorrow } of merged) {
    let offset = Math.round(total)
    total += (end - start) * rate
    const stop = Math.round(total)
    if (offset === stop) continue
    let first = Math.min(Math.round(start * rate), source.length - (stop - offset))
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
          { offset, stop: until, source: first, before: 0, after: 0, head: 0, tail: 0, part },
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
  if (place(first) > 0) first.head = outer(first)
  const rest = last.part
    ? last.part.stop + last.part.after - last.source - size(last)
    : source.length - last.source - size(last)
  if (rest > 0) last.tail = outer(last)
  return spans
}

/**
 * Render arbitrary subranges. At seam S, mix [S-h,S+h) with cos/sin gains.
 * Left and right both read h extra frames from the cut, so neither playback
 * nor either encoder changes the nominal duration or caption alignment.
 */
export function createMixer(source: AudioSource, ranges: readonly Kept[]) {
  const spans = frameSpans(source, ranges)
  const length = spans.at(-1)!.stop
  const count = source.numberOfChannels
  async function read(from: number, to: number, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > length || from >= to)
      throw invalid()
    const out = Array.from({ length: count }, () => new Float32Array(to - from))
    let index = Math.max(0, lastBefore(spans, (s) => s.offset <= from) - 1)
    for (; index < spans.length; index++) {
      const s = spans[index]
      if (s.offset - s.before >= to) break
      const a = Math.max(from, s.offset - s.before)
      const b = Math.min(to, s.stop + s.after)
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
      const plainStart = Math.min(b, Math.max(a, s.offset + s.before + head))
      const plainEnd = Math.max(a, Math.min(b, s.stop - s.after - tail))
      for (let ch = 0; ch < count; ch++) {
        const dest = out[ch],
          src = data[ch]
        for (let i = a; i < plainStart; i++) {
          const gain = s.before
            ? Math.sin(((i - (s.offset - s.before)) * Math.PI) / (2 * (2 * s.before - 1)))
            : (i - s.offset) / head
          dest[i - from] += src[i - a] * gain
        }
        if (plainEnd > plainStart) dest.set(src.subarray(plainStart - a, plainEnd - a), plainStart - from)
        for (let i = plainEnd; i < b; i++) {
          const gain = s.after
            ? Math.cos(((i - (s.stop - s.after)) * Math.PI) / (2 * (2 * s.after - 1)))
            : (s.stop - 1 - i) / tail
          dest[i - from] += src[i - a] * gain
        }
      }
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
