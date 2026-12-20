import type { Token } from './edl'
import type { Suggestion } from './ai'
import { tr } from './i18n'

type Repair = Suggestion & { preserve: [number, number] }
const command =
  /(?:算了|停一下|稍等)?(?:[刚剛][才刚剛])?[这這那]一?[段句](?:不要了?|[删刪剪掐]掉)(?:我|我[们們])?(?:[从從][头頭][来來说說录錄讲講]|重(?:新)?[来來录錄说說讲講])(?:一遍|一次)?/gu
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

// A shared timestamp is a request to refine the alignment, not a deletion.
export function alignmentHints(tokens: readonly Token[], quoted = new Uint8Array(tokens.length)) {
  return inspectMandarin(tokens, quoted).hints
}
function sharedLabels(tokens: readonly Token[], quoted: Uint8Array) {
  const hints: number[] = []
  for (const [i, t] of tokens.entries()) {
    if (quoted?.[i] || !editable(t) || !/\p{Script=Han}/u.test(t.text)) continue
    const s = t.text.replace(/[\s,，。．.…⋯、]/gu, '')
    if (/[“”「」！？?!]/u.test(s)) continue
    if (
      /(?:[说說][错錯]了|不[对對])(?:[应應][该該])?是.+/u.test(s) ||
      /(?:这|這|那)段(?:不要|剪掉|掐掉)(?:重[来來]|[从從][头頭][来來]).+/u.test(s) ||
      Array.from(s.matchAll(/(\p{Script=Han}{2,10})\1/gu)).some(
        (m) =>
          !/[不没沒别別]|^(?:非常|谢谢|謝謝|真的|小心|加油|重要|注意|再见|再見|明白|特别|特別)$/u.test(
            m[1],
          ),
      )
    )
      hints.push(i)
  }
  return hints
}

// Keep an index for every UTF-16 position in one uninterrupted turn. Match
// whole timestamp boundaries only, never just the words "I meant".
export function inspectMandarin(tokens: readonly Token[], quoted: Uint8Array) {
  const hints = sharedLabels(tokens, quoted)
  const blockedLabels = new Uint8Array(tokens.length)
  for (const i of hints) blockedLabels[i] = 1
  const out: Repair[] = []
  if (!tokens.some((t) => /[错錯对對掐剪删刪要]/u.test(t.text)))
    return { review: out, hints, blockedLabels }
  let text = ''
  const owner: number[] = []
  function propose(a: number, b: number, c: number, reason: string) {
    if (
      a <= 0 ||
      b >= text.length ||
      blocked.test(text.slice(Math.max(0, a - 10), a)) ||
      /(?:[他她你您][说說讲講]|不能把|不要把|[别別]把|例如|比如).{0,5}$/u.test(
        text.slice(Math.max(0, a - 10), a),
      )
    )
      return
    const start = owner[a],
      end = owner[b - 1],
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
      blockedLabels.fill(1, start, last + 1)
      return
    }
    out.push({ start, end, reviewFirst: true, preserve: [owner[b], last], reason })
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
    if (!editable(t) || quoted[i] || /[“”「」:：!?！？]/u.test(t.text)) {
      flush()
      continue
    }
    if (
      t.breakBefore ||
      (prev && (prev.speaker !== t.speaker || t.start < prev.end - 1e-7 || t.start - prev.end > 0.4 + 1e-7))
    )
      flush()
    const s = t.text.replace(/[\s，,。．.…⋯、]/gu, '')
    if (!s || s.length > 160) {
      flush()
      continue
    }
    text += s
    for (let j = 0; j < s.length; j++) owner.push(i)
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
  return { review, hints: [...new Set(hints)].sort((a, b) => a - b), blockedLabels }
}
