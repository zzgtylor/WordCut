import { readEnvelope } from './acoustics'
import {
  LONG_FADE,
  buildPlan,
  editedAt,
  needsGapReview,
  TIME_EPSILON,
  type Arrangement,
  type Edit,
  type Token,
} from './edl'
import { sequenceLength } from './sequence'
import type { AudioSource } from './source'
import type { WordReview } from './wordEdits'

export type PauseSettings = { threshold: number; keep: number }
export const defaultPauses: PauseSettings = { threshold: 0.8, keep: 0.3 }
export type DeleteEdit =
  Extract<Edit, { type: 'toggle' }> | (Extract<Edit, { type: 'compose' }> & { gaps: number[] })

function guarded(t: Token) {
  return (
    t.deleted ||
    t.protected ||
    t.mediaOnly ||
    t.waveCut ||
    t.trim ||
    t.keep != null ||
    t.keepSide ||
    t.leadIn ||
    t.breakBefore ||
    t.reviewBefore ||
    t.reviewAfter ||
    t.audible ||
    t.unsure ||
    needsGapReview(t)
  )
}

// A seam is the interval between two words that will remain audible. Only a
// NEW word deletion can open one. Walk the source spans in document order:
// a physical splice is a boundary even without a breakBefore marker.
function seams(
  { tokens, sequence }: Arrangement,
  dropped: Set<number>,
  { threshold, keep }: PauseSettings,
) {
  const groups: number[][] = []
  let left = -1,
    span = 0,
    end = 0
  for (let right = 0; right < tokens.length; right++) {
    const word = tokens[right]
    if (word.kind !== 'word' || word.deleted || dropped.has(right)) continue
    const first = left
    left = right
    if (first < 0 || right - first < 3) continue
    while (span < sequence.length && end <= tokens[first].start + TIME_EPSILON) {
      const s = sequence[span++]
      end += s.end - s.start
    }
    if (word.end > end + TIME_EPSILON) continue
    let removed = false,
      safe = true,
      seconds = 0
    const gaps: number[] = []
    for (let i = first; i <= right; i++) {
      const t = tokens[i]
      if (guarded(t) || t.speaker !== word.speaker) {
        safe = false
        break
      }
      if (t.kind === 'word') removed ||= dropped.has(i)
      else if (!dropped.has(i)) {
        if (t.end - t.start <= keep + TIME_EPSILON) {
          safe = false
          break
        }
        gaps.push(i)
        seconds += t.end - t.start
      }
    }
    if (safe && removed && seconds > threshold + TIME_EPSILON) groups.push(gaps)
  }
  return groups
}

// Inspect the actual samples, including a fade margin. Overview bars are
// subsampled and may be incomplete. Do not infer silence from a transcript,
// a single channel, or a failed read. Keep both sides if either is unsafe.
async function quietGaps(
  groups: number[][],
  tokens: Token[],
  dropped: Set<number>,
  source: AudioSource,
  keep: number,
  signal?: AbortSignal,
  onUnverified?: () => void,
) {
  const margin = Math.max(0, keep / 2 - LONG_FADE)
  const verified: number[] = []
  let unverified = false
  next: for (const [n, group] of groups.entries()) {
    // Yield periodically even if all PCM is already in memory.
    if (n && n % 16 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
    for (const i of group) {
      const t = tokens[i]
      const left = dropped.has(i - 1),
        right = dropped.has(i + 1)
      const from = t.start + (left ? 0 : margin)
      const to = t.end - (right ? 0 : margin)
      const peaks = await readEnvelope(source, from, to, 1, signal)
      if (!peaks) {
        unverified = true
        continue next
      }
      // Upsampling can produce an inter-sample peak just beyond a word.
      // Allow one isolated 1 ms bin per dropped edge. Further into the
      // pause even a single quiet syllable on another channel vetoes it.
      let seenLeft = false,
        seenRight = false
      for (let frame = 0; frame < peaks.length; frame++) {
        if (peaks[frame] <= 0.003) continue
        const distance = Math.min(left ? frame : Infinity, right ? peaks.length - 1 - frame : Infinity)
        if (distance >= 5 || peaks[frame] > (distance === 0 ? 0.008 : 0.0032)) continue next
        if (distance === frame) {
          if (seenLeft) continue next
          seenLeft = true
        } else {
          if (seenRight) continue next
          seenRight = true
        }
      }
    }
    verified.push(...group)
  }
  if (unverified) onUnverified?.()
  return verified
}

// One directional pause and the adjacent deletion form a single cut. Store
// the side with the edit so project reloads and reorders preserve the join.
// Ordinary edits and restores keep exact synchronous toggle semantics.
export function planPauseEdit(
  doc: Arrangement,
  indices: number[],
  source: AudioSource,
  settings: PauseSettings = defaultPauses,
  signal?: AbortSignal,
  onUnverified?: () => void,
): DeleteEdit | Promise<DeleteEdit> {
  const plain: DeleteEdit = { type: 'toggle', indices }
  const { tokens } = doc
  if (
    !indices.length ||
    !Number.isFinite(settings.keep) ||
    settings.keep <= 0 ||
    indices.some(
      (i) =>
        !tokens[i] ||
        tokens[i].deleted ||
        tokens[i].protected ||
        tokens[i].keep != null ||
        needsGapReview(tokens[i]),
    )
  )
    return plain
  const dropped = new Set(indices)
  const groups = seams(doc, dropped, settings)
  if (!groups.length) return plain
  return quietGaps(groups, tokens, dropped, source, settings.keep, signal, onUnverified).then(
    (gaps): DeleteEdit => {
    if (!gaps.length) return plain
    const next = tokens.slice()
    for (const i of dropped) next[i] = { ...tokens[i], deleted: true }
    for (const i of gaps) {
      const left = dropped.has(i - 1),
        right = dropped.has(i + 1)
      next[i] = {
        ...tokens[i],
        keep: settings.keep,
        keepSide: left === right ? 'both' : left ? 'end' : 'start',
      }
    }
    return { type: 'compose', document: { ...doc, tokens: next }, focus: indices[0], gaps }
  })
}

// A Word review has its own corrections and note positions. Keep the exact
// version available for comparison and never match new neighbors after a move.
export async function withWordPauses(
  doc: Arrangement,
  review: WordReview,
  source: AudioSource,
  settings: PauseSettings = defaultPauses,
  signal?: AbortSignal,
  onUnverified?: () => void,
): Promise<WordReview> {
  if (!review.removed || review.moved) return review
  const indices =
    review.dropped ??
    review.next.tokens.flatMap((t, i) => (t.deleted && !doc.tokens[i]?.deleted ? [i] : []))
  if (!indices.length) return review
  const fresh = new Set(indices)
  const extraGuards = new Set(review.mergedGuards)
  const beforeCut: Arrangement = {
    ...review.next,
    tokens: review.next.tokens.map((t, i) =>
      fresh.has(i) ? { ...t, deleted: false } : extraGuards.has(i) ? { ...t, unsure: true } : t,
    ),
  }
  const action = await planPauseEdit(beforeCut, indices, source, settings, signal, onUnverified)
  if (action.type === 'toggle') return review
  const tokens = review.next.tokens.slice()
  for (const i of action.gaps) tokens[i] = action.document.tokens[i]
  const plan = buildPlan(tokens, sequenceLength(review.next.sequence))
  return {
    ...review,
    next: { ...review.next, tokens },
    total: plan.total,
    comments: review.comments.map((c) => ({ ...c, at: editedAt(plan, tokens[c.index].start) })),
  }
}
