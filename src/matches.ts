import { lastBefore, type Token } from './edl'

export type TextHit = { offset: number; length: number }
export type Sel = { anchor: number; edge: number; partial?: TextHit; mixed?: true }
const normalized = (s: string) => s.toLowerCase().replace(/\s/gu, '')

// A search result points into labels. A media operation consumes whole
// timestamps, including any gaps in between. Preserve both coordinates.
function indexText(tokens: Token[], show: boolean) {
  let text = ''
  const mapping: number[] = [],
    starts: number[] = [],
    firstContent: number[] = [],
    lastContent: number[] = [],
    skipped: number[] = [],
    removed = [0]
  let gaps = 0
  tokens.forEach((t, i) => {
    removed.push(removed[i] + Number(t.deleted))
    if (t.kind !== 'word' || (!show && t.deleted) || t.mediaOnly) {
      gaps++
      return
    }
    skipped[i] = gaps
    starts[i] = text.length
    const s = normalized(t.text)
    text += s
    for (let j = 0; j < s.length; j++) mapping.push(i)
    // Repeated matches in a single long cue must not rescan the prefix and suffix.
    let cursor = starts[i]
    firstContent[i] = text.length
    lastContent[i] = cursor
    for (const ch of s) {
      if (/[\p{L}\p{N}\p{S}]/u.test(ch)) {
        firstContent[i] = Math.min(firstContent[i], cursor)
        lastContent[i] = cursor + ch.length
      }
      cursor += ch.length
    }
  })
  function hit(pos: number, length: number): Sel {
    const anchor = mapping[pos],
      edge = mapping[pos + length - 1]
    const result: Sel = { anchor, edge }
    const cuts = removed[edge + 1] - removed[anchor]
    if (cuts > 0 && cuts < edge - anchor + 1) result.mixed = true
    if (
      skipped[anchor] !== skipped[edge] ||
      firstContent[anchor] < pos ||
      lastContent[edge] > pos + length
    ) {
      result.partial = { offset: pos - starts[anchor], length }
    }
    return result
  }
  return { text, hit }
}
export function findMatches(tokens: Token[], query: string, show: boolean) {
  const result: Sel[] = []
  const q = normalized(query)
  if (!q) return result
  const { text, hit } = indexText(tokens, show)
  let pos = text.indexOf(q)
  while (pos !== -1) {
    result.push(hit(pos, q.length))
    pos = text.indexOf(q, pos + q.length)
  }
  return result
}

const compareHits = (a: Sel, b: Sel) =>
  a.anchor - b.anchor || (a.partial?.offset ?? 0) - (b.partial?.offset ?? 0)

/** Find the visited hit again after the list changes, or its nearest neighbor. */
export function resumeMatch(matches: readonly Sel[], from: Sel | undefined) {
  if (!from) return matches.length ? 0 : -1
  return Math.min(lastBefore(matches, (m) => compareHits(m, from) < 0) + 1, matches.length - 1)
}

/** Step from the last hit the user visited. A cut can remove that hit from the
 * list, so its position in the transcript decides what comes next, not its index. */
export function stepMatch(matches: readonly Sel[], from: Sel | undefined, step: 1 | -1) {
  if (!matches.length) return -1
  if (!from) return step > 0 ? 0 : matches.length - 1
  const index = matches.indexOf(from)
  if (index >= 0) return (index + step + matches.length) % matches.length
  const order = (m: Sel) => compareHits(m, from)
  // Hits are in transcript order, so both neighbors come from binary searches.
  if (step > 0) return (lastBefore(matches, (m) => order(m) <= 0) + 1) % matches.length
  const before = lastBefore(matches, (m) => order(m) < 0)
  return before >= 0 ? before : matches.length - 1
}

export function rematch(tokens: Token[], first: number, count: number, { offset, length }: TextHit) {
  const { text, hit } = indexText(tokens.slice(first, first + count), true)
  if (offset < 0 || length <= 0 || offset + length > text.length) return null
  const sel = hit(offset, length)
  return { ...sel, anchor: first + sel.anchor, edge: first + sel.edge }
}
