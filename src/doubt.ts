import type { Token } from './edl'

/** Recognition was not sure about this word and nobody has corrected it. */
export const doubtful = (t: Token) => !!t.unsure && !t.deleted && t.originalText === undefined

/** The next doubtful word after a position, starting over after the last. */
export function nextDoubt(tokens: readonly Token[], after: number) {
  const all = tokens.flatMap((t, i) => (doubtful(t) ? [i] : []))
  if (!all.length) return
  return { index: all.find((i) => i > after) ?? all[0], count: all.length }
}
