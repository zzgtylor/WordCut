import { needsSpace, type Token } from './edl'
import { continuesOriginal, relinkOriginals } from './originals'
import { tr } from './i18n'
const key = 'wordcut:glossary:1'
export type Term = { from: string; to: string }
export type Correction = { first: number; last: number; from: string; to: string; count: number }

export function parseTerms(input: string): Term[] {
  const rules: Term[] = []
  const prior = new Map<string, string>()
  for (const [i, line] of input.split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    const pair = line.split(/=>|→|\t/).map((s) => s.trim())
    const [from, to] = pair
    if (pair.length !== 2 || !from || !to || from.length > 120 || to.length > 120 || /[\r\n]/.test(line))
      throw new Error(
        tr(
          '第 ' + (i + 1) + ' 行请填写「原词 => 新词」，每项最多 120 个字符。',
          'Line ' + (i + 1) + ' must contain old => new, up to 120 characters per term.',
        ),
      )
    const lower = from.toLowerCase()
    if (prior.has(lower) && prior.get(lower) !== to)
      throw new Error(
        tr(
          '同一原词有两种替换结果，请检查第 ' + (i + 1) + ' 行。',
          'Conflicting replacements on line ' + (i + 1) + '.',
        ),
      )
    if (!prior.has(lower)) rules.push({ from, to })
    prior.set(lower, to)
  }
  return rules.filter((r) => r.from !== r.to)
}
export function saveTerms(input: string, storage?: Pick<Storage, 'setItem' | 'removeItem'>) {
  parseTerms(input)
  try {
    const db = storage ?? localStorage
    if (input.trim()) db.setItem(key, input)
    else db.removeItem(key)
  } catch {
    throw new Error(
      tr(
        '浏览器无法保存词库，仍可应用到当前工程。',
        'Cannot save locally. You can still apply corrections to this project.',
      ),
    )
  }
}
export function loadTerms(storage?: Pick<Storage, 'getItem'>) {
  try {
    return (storage ?? localStorage).getItem(key) ?? ''
  } catch {
    return ''
  }
}

type Trie = { children: Map<string, Trie>; to?: string }
const node = (): Trie => ({ children: new Map() })
const latin = (s: string | undefined) => !!s && /[\p{Script=Latin}\p{M}\p{N}_]/u.test(s)
function correctable(t: Token, previous?: Token) {
  if (t.kind !== 'word' || t.deleted || t.protected || t.mediaOnly) return false
  return (
    !previous ||
    (t.speaker === previous.speaker &&
      !t.breakBefore &&
      !t.chapter &&
      !t.leadIn &&
      !t.reviewBefore &&
      !previous.reviewAfter)
  )
}
export function textOf(tokens: Token[], a: number, b: number, raw = false) {
  let text = ''
  for (let i = a; i <= b; i++) {
    const w = tokens[i]
    if (raw && i > a && continuesOriginal(tokens, i)) continue
    const part = raw ? (w.originalText ?? w.text) : w.text
    text += (needsSpace(text, part, w.spaceBefore) ? ' ' : '') + part
  }
  return text
}

// Literal, longest match. Group replacements only when they share an input
// timestamp, e.g. two misheard names in a single VTT cue. No cascaded edits.
export function suggestTerms(tokens: Token[], terms: Term[]): Correction[] {
  if (!terms.length) return []
  const root = node()
  for (const term of terms) {
    let branch = root
    for (let n = 0; n < term.from.length; n++) {
      const ch = term.from[n].toLowerCase()
      if (!branch.children.has(ch)) branch.children.set(ch, node())
      branch = branch.children.get(ch)!
    }
    branch.to = term.to
  }
  const changes: Correction[] = []
  for (let i = 0; i < tokens.length;) {
    if (!correctable(tokens[i])) {
      i++
      continue
    }
    const base = i,
      offsets: number[] = [],
      ends: number[] = []
    let text = ''
    do {
      const part = tokens[i].text
      if (needsSpace(text, part, tokens[i].spaceBefore)) text += ' '
      offsets.push(text.length)
      text += part
      ends.push(text.length)
      i++
    } while (i < tokens.length && correctable(tokens[i], tokens[i - 1]))
    let cursor = 0,
      begin = -1,
      finish = -1,
      last = 0,
      output = '',
      count = 0
    function flush() {
      if (begin < 0) return
      const from = text.slice(offsets[begin], ends[finish])
      const to = output + text.slice(last, ends[finish])
      if (to !== from) changes.push({ first: base + begin, last: base + finish, from, to, count })
    }
    for (let a = 0; a < text.length;) {
      if (latin(text[a - 1]) && latin(text[a])) {
        a++
        continue
      }
      let branch: Trie | undefined = root,
        b = a,
        found = ''
      for (let n = a; n < text.length; n++) {
        branch = branch.children.get(text[n].toLowerCase())
        if (!branch) break
        if (branch.to && !(latin(text[n]) && latin(text[n + 1]))) {
          b = n + 1
          found = branch.to
        }
      }
      if (!found) {
        a++
        continue
      }
      if (text.slice(a, b) !== found) {
        while (ends[cursor] <= a) cursor++
        if (cursor > finish) {
          flush()
          begin = cursor
          last = offsets[cursor]
          output = ''
          count = 0
        }
        while (ends[cursor] < b) cursor++
        finish = cursor
        output += text.slice(last, a) + found
        last = b
        count++
      }
      a = b
    }
    flush()
  }
  return changes
}

export function applyTerms(tokens: Token[], changes: Correction[]): Token[] {
  const result: Token[] = []
  let cursor = 0
  for (const { first, last, from, to } of changes) {
    if (
      !Number.isInteger(first) ||
      !Number.isInteger(last) ||
      first < cursor ||
      first > last ||
      last >= tokens.length ||
      !to.trim() ||
      /[\r\n]/.test(to) ||
      !tokens.slice(first, last + 1).every((t, i, range) => correctable(t, range[i - 1])) ||
      textOf(tokens, first, last) !== from
    )
      throw new Error(
        tr('文稿已变化，请重新预览。', 'The transcript changed. Review these corrections again.'),
      )
    while (cursor < first) result.push(tokens[cursor++])
    const originalText = textOf(tokens, first, last, true)
    const t = { ...tokens[first], end: tokens[last].end, text: to, originalText } as Token
    if (tokens[last].reviewAfter) t.reviewAfter = true
    if (first !== last) delete t.originalPart
    if (originalText === to && t.originalPart === undefined) delete t.originalText
    result.push(t)
    cursor = last + 1
  }
  const updated = result.concat(tokens.slice(cursor))
  relinkOriginals(
    tokens,
    updated,
    changes.filter((c) => c.first !== c.last).map(({ first, last }) => ({ first, last, count: 1 })),
  )
  return updated
}
