import type { AudioSource } from './source'
import { type Arrangement, buildPlan, type Plan } from './edl'
import { cutDetails, writeHandles, auditionAt } from './trim'
import { sequenceLength } from './sequence'
import { tr } from './i18n'
import { suggestEdges } from './acoustics'

export type Decision = 'accept' | 'restore'
export type Suggestions = Map<number, { left: number; right: number }>
const invalid = () =>
  new Error(tr('相邻剪口已变动，请重新复核。', 'A neighbouring cut changed. Review the cuts again.'))

// Decisions always index the original, merged cuts. Restore a group only
// once, even if it combines several deleted labels. Never mutate history.
export function applyReview(
  doc: Arrangement,
  choices: ReadonlyMap<number, Decision>,
  suggestions: Suggestions = new Map(),
) {
  if (!choices.size) return doc
  const duration = sequenceLength(doc.sequence)
  const cuts = cutDetails(doc.tokens, duration)
  const tokens = doc.tokens.slice()
  let changed = false
  for (const [index, choice] of choices) {
    const cut = cuts[index]
    if (!cut) throw invalid()
    if (choice === 'restore') {
      for (let i = cut.first; i <= cut.last; i++) {
        const t = tokens[i]
        if (t.protected || (!t.deleted && t.keep === undefined)) throw invalid()
        const kept = (tokens[i] = { ...t, deleted: false })
        delete kept.keep
        delete kept.keepSide
        delete kept.trim
      }
      changed = true
    } else if (choice === 'accept') {
      const suggestion = suggestions.get(index)
      if (!suggestion) continue
      writeHandles(tokens, cut, suggestion.left, suggestion.right)
      changed = true
    }
  }
  if (!changed) return doc
  // Restoring a cut can release a constraint on an old manual trim.
  // Retain the exact audible edges the reviewer heard.
  const remaining = cutDetails(tokens, duration)
  let k = 0
  for (let i = 0; i < cuts.length; i++) {
    if (choices.get(i) === 'restore') continue
    const was = cuts[i],
      now = remaining[k++]
    if (
      !now ||
      was.first !== now.first ||
      was.last !== now.last ||
      Math.abs(was.nominalStart - now.nominalStart) > 1e-7 ||
      Math.abs(was.nominalEnd - now.nominalEnd) > 1e-7
    )
      throw invalid()
    const expected = (choices.get(i) === 'accept' && suggestions.get(i)) || was
    if (expected.left !== now.left || expected.right !== now.right)
      writeHandles(tokens, now, expected.left, expected.right)
  }
  if (k !== remaining.length) throw invalid()
  return { ...doc, tokens }
}

// This is an audition of the cut under review, even when a restoration
// is queued. Finish the review to hear all queued changes in the editor.
export function reviewClip(doc: Arrangement, index: number, original: boolean, plan?: Plan): Plan {
  const duration = sequenceLength(doc.sequence)
  const current = plan ?? buildPlan(doc.tokens, duration)
  const cut = current.cuts[index]
  if (!cut) throw invalid()
  if (!original) return auditionAt(current, index)
  const start = Math.max(0, cut.start - 1.2),
    end = Math.min(duration, cut.end + 1.2)
  return { clips: [{ start, end, offset: 0 }], cuts: [], total: end - start }
}

export async function scanEdges(
  doc: Arrangement,
  source: AudioSource,
  signal: AbortSignal,
  progress: (done: number) => void,
) {
  const cuts = cutDetails(doc.tokens, sequenceLength(doc.sequence))
  const suggestions: Suggestions = new Map()
  signal.throwIfAborted()
  for (const [i, cut] of cuts.entries()) {
    const result = await suggestEdges(doc, source, cut, signal)
    signal.throwIfAborted()
    if (result.left !== cut.left || result.right !== cut.right) suggestions.set(i, result)
    progress(i + 1)
    // A sequence of cached reads can otherwise starve the cancel button.
    if ((i + 1) % 16 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
    signal.throwIfAborted()
  }
  return suggestions
}
