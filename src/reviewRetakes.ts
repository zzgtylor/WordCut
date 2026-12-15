import type { Suggestion } from './ai'
import type { Token } from './edl'
import { tr } from './i18n'

// A speaker can change the entire sentence after a repair cue. In this case
// we can locate the cue, but cannot infer which earlier facts to discard.
const cueStart = /^(?:等|不对|不對|不$|抱|对|對|说|說|刚|剛)/
const cue =
  /^(?:等(?:等|一下|一等|一[会會][儿兒]?)|不[对對]|抱歉|[对對]不起|(?:[刚剛]才)?(?:我)?[说說][错錯]了)(?:[让讓]?我)?(?:重(?:新)?[说說錄录](?:一遍|一次)|(?:重(?:新)?[来來]|[从從][头頭]再[说說])(?:一遍|一次))$/u
const speech = /[\p{L}\p{N}]/u
const pronoun = /^(?:我|你|他|她|I)$/u
const stop = /[。.…]$/u
const context =
  /(?:[说說]|[讲講]|[读讀]|[写寫]|[叫讓让]|例如|比如|不是|不要|[没沒]有|不能|[别別])[,，：:。…]*$/u

/** Only return spans that can be removed at real word timestamps. These are
 * ambiguous suggestions: a user must select each one, even after a rescan. */
export function reviewRetakes(tokens: readonly Token[], quoted: Uint8Array) {
  const found: Suggestion[] = []
  const clean = (i: number) => {
    const t = tokens[i]
    return (
      t &&
      !quoted[i] &&
      t.kind === 'word' &&
      !t.mediaOnly &&
      !t.protected &&
      !t.deleted &&
      !t.breakBefore &&
      t.keep === undefined &&
      t.text.length <= 100 &&
      t.end > t.start
    )
  }
  const follows = (i: number, max: number) =>
    clean(i) &&
    tokens[i].speaker === tokens[i - 1].speaker &&
    tokens[i].start >= tokens[i - 1].end - 1e-6 &&
    tokens[i].start - tokens[i - 1].end <= max
  for (let i = 0; i < tokens.length; i++) {
    if (!clean(i)) continue
    const t = tokens[i],
      prev = tokens[i - 1],
      word = t.text.trim()
    if (
      pronoun.test(word) &&
      (!prev || prev.speaker !== t.speaker || stop.test(prev.text)) &&
      t.end - t.start <= 0.45 &&
      follows(i + 1, 0.35) &&
      tokens[i + 1].text.trim() === word &&
      tokens[i + 1].end - tokens[i + 1].start <= 0.45 &&
      follows(i + 2, 0.45)
    ) {
      const next = tokens[i + 2].text.trim()
      if (speech.test(next) && !pronoun.test(next) && !/^[?!！？]/u.test(next) && !next.startsWith(word)) {
        found.push({
          start: i + 1,
          end: i + 1,
          reviewFirst: true,
          reason: tr(
            '开头的代词可能说了两次。请试听，确认是否删去第二次。',
            'A repeated subject may be a stutter. Listen before removing the second one.',
          ),
        })
      }
    }
    if (
      !cueStart.test(word) ||
      !i ||
      !clean(i - 1) ||
      !follows(i, 0.75) ||
      !speech.test(prev.text) ||
      context.test(prev.text) ||
      /[!?！？]$/u.test(prev.text)
    )
      continue
    let key = ''
    for (let j = i; j < Math.min(i + 18, tokens.length); j++) {
      const cur = tokens[j]
      if ((j !== i && !follows(j, 0.55)) || cur.end - t.start > 7 || /[?!！？:：]/u.test(cur.text)) break
      key += cur.text.replace(/[\s，,。.…、]/gu, '')
      if (key.length > 19) break
      if (
        cue.test(key) &&
        follows(j + 1, 0.75) &&
        speech.test(tokens[j + 1].text) &&
        !/^[!?！？]/u.test(tokens[j + 1].text)
      ) {
        found.push({
          start: i,
          end: j,
          reviewFirst: true,
          reason: tr(
            '只标记重录提示，保留前面的信息。请先试听。',
            'Only the restart cue is marked. Listen first and keep the earlier details.',
          ),
        })
        i = j
        break
      }
      if (stop.test(cur.text)) break
    }
  }
  return found
}
