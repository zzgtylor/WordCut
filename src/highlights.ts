import {
  buildPlan,
  editedAt,
  needsSpace,
  needsGapReview,
  type Token,
  type Arrangement,
  type Plan,
} from './edl'
import { tr } from './i18n'
import { join, sequenceLength, splitPlan } from './sequence'
import { previewPlan } from './repair'

type Bounds = { first: number; last: number }
type Unit = Bounds & { start: number; end: number; text: string; section: number }
export type Highlight = Omit<Unit, 'section'> & { reason: string }
const terminal = /[。！？.!?…]["'”’）)]?$/u
const barrier = (t: Token) => t.mediaOnly || t.protected || needsGapReview(t)

function sentences(tokens: Token[], plan: Plan, seconds: number) {
  const rows: Unit[] = []
  let section = 0
  for (let i = 0; i < tokens.length; i++) {
    const word = tokens[i]
    if (word.breakBefore) section++
    if (barrier(word)) {
      section++
      continue
    }
    if (word.deleted || word.kind !== 'word') continue
    const start = editedAt(plan, word.start),
      end = editedAt(plan, word.end)
    if (end <= start) continue
    const row = rows.at(-1)
    if (row && start - row.end > 2.5) section++
    if (
      !row ||
      row.section !== section ||
      start - row.end > 0.6 ||
      tokens[row.first].speaker !== word.speaker ||
      terminal.test(row.text) ||
      row.text.length + word.text.length > 300 ||
      end - row.start > Math.min(9, seconds * 0.65)
    ) {
      rows.push({ section, first: i, last: i, start, end, text: word.text })
    } else {
      row.last = i
      row.end = end
      row.text += (needsSpace(row.text, word.text, word.spaceBefore) ? ' ' : '') + word.text
    }
  }
  return rows
}

const common = new Set(
  'of an on in to for the we you our are and is at but or as that it my us me be this these those thats like there they your from have was can with'.split(
    ' ',
  ),
)
function features(text: string) {
  const words = new Set<string>()
  for (const match of text
    .toLowerCase()
    .match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{L}\p{N}]+/gu) ?? []) {
    if (words.size >= 48) break
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(match)) {
      for (let j = 1; j < match.length && words.size < 48; j++) words.add(match.slice(j - 1, j + 1))
    } else if (match.length > 1 && !common.has(match)) words.add(match)
  }
  return words
}
// Sparse weighted TextRank over sentences. Stop indexing very common
// terms so a multi-hour show doesn't need a quadratic similarity matrix.
export function textRank(text: string[]) {
  const keys = text.map(features),
    index = new Map<string, number[]>()
  keys.forEach((list, i) =>
    list.forEach((key) => {
      let ids = index.get(key)
      if (!ids) {
        ids = []
        index.set(key, ids)
      }
      if (ids.length <= 24) ids.push(i)
    }),
  )
  const links = keys.map(() => new Map<number, number>())
  for (const ids of index.values()) {
    if (ids.length > 24 || ids.length < 2) continue
    const idf = Math.log(1 + text.length / ids.length)
    for (const i of ids)
      for (const j of ids)
        if (i !== j) links[i].set(j, (links[i].get(j) ?? 0) + idf / Math.sqrt(keys[i].size * keys[j].size))
  }
  const weights = links.map((list) => [...list.values()].reduce((acc, w) => acc + w, 0))
  let scores = text.map(() => 1)
  for (let n = 0; n < 14; n++) {
    let dangling = 0
    weights.forEach((total, i) => {
      if (!total) dangling += scores[i]
    })
    const next = text.map(() => 0.15 + (0.85 * dangling) / text.length)
    links.forEach((list, i) =>
      list.forEach((w, j) => {
        next[j] += (0.85 * scores[i] * w) / weights[i]
      }),
    )
    scores = next
  }
  return scores
}

const restart =
  /(?:我|咱们|我们)?(?:重说一遍|重新录一次|这段剪掉|再录一遍)|\b(?:let me start over|cut that out|can we do another take|let me rephrase that)\b/iu
function cue(text: string) {
  if (/[？?]/u.test(text)) return { bonus: 0.55, reason: tr('包含明确的问题', 'Includes a clear question') }
  if (/\d|百分之|翻倍/u.test(text))
    return { bonus: 0.64, reason: tr('包含具体数字或结果', 'Includes a concrete number or result') }
  if (
    /原因|关键|发现|其实|结果|但是|秘诀|\b(why|because|instead|problem|secret|result|lesson|trick|learned)\b/iu.test(
      text,
    )
  )
    return { bonus: 0.45, reason: tr('有解释、发现或转折', 'Offers an explanation or a turning point') }
  return { bonus: 0, reason: '' }
}
export function recommend(tokens: Token[], plan: Plan, seconds = 30): Highlight[] {
  if (!plan.total || !Number.isFinite(seconds) || seconds <= 0) return []
  const target = Math.min(seconds, Math.max(4, plan.total * 0.6))
  const rows = sentences(tokens, plan, target)
  const ranks = textRank(rows.map((x) => x.text)),
    cues = rows.map((x) => cue(x.text))
  const scored: { item: Highlight; score: number }[] = []
  for (let i = 0; i < rows.length; i++) {
    const { first, start, section } = rows[i]
    let sum = 0,
      best = -Infinity,
      text = '',
      top = 0,
      why = ''
    let item: Highlight | undefined
    for (let j = i; j < rows.length && j < i + 64; j++) {
      const row = rows[j]
      const duration = row.end - start
      if (
        row.section !== section ||
        restart.test(row.text) ||
        (j > i && duration > target * 1.25) ||
        text.length + row.text.length + 1 > 1800
      )
        break
      text += (needsSpace(text, row.text, tokens[row.first].spaceBefore) ? ' ' : '') + row.text
      const n = j - i + 1
      sum += Math.min(2.5, ranks[j]) + cues[j].bonus
      if (cues[j].bonus > top) {
        why = cues[j].reason
        top = cues[j].bonus
      }
      const complete = terminal.test(row.text)
      const score =
        sum / n +
        1.6 * Math.min(duration / target, target / duration) +
        0.23 * Number(complete) +
        Math.min(0.35, text.length / 220) +
        0.25 * Number(/[?？]/u.test(rows[i].text) && n > 1) -
        0.55 * Number(/[?？]["”’']?$/u.test(row.text))
      if (score > best) {
        best = score
        item = {
          first,
          last: row.last,
          start,
          end: row.end,
          text,
          reason:
            why ||
            (complete
              ? Math.abs(duration - seconds) <= seconds * 0.2
                ? tr('语句完整，接近目标时长', 'Complete thought near the requested length')
                : tr('保留完整语句', 'Includes a complete thought')
              : tr('主题相关的连续文稿', 'Continuous passage on the topic')),
        }
      }
    }
    if (item && /[\p{L}\p{N}]/u.test(item.text)) scored.push({ item, score: best })
  }
  const picks: Highlight[] = []
  // Prefer full excerpts over unrelated leftovers. On a short recording
  // or between protected gaps, keep shorter suggestions available.
  const sized = scored.filter(
    ({ item }) => item.end - item.start >= seconds * 0.5 && item.end - item.start <= seconds * 1.25,
  )
  const candidates = sized.length ? sized : scored
  for (const { item } of candidates.sort((a, b) => b.score - a.score || a.item.first - b.item.first)) {
    if (picks.some((row) => row.first <= item.last && item.first <= row.last)) continue
    picks.push(item)
    if (picks.length === 8) break
  }
  return picks
}

// Flatten *only* the selected intervals of the current edit. This prevents a
// deleted word, a handle or a shortened pause from returning in a new clip.
export function extractHighlights(doc: Arrangement, selected: Bounds[]): Arrangement {
  const bad = () =>
    new Error(tr('请选择互不重叠、已转写的片段。', 'Choose nonoverlapping, transcribed passages.'))
  if (!selected.length) throw bad()
  const plan = buildPlan(doc.tokens, sequenceLength(doc.sequence))
  let previous = -1
  const parts = [...selected]
    .sort((a, b) => a.first - b.first)
    .map(({ first, last }) => {
      if (!doc.tokens[first] || !doc.tokens[last] || first > last || first <= previous) throw bad()
      previous = last
      const slice = doc.tokens.slice(first, last + 1)
      const a = slice[0],
        b = slice.at(-1)!
      if (slice.some(barrier) || a.deleted || b.deleted || a.kind !== 'word' || b.kind !== 'word')
        throw bad()
      const from = editedAt(plan, a.start),
        to = editedAt(plan, b.end)
      const view = previewPlan(plan, from, to)
      const sequence = splitPlan(doc.sequence, view).map(({ asset, start, end }) => ({ asset, start, end }))
      const tokens: Token[] = []
      for (const t of slice) {
        if (t.deleted) continue
        const start = Math.max(0, editedAt(plan, t.start) - from),
          end = Math.min(view.total, editedAt(plan, t.end) - from)
        if (end - start <= 1e-7) continue
        const { keep, keepSide, trim, leadIn, ...rest } = t
        tokens.push({ ...rest, start, end })
      }
      if (!tokens.length || !sequence.length) throw bad()
      return { tokens, sequence }
    })
  return join(parts)
}
