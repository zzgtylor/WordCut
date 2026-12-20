import { editedAt, type Token, type Plan } from './edl'
import { cutDetails, trimKey, validTrim } from './cutRanges'
import { previewPlan } from './repair'
import { tr } from './i18n'
export { cutDetails }

export function tuneCut(tokens: Token[], duration: number, index: number, left: number, right: number) {
  const next = tokens.slice()
  writeHandles(next, cutDetails(tokens, duration)[index], left, right)
  return next
}

// Copy each touched token in the caller's private working array.
export function writeHandles(
  next: Token[],
  cut: ReturnType<typeof cutDetails>[number],
  left: number,
  right: number,
) {
  if (
    !cut ||
    !validTrim({ left, right, keep: 0 }) ||
    left < cut.minIn ||
    right > cut.maxOut ||
    right < -cut.span ||
    left > cut.span + right ||
    left > cut.span
  )
    throw new Error(
      tr('剪口超出可调整范围。', 'These handles would cross a protected boundary or each other.'),
    )
  for (const i of new Set([cut.first, cut.last])) {
    const t = (next[i] = { ...next[i] })
    const keep = trimKey(t)!
    const { left: oldLeft, right: oldRight } = t.trim?.keep === keep ? t.trim : { left: 0, right: 0 }
    const trim = { left: i === cut.first ? left : oldLeft, right: i === cut.last ? right : oldRight, keep }
    if (trim.left || trim.right) t.trim = trim
    else delete t.trim
  }
}
export function auditionAt(plan: Plan, index: number, radius = 1.2) {
  const center = editedAt(plan, plan.cuts[index].start)
  return previewPlan(plan, center - radius, center + radius)
}
