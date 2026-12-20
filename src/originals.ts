import type { Token } from './edl'
import { tr } from './i18n'

export function continuesOriginal(tokens: Token[], i: number) {
  const t = tokens[i],
    prev = tokens[i - 1]
  return (
    t?.originalPart !== undefined &&
    !t.breakBefore &&
    prev?.originalPart !== undefined &&
    prev.originalPart + 1 === t.originalPart &&
    t.originalText === prev.originalText
  )
}

type Replacement = { first: number; last: number; count: number }

// Use the input boundaries to distinguish identical but independent words.
// Each replacement either collapses a range, splits one word, or removes media.
// The output array is new, but it can still share token objects with history.
export function relinkOriginals(before: Token[], after: Token[], edits: Replacement[]) {
  if (!edits.length) return
  let input = 0,
    out = 0,
    part = 0
  function append(first: number, last: number, count: number) {
    const token = before[first]
    let shared = token.originalPart !== undefined
    for (let k = first + 1; shared && k <= last; k++) shared = continuesOriginal(before, k)
    if (!shared) {
      if (count && (continuesOriginal(before, first) || continuesOriginal(before, last + 1)))
        throw new Error(
          tr(
            '请选中共用原文的完整字词，或分开校正。',
            'Select the whole shared spelling or correct each word separately.',
          ),
        )
      part = 0
      out += count
      return
    }
    if (!continuesOriginal(before, first)) part = 0
    for (let i = 0; i < count; i++, out++, part++) {
      if (part >= 240)
        throw new Error(tr('同一个原词最多可拆成 240 项。', 'One original word can have up to 240 parts.'))
      const t = after[out]
      if (t.originalPart !== part || t.originalText !== token.originalText)
        after[out] = { ...t, originalText: token.originalText, originalPart: part }
    }
  }
  function unchanged(end: number) {
    for (; input < end; input++) {
      if (before[input].originalPart !== undefined) append(input, input, 1)
      else out++
    }
  }
  for (const { first, last, count } of edits) {
    unchanged(first)
    append(first, last, count)
    input = last + 1
  }
  unchanged(before.length)
}
