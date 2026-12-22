import type { AudioSource } from './source'
import { MIN_PAUSE, needsSpace, TIME_EPSILON, type Word } from './edl'
import { tr } from './i18n'
import { converter, PAD } from './resample'

export type AsrWindow = { start: number; end: number; from: number; to: number }
export type Chunk = { text: string; timestamp: [number, number | null]; unsure?: true }
const CONTEXT = 2

// Each model call is at most 30 s. Overlap is context for matching a common
// boundary word. A preview never reads the rest of the source for context.
export function* windows(start: number, end: number): Generator<AsrWindow> {
  for (let from = start; from < end;) {
    // The preview may stop mid-word. Give a resumed call the same left
    // context as a normal window. mergeWindow discards pre-boundary words.
    const left = Math.max(0, from - CONTEXT)
    const to = end - left <= 30 ? end : from + 20
    yield { start: left, end: Math.min(end, to + CONTEXT), from, to }
    from = to
  }
}

// Limit additional scratch space even when a source has many channels.
export async function readMono(
  source: AudioSource,
  window: AsrWindow,
  signal?: AbortSignal,
  peaks?: Float32Array,
) {
  const first = Math.round(window.start * source.sampleRate)
  const end = Math.min(source.length, Math.round(window.end * source.sampleRate))
  const step = Math.min(2 * source.sampleRate, Math.floor(1048576 / source.numberOfChannels))
  const mono = new Float32Array(Math.max(0, end - first))
  for (let i = first; i < end; i += step) {
    signal?.throwIfAborted()
    const channels = await source.read(i, Math.min(end, i + step))
    signal?.throwIfAborted()
    if (
      peaks &&
      (channels.length !== source.numberOfChannels ||
        channels.some((d) => d.length !== Math.min(end - i, step)))
    )
      peaks.fill(NaN)
    for (const data of channels) {
      for (let j = 0; j < data.length; j++) {
        const k = i - first + j
        mono[k] += data[j] / channels.length
        if (peaks) {
          const frame = Math.floor((k * 100) / source.sampleRate)
          peaks[frame] = Math.max(peaks[frame], Math.abs(data[j]))
        }
      }
    }
  }
  return mono
}

export function whisperSamples(input: Float32Array, sampleRate: number) {
  if (sampleRate === 16000) return input
  const padded = new Float32Array(input.length + 2 * PAD)
  padded.set(input, PAD)
  return converter(sampleRate, 16000)(padded, -PAD, 0, Math.round((input.length * 16000) / sampleRate))
}

function joinText(a: string, b: string) {
  return a + (needsSpace(a, b) ? ' ' : '') + b
}

// Whisper's 20 ms alignment grid occasionally assigns two pieces the same tick.
// Keep them in one selectable unit, without inventing an extra audio interval.
// Speech without any usable time is an error, unless the caller collects its
// approximate time in `lost`.
export function alignedWords(chunks: Chunk[], window: AsrWindow, speaker: string, lost?: number[]): Word[] {
  const words: Word[] = []
  let pending = ''
  let pendingUnsure = false
  let pendingAt = 0,
    pendingEnd = 0
  const close = (a: number, b: number) => Math.abs(a - b) <= MIN_PAUSE + TIME_EPSILON
  const owned = (at: number) => at >= window.from && at < window.to
  function finishPending() {
    const last = words.at(-1)
    // An overlap word may be discarded by mergeWindow. It cannot anchor
    // speech owned by this window, nor can a distant, unrelated word.
    if (last && owned(mid(last)) && close(pendingAt, last.end) && close(pendingEnd, last.end)) {
      last.text = joinText(last.text, pending)
      if (pendingUnsure) last.unsure = true
    } else if (/[\p{L}\p{N}]/u.test(pending)) {
      if (lost) lost.push(pendingAt)
      else
        throw new Error(
          tr(
            '本段语音缺少有效时间戳。请指定录音语言或换用其他模型重试。',
            'Speech has no usable timing in this segment. Choose the recording language or retry with another model.',
          ),
        )
    }
    pending = ''
    pendingUnsure = false
  }
  for (const { text: raw, timestamp, unsure } of chunks) {
    const text = raw.trim()
    if (!text || !timestamp) continue
    const [begin, finish] = timestamp
    if (!Number.isFinite(begin) || begin < 0 || begin >= window.end - window.start) continue
    const prev = words.at(-1)
    if (/^\p{P}+$/u.test(text) && (prev || pending)) {
      if (pending) pending += text
      else if (prev) prev.text += text
      continue
    }
    if (finish !== null && (!Number.isFinite(finish) || finish < begin)) continue
    const onset = window.start + begin
    const start = Math.max(prev?.end ?? window.start, onset)
    const end = finish === null ? onset : Math.min(window.end, window.start + finish)
    if (end <= start) {
      if (!owned(onset)) continue
      if (pending && !close(onset, pendingAt)) finishPending()
      if (!pending) pendingAt = onset
      pendingEnd = onset
      pending = joinText(pending, text)
      pendingUnsure ||= !!unsure
      continue
    }
    if (pending && (!owned((start + end) / 2) || !close(start, pendingAt) || !close(start, pendingEnd)))
      finishPending()
    words.push({
      text: joinText(pending, text),
      start,
      end,
      speaker,
      ...(unsure || pendingUnsure ? { unsure: true } : {}),
    })
    pending = ''
    pendingUnsure = false
  }
  if (pending) finishPending()
  return words
}

const mid = (w: Word) => (w.start + w.end) / 2
const key = (w: Word) => w.text.toLowerCase().replace(/[\p{P}\s]/gu, '')

/** Align only the overlap. A hard split can lose a word twice when the first
 * pass places it after the boundary and the next pass places it before. */
export function mergeWindow(out: Word[], words: Word[], at: number) {
  let stop = out.length,
    start = 0
  while (stop && mid(out[stop - 1]) >= at) stop--
  while (start < words.length && mid(words[start]) < at) start++
  let best = Infinity
  for (let i = out.length - 1; i >= 0 && mid(out[i]) >= at - 1.5; i--) {
    const text = key(out[i]),
      left = mid(out[i])
    if (!text) continue
    for (let j = 0; j < words.length && mid(words[j]) <= at + 1.5; j++) {
      const right = mid(words[j])
      const delta = Math.abs(left - right)
      // Prefer close matches (especially for repeats). Allow a wider shift
      // across the seam, where splitting would lose or duplicate the word.
      const crosses = left < at ? right >= at : right < at
      const score = delta + Math.abs(left - at) + (delta > 0.35 ? CONTEXT : 0)
      if (delta > (crosses ? 1 : 0.35) || score >= best || text !== key(words[j])) continue
      best = score
      stop = i + 1
      start = j + 1
    }
  }
  // The first pass owns the timing, but its last word may lack the
  // punctuation heard with more context. Only enrich the winning pair.
  if (best < Infinity) {
    const kept = out[stop - 1]
    const other = words[start - 1]
    // Seam scoring favors continuity, not exact word identity. Require a
    // majority of both intervals so a nearby repeat cannot borrow the mark.
    const overlap = Math.min(kept.end, other.end) - Math.max(kept.start, other.start)
    const suffix = other.text.match(/[.,!?;:…。！？，、；：]+[”’」』】)]*$/u)?.[0]
    if (
      suffix &&
      kept.speaker === other.speaker &&
      overlap > Math.max(kept.end - kept.start, other.end - other.start) / 2 + TIME_EPSILON &&
      kept.text.toLowerCase() === other.text.slice(0, -suffix.length).toLowerCase()
    )
      out[stop - 1] = { ...kept, text: kept.text + suffix }
  }
  // Keep uncontested speech when the new pass skipped the start of its
  // window or returned no words. Do not duplicate a delayed first word.
  const next = words[start]
  if (!next) stop = out.length
  else {
    while (stop < out.length && out[stop].end <= next.start && key(out[stop]) !== key(next)) stop++
  }
  const dropped = out.splice(stop).concat(words.slice(0, start))
  for (const word of words.slice(start)) {
    const begin = Math.max(out.at(-1)?.end ?? at, word.start)
    if (begin > word.start) dropped.push(word)
    if (word.end > begin) out.push({ ...word, start: begin })
  }
  // A rejected timing is still evidence against silence. Keep those gaps
  // out of automatic edits, including when replaying stored window results.
  if (!dropped.length) return
  let i = stop
  while (i && out[i - 1].end > at - CONTEXT) i--
  for (; i < out.length; i++) {
    const before = out[i - 1]?.end ?? 0
    if (before >= at + CONTEXT) break
    const after = out[i].start
    if (after > before && dropped.some((w) => w.end > before + 1e-7 && w.start < after - 1e-7))
      out[i] = { ...out[i], reviewBefore: true }
  }
}

// A short retake is normal. A single motif repeated through most of a
// window is a common Whisper failure. Re-decode it in two smaller pieces.
export function decodingLoop(text: string) {
  const compact = text.toLowerCase().replace(/[\p{P}\s]/gu, '')
  for (const [repeat] of compact.matchAll(/(.{1,24}?)\1{4,}/gu)) {
    if (repeat.length >= Math.max(24, compact.length / 3)) return true
  }
  return false
}

export function quietSplit(samples: Float32Array, pause?: number) {
  if (
    pause !== undefined &&
    pause * 16000 >= samples.length * 0.25 &&
    pause * 16000 <= samples.length * 0.75
  )
    return Math.round(pause * 16000)
  const center = Math.floor(samples.length / 2)
  const radius = Math.min(16000, Math.floor(center / 3))
  let best = Infinity,
    split = center
  // Prefer a low-energy 40 ms section within one second of the middle.
  for (let i = center - radius; i + 640 <= center + radius; i += 320) {
    let energy = 0
    for (let j = i; j < i + 640; j++) energy += samples[j] ** 2
    if (energy < best) {
      best = energy
      split = i + 320
    }
  }
  return split
}

// Whisper sometimes stops decoding early or places the last few words in
// its padded 30 s input. A sustained, active tail merits one smaller-window
// retry. This is only a retry heuristic, never a reason to cut the source.
export function activeTail(samples: Float32Array, words: Chunk[]) {
  let end = 0
  for (const {
    timestamp: [a, b],
  } of words) {
    if (b !== null && b > a && b * 16000 <= samples.length + 16000) end = Math.max(end, b)
  }
  const last = Math.ceil(end * 16000)
  if (samples.length - last < 4 * 16000) return false
  // At least 800 ms of voice, excluding the edge of the last word.
  return voicedFrames(samples, last + 4000, samples.length) >= 40
}

/** Count 20 ms frames above -40 dBFS. */
export function voicedFrames(samples: Float32Array, from: number, to: number) {
  let count = 0
  for (let i = Math.round(from); i + 320 <= to; i += 320) {
    let energy = 0
    for (let j = i; j < i + 320; j++) energy += samples[j] ** 2
    if (energy > 0.0001 * 320) count++
  }
  return count
}
