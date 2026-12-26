import { MIN_PAUSE, PRE_ROLL, TIME_EPSILON, type Token, type Word } from './edl'
import { reviewRetakes } from './reviewRetakes'
import { quotationMask } from './rough'
import { isDownmixed, type AudioSource } from './source'

// Look inward from an estimated splice. A syllable has to straddle the
// boundary on both sides, followed by a sustained quiet stretch and then
// more sound within the same labelled word. Keep the first 30 ms of the
// quiet stretch for the join, including the mixer's 15 ms handles.
async function protect(
  source: AudioSource,
  at: number,
  direction: 1 | -1,
  room: number,
  from: number,
  to: number,
  signal?: AbortSignal,
) {
  const rate = source.sampleRate
  // At 22.05 kHz, a 10 ms edge may be exactly halfway between samples.
  const frame = (ms: number) => Math.round((at + (direction * ms) / 1000) * rate + 1e-6)
  const limit = Math.min(440, Math.floor((room - 0.02 + TIME_EPSILON) * 100) * 10)
  if (limit < 150) return 0
  const lo = Math.min(frame(-20), frame(limit))
  const hi = Math.max(frame(-20), frame(limit))
  if (lo < Math.round(from * rate) || hi > Math.round(to * rate) || hi > source.length) return 0
  signal?.throwIfAborted()
  // Don't hold a finished transcript hostage to a stalled optional seek.
  // After timeout, a late result cannot move a label or start another read.
  let timer: ReturnType<typeof setTimeout>
  let stop: () => void
  const timeout = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined)
    timer = setTimeout(stop, 2000)
    signal?.addEventListener('abort', stop, { once: true })
  })
  let channels: Float32Array[] | undefined
  try {
    channels = await Promise.race([source.read(lo, hi), timeout])
  } catch {
    return
  } finally {
    clearTimeout(timer!)
    signal?.removeEventListener('abort', stop!)
    signal?.throwIfAborted()
  }
  if (
    !channels ||
    channels.length !== source.numberOfChannels ||
    channels.some((c) => c.length !== hi - lo)
  )
    return

  let quiet = 0
  for (let ms = -20; ms < limit; ms += 10) {
    const a = frame(ms) - lo,
      b = frame(ms + 10) - lo
    let peak = 0
    for (const c of channels)
      for (let i = Math.min(a, b); i < Math.max(a, b); i++) peak = Math.max(peak, Math.abs(c[i]))
    if (!Number.isFinite(peak)) return 0
    if (ms < 20) {
      if (peak < 0.025) return 0
    } else if (peak <= 0.002) {
      if (!quiet) quiet = ms
    } else if (quiet) {
      // Don't jump past a short pause inside the word or a second syllable.
      if (ms - quiet < 120) return 0
      if (peak >= 0.025) return (quiet + 30) / 1000
    }
    if (!quiet && ms >= 180) return 0
  }
  return 0
}

/** Use the merged transcript to resolve quotes and overlapping windows.
 * Raw checkpoints, imports, paired takes and saved edits keep their clocks. */
export async function alignRestartCues(
  words: Word[],
  source: AudioSource,
  from: number,
  to: number,
  signal?: AbortSignal,
) {
  if (isDownmixed(source)) return
  const tokens: Token[] = words.map((word) => ({
    ...word,
    kind: 'word',
    deleted: false,
    protected: word.reviewBefore,
  }))
  for (const { start, end, preserve, takeStart } of reviewRetakes(tokens, quotationMask(tokens))) {
    // Only explicit restart cues, never a choice between two repeated takes.
    if (preserve && takeStart === undefined) continue
    const before = words[start - 1],
      first = words[start],
      last = words[end],
      after = words[end + 1]
    const lead = first.start - before.end
    if (lead >= 0 && lead <= TIME_EPSILON) {
      const left = await protect(source, first.start, 1, first.end - first.start, from, to, signal)
      if (left === undefined) return
      if (left) first.start = before.end = first.start + left
    }
    const gap = after.start - last.end
    if (gap < 0 || gap > MIN_PAUSE + TIME_EPSILON) continue
    // Match the unlabelled pre-roll used by cutDetails. Never shorten a
    // neighbouring word or create a new pause by moving the two timestamps.
    const boundary = Math.max(last.end, after.start - PRE_ROLL)
    const right = await protect(source, boundary, -1, boundary - last.start, from, to, signal)
    if (right === undefined) return
    if (right) {
      const target = boundary - right
      last.end = Math.min(last.end, target)
      after.start = target + Math.min(PRE_ROLL, gap)
    }
  }
}
