import { isDownmixed, type AudioSource } from './source'
import { needsGapReview, type Arrangement } from './edl'
import type { cutDetails } from './cutRanges'

type Cut = ReturnType<typeof cutDetails>[number]

// Reordering and importing a new sidecar can leave a physical splice
// inside a label, even if the label has no breakBefore marker.
export function oneSpan(doc: Arrangement, start: number, end: number) {
  let at = 0
  for (const span of doc.sequence) {
    const stop = at + span.end - span.start
    if (start >= at - 1e-7 && end <= stop + 1e-7) return true
    at = stop
  }
  return false
}

// Peak envelope for a short selection. A missing, invalid or downmixed
// channel is never evidence of silence. Bound both scratch space and wait.
export async function readEnvelope(
  source: AudioSource,
  start: number,
  end: number,
  ms: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (
    isDownmixed(source) ||
    !(start >= 0 && end > start && end - start <= 180 && end <= source.duration + 1e-7 && ms >= 1)
  )
    return
  const { sampleRate: rate, numberOfChannels: channels } = source
  const first = Math.round(start * rate),
    stop = Math.min(source.length, Math.round(end * rate))
  const count = Math.ceil(((end - start) * 1000) / ms - 1e-7)
  if (stop - first < count || !count) return
  const peaks = new Float32Array(count)
  const chunk = Math.max(1, Math.min(2 * rate, Math.floor(1048576 / channels)))
  for (let lo = first; lo < stop; lo += chunk) {
    signal?.throwIfAborted()
    const hi = Math.min(stop, lo + chunk)
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancel: () => void
    const timeout = new Promise<undefined>((resolve) => {
      cancel = () => resolve(undefined)
      timer = setTimeout(cancel, 3000)
      signal?.addEventListener('abort', cancel, { once: true })
    })
    try {
      const data = await Promise.race([source.read(lo, hi), timeout])
      if (!data || data.length !== channels || data.some((c) => c.length !== hi - lo)) return
      for (const c of data) {
        for (let i = 0; i < c.length; i++) {
          if (!Number.isFinite(c[i])) return
          const frame = Math.min(count - 1, Math.floor(((lo + i - first) * 1000) / (rate * ms)))
          peaks[frame] = Math.max(peaks[frame], Math.abs(c[i]))
        }
      }
    } catch {
      return
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel!)
      signal?.throwIfAborted()
    }
  }
  return peaks
}

// Only move *into* a deletion. Keep a low breath as well as the 15 ms
// crossfade handle. Don't jump across a short dip in the middle of a syllable.
function handle(peaks: Float32Array) {
  if (peaks.subarray(0, 7).some((p) => p < 0.018)) return 0
  let quiet = -1
  for (let i = 7; i < peaks.length; i++) {
    if (peaks[i] <= 0.003) {
      if (quiet < 0) quiet = i
      if (i - quiet >= 9) return (quiet - 5) * 5 + 25
    } else if (quiet >= 0) return 0
  }
  return 0
}

export async function suggestEdges(doc: Arrangement, source: AudioSource, cut: Cut, signal?: AbortSignal) {
  const { left, right, first, last, nominalStart: a, nominalEnd: b } = cut
  const unchanged = { left, right }
  const tokens = doc.tokens,
    before = tokens[first - 1],
    after = tokens[last + 1]
  if (
    left ||
    right ||
    cut.span < 140 ||
    !before ||
    !after ||
    isDownmixed(source) ||
    !oneSpan(doc, a - 0.025, b + 0.025)
  )
    return unchanged
  for (let i = first - 1; i <= last + 1; i++) {
    const t = tokens[i]
    if (
      t.protected ||
      t.reviewBefore ||
      t.mediaOnly ||
      t.waveCut ||
      needsGapReview(t) ||
      t.speaker !== before.speaker ||
      (i >= first && (t.breakBefore || t.leadIn)) ||
      (i >= first && i <= last && (!t.deleted || t.trim))
    )
      return unchanged
  }
  const reach = Math.min(36, Math.floor(cut.span / 10)) * 0.005
  const l = await readEnvelope(source, a - 0.025, a + reach, 5, signal)
  if (!l) return unchanged
  const r = await readEnvelope(source, b - reach, b + 0.025, 5, signal)
  if (!r) return unchanged
  const start = handle(l),
    end = handle(r.reverse())
  // The nominal cut can include unlabelled time after a short word.
  // No proposed edge may give back more than a quarter of the actual
  // first/last token or one third of a single label in total.
  const firstLength = tokens[first].end - tokens[first].start
  const lastLength = tokens[last].end - tokens[last].start
  if (
    start + end > cut.span ||
    start > firstLength * 250 ||
    end > lastLength * 250 ||
    (first === last && start + end > (firstLength * 1000) / 3)
  )
    return unchanged
  return { left: start, right: -end || 0 }
}
