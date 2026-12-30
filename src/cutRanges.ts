import type { Range, Token } from './edl'

export const PRE_ROLL = 0.03
const epsilon = 1e-7
/** A time span without word labels may still contain speech. Always use the
 * original span to decide if the user needs to check it, including old drafts. */
export function needsGapReview(t: Token) {
  return t.kind === 'pause' && (!!t.audible || !!t.reviewBefore || t.end - t.start > 5 + epsilon)
}

export type Trim = { left: number; right: number; keep: number }
export function validTrim(v: Trim) {
  return (
    !!v &&
    [v.left, v.right].every((n) => Number.isInteger(n) && Math.abs(n) <= 250) &&
    Number.isFinite(v.keep) &&
    v.keep >= 0
  )
}
export const mediaStart = (t: Token) => Math.max(0, t.start - (t.leadIn ?? 0))
export const trimKey = (token: Token) => (token.deleted ? 0 : token.keep)
function active(t: Token) {
  return t.trim && validTrim(t.trim) && t.trim.keep === trimKey(t) ? t.trim : undefined
}
// Keep the edges next to speech. Freeze this choice before a structural
// edit changes a gap's position in the document.
function gapSide(tokens: readonly Token[], i: number): NonNullable<Token['keepSide']> {
  if (tokens[i].keepSide) return tokens[i].keepSide!
  if (i === 0) return 'end'
  const next = tokens[i + 1]
  return !next || (next.protected && next.kind === 'pause') ? 'start' : 'both'
}
export function anchorGap(tokens: readonly Token[], i: number) {
  const token = tokens[i]
  return token.keep !== undefined && !token.keepSide ? { ...token, keepSide: gapSide(tokens, i) } : token
}

// Merge nominal cuts before applying handles. If edits join or split a group,
// only adjustments at the two currently exposed edges affect the result.
export function cutDetails(tokens: readonly Token[], duration: number) {
  const cuts: (Range & { first: number; last: number })[] = []
  let previousSpeechEnd = 0
  function cut(start: number, end: number, index: number) {
    if (end - start <= epsilon) return
    const previous = cuts.at(-1)
    if (previous && start <= previous.end + epsilon) {
      previous.end = Math.max(previous.end, end)
      previous.last = index
    } else cuts.push({ start, end, first: index, last: index })
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind === 'word') previousSpeechEnd = Math.max(previousSpeechEnd, token.end)
    if (token.protected) continue
    if (token.deleted) {
      if (token.waveCut) {
        cut(token.start, token.end, i)
        continue
      }
      const next = tokens[i + 1]
      const start = i === 0 ? 0 : mediaStart(token)
      let end = next ? mediaStart(next) : duration
      // Leave a consonant/breath pad only where unlabelled audio exists.
      // The end of a removed word is the lower bound, even if timestamps touch.
      if (next?.kind === 'word' && !next.deleted && !next.breakBefore && !next.leadIn) {
        end =
          next.reviewBefore && token.kind === 'word'
            ? previousSpeechEnd
            : Math.max(previousSpeechEnd, end - PRE_ROLL)
      }
      cut(start, end, i)
    } else if (token.kind === 'pause' && token.keep !== undefined) {
      const span = token.end - token.start
      if (!Number.isFinite(token.keep) || token.keep <= 0 || token.keep >= span) continue
      const side = gapSide(tokens, i)
      const left = side === 'end' ? 0 : side === 'start' ? token.keep : token.keep / 2
      cut(token.start + left, token.end - (token.keep - left), i)
    }
  }

  let protectedEnd = 0,
    checked = 0
  return cuts.map(({ start, end, first, last }, i) => {
    while (checked < first) {
      const item = tokens[checked++]
      if (item.protected || needsGapReview(item)) protectedEnd = Math.max(protectedEnd, item.end)
    }
    const a = tokens[first],
      b = tokens[last],
      prev = tokens[first - 1],
      next = tokens[last + 1]
    // Neither of two neighboring edits may consume the last few samples
    // of the retained island. A shortened gap cannot eat into speech.
    const leftLimit =
      !a.deleted || (a.waveCut && (a.breakBefore || (prev?.kind === 'word' && !prev.mediaOnly)))
        ? a.start
        : !prev
          ? 0
          : prev.protected
            ? prev.end
            : prev.start + Math.min(0.012, (prev.end - prev.start) / 2)
    const rightLimit =
      !b.deleted || (b.waveCut && (next?.breakBefore || (next?.kind === 'word' && !next.mediaOnly)))
        ? b.end
        : !next
          ? duration
          : next.protected || needsGapReview(next)
            ? mediaStart(next)
            : next.reviewBefore && b.kind === 'word'
              ? b.end
              : next.end - Math.min(0.012, (next.end - next.start) / 2)
    const lo = i ? Math.max(leftLimit, (start + cuts[i - 1].end) / 2 + 0.001) : leftLimit
    const hi =
      i + 1 < cuts.length ? Math.min(rightLimit, (end + cuts[i + 1].start) / 2 - 0.001) : rightLimit
    // Normalize the -0 produced by ceil(-epsilon) at an exact boundary.
    const minIn =
      0 + Math.max(-250, Math.min(0, Math.ceil((Math.max(lo, protectedEnd) - start) * 1000 - epsilon)))
    const maxOut = Math.min(250, Math.max(0, Math.floor((hi - end) * 1000 + epsilon)))
    const span = Math.max(0, Math.floor((end - start) * 1000 + epsilon) - 1)
    const left = Math.max(minIn, Math.min(span, active(a)?.left ?? 0))
    const right = Math.min(maxOut, Math.max(-span, left - span, active(b)?.right ?? 0))
    return {
      first,
      last,
      nominalStart: start,
      nominalEnd: end,
      start: Math.max(0, start + left / 1000),
      end: Math.min(duration, end + right / 1000),
      minIn,
      maxOut,
      span,
      left,
      right,
    }
  })
}
