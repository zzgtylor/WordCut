import type { Range, Word } from './edl'
import type { AsrWindow } from './localAsrAudio'

// One 10 ms peak per frame, measured before downmixing. Only take the
// interior of a sustained, very quiet region with speech on both sides.
export function quietZones(peaks: Float32Array) {
  const zones: Range[] = []
  const speech = (a: number, b: number) =>
    peaks.subarray(Math.max(0, a), b).some((v) => v >= 0.025 && Number.isFinite(v))
  for (let i = 0; i < peaks.length;) {
    if (!(peaks[i] <= 0.002)) {
      i++
      continue
    }
    const start = i
    while (i < peaks.length && peaks[i] <= 0.002) i++
    if (i - start >= 64 && speech(start - 30, start) && speech(i, i + 30))
      zones.push({ start: start / 100, end: i / 100 })
  }
  return zones
}

// A retry already decodes two halves. Prefer a real pause to a 40 ms
// minimum in the middle of a spoken phrase, without adding model calls.
export function retryBoundary(zones: Range[], duration: number) {
  let best = 0,
    split: number | undefined
  for (const { start, end } of zones) {
    const at = (start + end) / 2
    if (at >= duration * 0.25 && at <= duration * 0.75 && end - start > best) {
      split = at
      best = end - start
    }
  }
  return split
}

// Only adjust adjacent labels in the owned part of a new ASR window.
// Do not split a single word straddling the whole stretch, invent a
// speaker, or change the ownership of a word in overlapping windows.
export function alignPauses(words: Word[], zones: Range[], window: AsrWindow) {
  for (const z of zones) {
    const start = window.start + z.start,
      end = window.start + z.end
    if (start < window.from || end > window.to) continue
    for (let i = 1; i < words.length; i++) {
      const l = words[i - 1],
        r = words[i]
      if (
        l.start < window.from ||
        r.end > window.to ||
        l.reviewBefore ||
        r.reviewBefore ||
        l.speaker !== r.speaker ||
        l.end > r.start ||
        r.start - l.end > 5 + 1e-7 ||
        l.start > start - 0.025 ||
        r.end < end + 0.025 ||
        l.end > end ||
        r.start < start ||
        l.end < start - 0.28 ||
        r.start > end + 0.28
      )
        continue
      l.end = start + 0.04
      r.start = end - 0.04
      break
    }
  }
}
