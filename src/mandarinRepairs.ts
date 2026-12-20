import type { Token } from './edl'
import type { Suggestion } from './ai'
import { tr } from './i18n'

type Repair = Suggestion & { preserve: [number, number]; takeStart?: number }
const command =
  /(?:算了|停一下|稍等)?(?:[刚剛][才刚剛])?[这這那]一?[段句](?:不要了?|[删刪剪掐]掉)(?:我|我[们們])?(?:[从從][头頭]|重(?:新)?)(?:[录錄][制製]?|[来來说說讲講])(?:一遍|一次)?/gu
const endsWithCommand = new RegExp(command.source + '$', 'u')
const correction = /(?:我?[说說][错錯]了|不[对對])(?:[应應][该該])?是/gu
const quantity =
  /[零〇一二三四五六七八九十百千万萬亿億两兩\d]+(?:元|块钱?|塊錢?|人|个|個|天|年|月|日|号|號|点|點|分|秒|美元)?/gu
const weekday = /(?:下|本|这|這|上)?(?:周|週|星期|礼拜|禮拜)[一二三四五六日天]/gu
const blocked =
  /(?:[不勿未没沒别別非无無甭莫让讓说說问問讲講读讀寫写他她你您]|不要|别把|別把|不是|不该|不該|例如|比如|没有|沒有|禁止|不能|不要把|请勿|請勿)$/u
function editable(t: Token) {
  return (
    t.kind === 'word' &&
    !t.protected &&
    !t.mediaOnly &&
    !t.deleted &&
    !t.trim &&
    !t.waveCut &&
    !t.reviewBefore &&
    t.keep === undefined &&
    t.end > t.start
  )
}

const sentenceEnd = /[。．.…⋯！？!?；;]$/u
function internalPoint(tokens: readonly Token[], i: number, at: number) {
  const text = tokens[i].text
  if (!/[.．]/u.test(text[at])) return false
  const left = text.slice(0, at).trimEnd() || tokens[i - 1]?.text.trimEnd() || ''
  const right = text.slice(at + 1).trimStart() || tokens[i + 1]?.text.trimStart() || ''
  if (/\p{N}$/u.test(left) && /^\p{N}/u.test(right)) return true
  // Preserve the tail of a filename, email or domain mentioned in a retake.
  return (
    /[\p{L}\p{N}_-]$/u.test(left) && /^(?:[\p{Script=Latin}_-]|\p{N}+[\p{Script=Latin}_-])/u.test(right)
  )
}
function endsSentence(tokens: readonly Token[], i: number) {
  const text = tokens[i].text
  return sentenceEnd.test(text) && !internalPoint(tokens, i, text.length - 1)
}
function turnBreak(prev: Token | undefined, t: Token) {
  return (
    t.breakBefore ||
    (prev && (prev.speaker !== t.speaker || t.start < prev.end - 1e-7 || t.start - prev.end > 0.4 + 1e-7))
  )
}
// A recognition window may stop at a comma, a colon or just before an
// exclamation mark. The protected sentence includes its final timed word.
function replacementEnd(
  tokens: readonly Token[],
  quoted: Uint8Array,
  start: number,
  limit: number,
  shared = false,
) {
  let end = start
  while (end < limit) {
    const here = tokens[end],
      next = tokens[end + 1]
    if (shared && end === start) {
      // The first stop in this label can belong to the command itself.
      if (endsSentence(tokens, end)) break
    } else if (quoted[end]) {
      // A stop inside the quoted material belongs to the quote.
      if (/[”’」』»"＂＇'][^“‘「『«"＂＇']*[。．.…⋯！？!?；;]$/u.test(here.text)) break
    } else {
      let stop = false
      for (const m of here.text.matchAll(/[。．.…⋯！？!?；;]/gu)) {
        if (!internalPoint(tokens, end, m.index!)) {
          stop = true
          break
        }
      }
      if (stop) break
    }
    // Quoted labels cannot start a new command. They still belong to the
    // protected sentence, as do words following a quoted name.
    if (!editable(next) || turnBreak(here, next)) break
    end++
  }
  return end
}

// Only a literal discard command can offer the preceding take. Stay within
// the same uninterrupted, editable turn and require a real opening boundary.
function precedingTake(tokens: readonly Token[], first: number, cue: number, end: number) {
  let start = cue - 1
  if (start < first) return
  while (start > first && !endsSentence(tokens, start - 1)) {
    if (end - start >= 120 || tokens[end].end - tokens[start].start > 10) return
    start--
  }
  const prior = tokens[start - 1]
  if (
    prior &&
    !tokens[start].breakBefore &&
    prior.speaker === tokens[start].speaker &&
    prior.kind !== 'pause' &&
    !endsSentence(tokens, start - 1)
  )
    return
  if (end - start > 120 || tokens[end].end - tokens[start].start > 10) return
  const spoken = tokens
    .slice(start, cue)
    .map((t) => t.text)
    .join('')
  // A period after a contact number, identifier or ordinal can introduce
  // the next sentence even when it also starts with a digit. Offer cue only.
  const compact = spoken.replace(/[\s-]+/gu, '')
  if (
    /(?:\p{N}{4}|(?:第|拨打|撥打|电话|電話|热线|熱線|号码|號碼|编号|編號|短号|短號)[是为為]?\p{N}+)[.．]\p{N}/u.test(
      compact,
    )
  )
    return
  const phrase = spoken.replace(/(\p{N})\s*[.．]\s*(?=\p{N})/gu, '$1').replace(/[。．.…⋯！？!?；;]+$/u, '')
  if (!/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(phrase) || /[。．.…⋯！？!?；;\n「」“”'＂"《》]/u.test(phrase))
    return
  return start
}

// A shared timestamp is a request to refine the alignment, not a deletion.
export function alignmentHints(tokens: readonly Token[], quoted = new Uint8Array(tokens.length)) {
  return inspectMandarin(tokens, quoted).hints
}
function sharedLabels(tokens: readonly Token[], quoted: Uint8Array) {
  const hints: number[] = []
  const sharedRestarts = new Set<number>()
  for (const [i, t] of tokens.entries()) {
    if (quoted?.[i] || !editable(t) || !/\p{Script=Han}/u.test(t.text)) continue
    const s = t.text.replace(/[\s,，。．.…⋯、!！:：]/gu, '')
    if (/[“”「」？?]/u.test(s)) continue
    // First consume the complete command, including optional endings like
    // 录制 or 一遍. Only following speech makes the timestamp ambiguous.
    for (const match of s.matchAll(command)) {
      if (/^[\p{L}\p{N}]/u.test(s.slice(match.index! + match[0].length))) {
        sharedRestarts.add(i)
        break
      }
    }
    if (
      /(?:[说說][错錯]了|不[对對])(?:[应應][该該])?是.+/u.test(s) ||
      sharedRestarts.has(i) ||
      Array.from(s.matchAll(/(\p{Script=Han}{2,10})\1/gu)).some(
        (m) =>
          !/[不没沒别別]|^(?:非常|谢谢|謝謝|真的|小心|加油|重要|注意|再见|再見|明白|特别|特別)$/u.test(
            m[1],
          ),
      )
    )
      hints.push(i)
  }
  return { hints, sharedRestarts }
}

// Keep an index for every UTF-16 position in one uninterrupted turn. Match
// whole timestamp boundaries only, never just the words "I meant".
export function inspectMandarin(tokens: readonly Token[], quoted: Uint8Array) {
  const { hints, sharedRestarts } = sharedLabels(tokens, quoted)
  const blockedLabels = new Uint8Array(tokens.length)
  for (const i of hints) blockedLabels[i] = 1
  const out: Repair[] = []
  if (!tokens.some((t) => /[错錯对對掐剪删刪要]/u.test(t.text)))
    return { review: out, hints, blockedLabels }
  let text = ''
  const owner: number[] = []
  const restarts = new Set<number>()
  function propose(a: number, b: number, c: number, reason: string, discard = false) {
    if (
      (a <= 0 && !(discard && owner[b] === owner[b - 1])) ||
      b >= text.length ||
      blocked.test(text.slice(Math.max(0, a - 10), a)) ||
      /(?:[他她你您][说說讲講]|不能把|不要把|[别別]把|例如|比如).{0,5}$/u.test(
        text.slice(Math.max(0, a - 10), a),
      )
    )
      return
    const start = owner[a],
      // A subtitle can give the final punctuation its own timestamp.
      end = discard ? Math.max(owner[b - 1], owner[b] - 1) : owner[b - 1],
      last = owner[c - 1]
    if (
      last === undefined ||
      tokens[last].end - tokens[start].start > 10 ||
      /^[吗嗎呢吧]/u.test(tokens[last + 1]?.text ?? '')
    )
      return
    if (owner[a - 1] === start || owner[b] === end) {
      if (owner[a - 1] === start) hints.push(start)
      if (owner[b] === end) hints.push(end)
      if (discard) sharedRestarts.add(owner[b])
      blockedLabels.fill(1, start, last + 1)
      return
    }
    if (discard) restarts.add(start)
    const takeStart = discard ? precedingTake(tokens, owner[0], start, end) : undefined
    out.push({
      start,
      end,
      reviewFirst: true,
      preserve: [owner[b], last],
      reason,
      ...(takeStart === undefined ? {} : { takeStart }),
    })
  }
  function flush() {
    if (!text) return
    for (const m of text.matchAll(command)) {
      const a = m.index!,
        b = a + m[0].length
      if (!/^[\p{L}\p{N}]/u.test(text.slice(b, b + 1)) || /^[不没沒别別]/u.test(text[b])) continue
      propose(
        a,
        b,
        b + 1,
        tr(
          '只标记重录指令，请试听并决定上一句是否保留。',
          'Only the restart instruction is marked. Review the preceding take separately.',
        ),
        true,
      )
    }
    for (const m of text.matchAll(correction)) {
      const a = m.index!,
        b = a + m[0].length
      const left = text.slice(Math.max(0, a - 24), a),
        right = text.slice(b, b + 24)
      if (/[。!?！？]/u.test(tokens[owner[a - 1]]?.text ?? '')) continue
      for (const pattern of [weekday, quantity]) {
        const old = Array.from(left.matchAll(pattern)).at(-1)
        const fresh = right.match(pattern)?.[0]
        if (!old || !fresh || !right.startsWith(fresh) || fresh === old[0]) continue
        const suffix = left.slice(old.index! + old[0].length)
        if (!/^\p{Script=Han}{0,6}$/u.test(suffix) || !right.slice(fresh.length).startsWith(suffix))
          continue
        const start = a - left.length + old.index!
        if (pattern === quantity) {
          const unit = (s: string) => s.replace(/^[零〇一二三四五六七八九十百千万萬亿億两兩\d]+/u, '')
          if (
            unit(old[0]) !== unit(fresh) ||
            !/(?:是|共|有|要|用|到|[为為]|共[计計])$/u.test(left.slice(0, old.index))
          )
            continue
        }
        if (/^[吗嗎呢吧]/u.test(right.slice(fresh.length + suffix.length))) continue
        propose(
          start,
          b,
          b + fresh.length + suffix.length,
          tr(
            '数字或日期有更正。请对照试听，确认保留更正后的内容。',
            'A number or date was corrected. Listen to both versions before keeping the correction.',
          ),
        )
      }
    }
    text = ''
    owner.length = 0
  }
  for (const [i, t] of tokens.entries()) {
    const prev = tokens[i - 1]
    if (!editable(t) || quoted[i] || /[“”「」?？]/u.test(t.text)) {
      flush()
      continue
    }
    if (turnBreak(prev, t)) flush()
    const content = t.text.replace(/[!！]+$/u, '')
    const mark = content.search(/[!！:：]/u)
    if (
      mark >= 0 &&
      !endsWithCommand.test(text.slice(-48) + content.slice(0, mark).replace(/[\s，,。．.…⋯、]/gu, ''))
    ) {
      flush()
      continue
    }
    if (/^[.．]$/u.test(t.text) && internalPoint(tokens, i, 0)) continue
    const s = content.replace(/[\s，,。．.…⋯、!！:：]/gu, '')
    if (!s && endsWithCommand.test(text.slice(-48))) continue
    if (!s || s.length > 160) {
      flush()
      continue
    }
    text += s
    for (let j = 0; j < s.length; j++) owner.push(i)
    if (content !== t.text && !endsWithCommand.test(text.slice(-48))) flush()
  }
  flush()
  let through = -1
  const review = out
    .sort((a, b) => a.start - b.start)
    .filter((r) => {
      if (r.start <= through) return false
      through = r.preserve[1]
      return true
    })
  // Don't let a model or filler pass remove the surviving take. Stop at
  // the next sentence or independent correction in the same editable turn.
  for (const [i, r] of review.entries()) {
    if (!restarts.has(r.start)) continue
    const limit = (review[i + 1]?.start ?? tokens.length) - 1
    r.preserve[1] = replacementEnd(tokens, quoted, r.preserve[0], limit)
  }
  let protectedThrough = -1
  for (const start of [...sharedRestarts].sort((a, b) => a - b)) {
    if (start <= protectedThrough) continue
    protectedThrough = replacementEnd(tokens, quoted, start, tokens.length - 1, true)
    blockedLabels.fill(1, start, protectedThrough + 1)
  }
  return { review, hints: [...new Set(hints)].sort((a, b) => a - b), blockedLabels }
}
