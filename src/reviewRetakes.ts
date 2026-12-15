import type { Suggestion } from './ai'
import { needsGapReview, type Token } from './edl'
import { tr } from './i18n'

// A speaker can change the entire sentence after a repair cue. In this case
// we can locate the cue, but cannot infer which earlier facts to discard.
const cueStart = /^[哎诶誒欸唉呃哦嗯等不抱对對说說刚剛我那]/u
// Require both an interruption and a restart. An apology or a request
// to repeat something is meaningful speech on its own.
const interruption =
  /^[哎诶誒欸唉呃哦嗯]?(?:等(?:等|一下|一等|一?[会會][儿兒]?)|(?:不[对對]){1,2}|抱歉|[对對]不起|不好意思|我?(?:[刚剛][才刚剛]我?)?(?:那一?句)?[说說][错錯]了)[啊呀]?/u
const restart =
  /^(?:[让讓]?我)?(?:再?重(?:新)?[说說講讲錄录来來]|[从從][头頭]再?[说說])(?:一遍|一次|一下)$/u
function isRestart(lead: string, rest: string, stopped: boolean) {
  if (restart.test(rest)) return true
  if (/(?:不[对對]|[说說][错錯]了)/u.test(lead))
    return (
      /^(?:我)?(?:重(?:新)?[来來][过過]|再[来來]一[遍次])$/u.test(rest) ||
      (stopped && /^我?重[来來]$/u.test(rest))
    )
  return stopped && /^[让讓]?我重(?:新)?[说說录錄讲講]$/u.test(rest)
}
const joinedSubject = /^([我你他她])(?:[觉覺]得|[认認][为為]|打算|希望|想|[准準][备備]|知道)/u
const speech = /[\p{L}\p{N}]/u
const pronoun = /^(?:我|你|他|她|I)$/u
const stop = /[。．.…⋯]$/u
const context =
  /(?:[说說讲講读讀写寫叫讓让]|例如|比如|不是|不要|[没沒]有|不能|[别別])[哎诶誒欸唉呃哦嗯]?我?(?:[刚剛][才刚剛]我?)?(?:那一?句)?$/u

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
  // tokenize() inserts a pause for gaps over 400 ms. Look through at most
  // one short, unedited gap, measuring the whole interval between words.
  const adjacent = (index: number, step: -1 | 1) => {
    let j = index + step
    const gap = tokens[j]
    if (gap?.kind === 'pause') {
      if (
        quoted[j] ||
        gap.deleted ||
        gap.protected ||
        gap.breakBefore ||
        gap.mediaOnly ||
        gap.keep !== undefined ||
        needsGapReview(gap) ||
        gap.speaker !== tokens[index].speaker
      )
        return -1
      j += step
    }
    if (!clean(j) || tokens[j].speaker !== tokens[index].speaker) return -1
    const duration = step === 1 ? tokens[j].start - tokens[index].end : tokens[index].start - tokens[j].end
    return duration >= -1e-6 && duration <= 0.75 ? j : -1
  }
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
    // A recognizer may attach the second subject to a whole clause. Only
    // the first, separately timed pronoun can be offered for removal.
    if (
      /^[我你他她][,，]?$/.test(word) &&
      (!prev || prev.speaker !== t.speaker || stop.test(prev.text)) &&
      t.end - t.start <= 0.45 &&
      follows(i + 1, 0.35)
    ) {
      const second = tokens[i + 1].text.trim()
      if (
        joinedSubject.exec(second)?.[1] === word[0] &&
        !/[!?！？]/.test(second) &&
        !tokens[i + 2]?.text.trim().startsWith(second)
      ) {
        found.push({
          start: i,
          end: i,
          reviewFirst: true,
          reason: tr(
            '开头的代词可能重复。请试听单独的第一个词，保留后面完整的句子。',
            'The sentence may start twice. Check the isolated first word and keep the full clause.',
          ),
        })
      }
    }
    if (!cueStart.test(word)) continue
    const previous = adjacent(i, -1)
    const before = tokens[previous]
    if (!before || !speech.test(before.text) || /[!?！？]$/u.test(before.text)) continue
    // ASR may split 没有 or the start of 我说错了. Check the preceding
    // phrase so a blocked quotation cannot match again one token later.
    let lead = before.text
    let k = previous
    for (let n = 0; n < 8 && lead.length < 18; n++) {
      k = adjacent(k, -1)
      if (k < 0) break
      lead = tokens[k].text + lead
    }
    if (context.test(lead.replace(/[\s,，：:。．.…⋯]/gu, ''))) continue
    let key = ''
    for (let j = i; j < Math.min(i + 22, tokens.length);) {
      const cur = tokens[j]
      if (cur.end - t.start > 7 || /[?!！？:：]/u.test(cur.text)) break
      key += cur.text.replace(/[\s，,。．.…⋯、]/gu, '')
      if (key.length > 19) break
      const next = adjacent(j, 1)
      if (next < 0) break
      const opening = interruption.exec(key)?.[0]
      if (
        opening &&
        isRestart(opening, key.slice(opening.length), stop.test(cur.text)) &&
        speech.test(tokens[next].text) &&
        !/^[!?！？]/u.test(tokens[next].text)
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
      if ((stop.test(cur.text) && opening !== key) || tokens[next].start - cur.end > 0.55) break
      j = next
    }
  }
  return found
}
