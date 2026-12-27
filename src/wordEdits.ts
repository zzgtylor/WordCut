import { tr } from './i18n'
import { buildPlan, edit, editedAt, initial, paragraphs, type Arrangement } from './edl'
import { needsGapReview } from './cutRanges'
import { reorderParagraphs, sequenceLength, validateArrangement } from './sequence'
import { applyTerms } from './terms'
import type { WordSheet, WordRow, SheetWord } from './wordFile'

type Range = { start: number; end: number }
export type WordPatch = Range & { insert: string }
export type ImportedRow = {
  id: number
  text: string
  original?: string
  changes?: WordPatch[]
  comments?: { offset: number; text: string }[]
  highlights?: Range[]
}
export type ImportedWord = { key: string; rows: ImportedRow[] }
export type WordChange = {
  id: number
  kind: 'cut' | 'correct' | 'move'
  position?: number
  before: string
  after: string
  index: number
  sourceIndex: number
}
export type WordReview = {
  next: Arrangement
  changed: boolean
  removed: number
  corrections: number
  moved: boolean
  changes: WordChange[]
  highlights: { first: number; last: number }[]
  comments: { at: number; text: string; index: number }[]
  clipError?: string
  total: number
}

export const mismatch = () =>
  new Error(
    tr(
      '这份文档和当前剪辑不匹配。请打开导出时的工程，或重新导出 Word 文稿。',
      'This document does not match this edit. Open the project you exported, or export a fresh Word copy.',
    ),
  )
export function ambiguous(id: number) {
  return new Error(
    tr(
      `第 ${id + 1} 段无法安全对齐。请保留编号，打开 Word 修订后按完整词句修改。原工程未变。`,
      `Paragraph ${id + 1} could not be matched safely. Keep its label, turn on Track Changes and edit whole words. Your project is unchanged.`,
    ),
  )
}
const compact = (s: string) => s.replace(/\s/gu, '')
const word = (row: WordRow, w: SheetWord) => row.text.slice(w.start, w.end)
const spoken = (s: string) => /[\p{L}\p{N}]/u.test(s)
const trailing = (s: string) => (spoken(s) && s.match(/[.,!?;:，。！？、；：…]+$/u)?.[0]) || ''

// Count possible token subsequences, capped at two. This refuses to guess
// which "yes" was cut when a word processor has already accepted revisions.
function plainDeletion(row: WordRow, text: string, marks: Map<number, string>) {
  const target = compact(text)
  if (!target) return row.words
  if (target.length >= compact(row.text).length) return
  if (row.words.length > 300 || target.length > 2048) throw ambiguous(row.id)
  const words = row.words.map((w) => compact(word(row, w)))
  const tails = words.map(trailing)
  const ways = Array.from({ length: words.length + 1 }, () => new Uint8Array(target.length + 1))
  ways[words.length][target.length] = 1
  for (let i = words.length - 1; i >= 0; i--) {
    for (let j = target.length; j >= 0; j--) {
      const keep = target.startsWith(words[i], j) ? ways[i + 1][j + words[i].length] : 0
      // "yes yes." → "yes." can mean deleting the first word or deleting
      // the second word without its period. Do not pick a take by spelling.
      const tail = tails[i]
      const punct = tail && target.startsWith(tail, j) ? ways[i + 1][j + tail.length] : 0
      ways[i][j] = Math.min(2, ways[i + 1][j] + keep + punct)
    }
  }
  if (!ways[0][0]) return
  if (ways[0][0] > 1) throw ambiguous(row.id)
  let pos = 0
  const removed = row.words.filter((w, i) => {
    if (ways[i + 1][pos]) return true
    const tail = tails[i]
    if (tail && target.startsWith(tail, pos) && ways[i + 1][pos + tail.length]) {
      marks.set(w.index, tail)
      pos += tail.length
      return true
    }
    pos += words[i].length
    return false
  })
  // A whole-word match can still be an edit inside the adjacent word.
  // Check each deletion separately, respecting spaces and kept punctuation.
  for (let i = 0; i < removed.length; i++) {
    const start = removed[i].start
    let end = removed[i].end - (marks.get(removed[i].index)?.length ?? 0)
    while (removed[i + 1]?.start === end) {
      i++
      end = removed[i].end - (marks.get(removed[i].index)?.length ?? 0)
    }
    if (canShift(row.text, start, end, -1) || canShift(row.text, start, end, 1)) throw ambiguous(row.id)
  }
  return removed
}

// In 谢谢 / 谢 it is possible to shift a cut by one character without
// changing the text. Moving only punctuation does not change spoken words.
function canShift(text: string, a: number, b: number, step: 1 | -1) {
  const next = (i: number) =>
    step === 1 ? text.codePointAt(i) : text.codePointAt(i - (/[\uDC00-\uDFFF]/.test(text[i - 1]) ? 2 : 1))
  while (true) {
    const code = next(a)
    if (code == null || code !== next(b)) return false
    const char = String.fromCodePoint(code)
    if (/\s/u.test(char)) return false
    if (spoken(char)) return true
    a += step * char.length
    b += step * char.length
  }
}

function plainReplacement(a: string, b: string): WordPatch {
  let start = 0
  while (start < a.length && a[start] === b[start]) start++
  let end = a.length,
    stop = b.length
  while (end > start && stop > start && a[end - 1] === b[stop - 1]) {
    end--
    stop--
  }
  return { start, end, insert: b.slice(start, stop) }
}

function changesFor(
  row: WordRow,
  after: ImportedRow,
  drop: Set<number>,
  correct: Map<number, string>,
  marks: Map<number, string>,
) {
  if (row.text === after.text) return
  const tracked = after.original === row.text && !!after.changes?.length
  if (!tracked) {
    const removed = plainDeletion(row, after.text, marks)
    if (removed) {
      for (const w of removed) drop.add(w.index)
      return
    }
  }
  const patches = tracked ? after.changes! : [plainReplacement(row.text, after.text)]
  let last = 0,
    rebuilt = ''
  const touched = new Map<SheetWord, WordPatch[]>()
  for (const p of patches) {
    const { start, end, insert } = p
    if (start < last || end < start || end > row.text.length) throw ambiguous(row.id)
    rebuilt += row.text.slice(last, start) + insert
    last = end
    const hits = row.words.filter((w) => w.end > start && w.start < end)
    if (!hits.length) {
      if (!insert.trim()) continue
      // A suffix or prefix can belong to one timed word. A new free-standing
      // phrase or an insertion between two contiguous words has no such clock.
      const owners = row.words.filter((w) => start >= w.start && end <= w.end)
      if (owners.length !== 1 || /\s/u.test(insert)) throw ambiguous(row.id)
      hits.push(owners[0])
    }
    const final = hits.at(-1)!
    const tail = trailing(word(row, final))
    if (
      !insert.trim() &&
      start <= hits[0].start &&
      (end >= final.end || (tail && end === final.end - tail.length))
    ) {
      if (end < final.end) marks.set(final.index, tail)
      for (const w of hits) drop.add(w.index)
      continue
    }
    if (hits.length > 1) {
      // Retain the original word clock for each replacement. Never merge
      // several media spans into one when their boundaries are uncertain.
      const first = hits[0],
        endWord = hits.at(-1)!
      const value =
        row.text.slice(first.start, Math.max(first.start, start)) +
        insert +
        row.text.slice(Math.min(end, endWord.end), endWord.end)
      const parts = hits.every((w) => /^\p{Script=Han}$/u.test(word(row, w)))
        ? Array.from(value.trim())
        : value.trim().split(/\s+/u)
      if (!insert.trim() || parts.length !== hits.length) throw ambiguous(row.id)
      hits.forEach((w, i) => {
        if (
          !parts[i] ||
          parts[i].length > 120 ||
          correct.has(w.index) ||
          (spoken(word(row, w)) && !spoken(parts[i]))
        )
          throw ambiguous(row.id)
        if (parts[i] !== word(row, w)) correct.set(w.index, parts[i])
      })
      continue
    }
    const w = hits[0]
    const list = touched.get(w) ?? []
    list.push(p)
    touched.set(w, list)
  }
  if (rebuilt + row.text.slice(last) !== after.text) throw ambiguous(row.id)
  for (const [w, parts] of touched) {
    let value = word(row, w)
    for (const p of parts.reverse()) {
      const a = Math.max(0, p.start - w.start)
      value = value.slice(0, a) + p.insert + value.slice(p.end - w.start)
    }
    value = value.trim()
    const previous = word(row, w)
    if (
      !value ||
      value.length > 120 ||
      /[\r\n]/u.test(value) ||
      drop.has(w.index) ||
      correct.has(w.index) ||
      (spoken(previous) && !spoken(value)) ||
      (!/\s/u.test(previous.trim()) && /\s/u.test(value))
    )
      throw ambiguous(row.id)
    if (value !== word(row, w)) correct.set(w.index, value)
  }
}

export function prepareWord(
  doc: Arrangement,
  sheet: WordSheet,
  input: ImportedWord,
  durations: number[],
): WordReview {
  if (input.key !== sheet.key) throw mismatch()
  const existing = new Map(sheet.rows.map((r) => [r.id, r]))
  const received = new Map(input.rows.map((row) => [row.id, row]))
  if (received.size !== input.rows.length || input.rows.some((r) => !existing.has(r.id))) throw mismatch()
  const drop = new Set<number>(),
    correct = new Map<number, string>()
  const marks = new Map<number, string>()
  const bases = new Map<number, string>()
  const rows = paragraphs(doc.tokens)
  let visible = 0
  for (const row of sheet.rows) {
    visible += row.words.length
    const after = received.get(row.id)
    if (after) changesFor(row, after, drop, correct, marks)
    else for (const w of row.words) drop.add(w.index)
    // A period left after deleting a word belongs to the preceding retained
    // word in this row. Keep its actual document offset for annotations.
    let prior: SheetWord | undefined
    for (const w of row.words) {
      if (!drop.has(w.index)) prior = w
      const mark = marks.get(w.index)
      if (!mark) continue
      if (!prior) throw ambiguous(row.id)
      const base = correct.get(prior.index) ?? word(row, prior)
      if (!bases.has(prior.index)) bases.set(prior.index, base)
      correct.set(prior.index, base + mark)
    }
  }
  if (drop.size >= visible)
    throw new Error(tr('请至少保留一个带时间的词。', 'Keep at least one timed word.'))
  const removed = drop.size
  for (const index of drop) {
    const t = doc.tokens[index]
    if (t.protected || t.deleted || t.mediaOnly || correct.has(index))
      throw new Error(tr('无法剪掉锁定内容或重叠发言。', 'Locked or overlapping speech cannot be cut.'))
  }
  // A pause is only part of a deletion when surrounded by cuts. Long,
  // uncertain, trimmed or audible gaps still require a separate listening pass.
  for (let i = 1; i < doc.tokens.length - 1; i++) {
    const t = doc.tokens[i]
    if (
      t.kind === 'pause' &&
      !t.protected &&
      !t.deleted &&
      !t.mediaOnly &&
      !t.trim &&
      t.keep === undefined &&
      !needsGapReview(t) &&
      drop.has(i - 1) &&
      drop.has(i + 1)
    )
      drop.add(i)
  }
  let cursor = 0
  const order = rows.map((_, i) => (received.has(i) ? input.rows[cursor++].id : i))
  const moved = order.some((id, i) => id !== i)
  if (
    moved &&
    rows.some((r, i) => !existing.has(i) && doc.tokens.slice(r.first, r.last + 1).some((t) => !t.deleted))
  )
    throw mismatch()
  const visiblePosition = new Map(
    input.rows.filter((r) => r.text.trim()).map((row, index) => [row.id, index]),
  )
  const destination = new Map<number, number>()
  const indices: number[] = []
  let start = 0
  for (const [position, id] of order.entries()) {
    destination.set(id, position)
    const row = rows[id]
    for (let i = row.first; i <= row.last; i++) indices[i] = start++
  }
  const cuts = drop.size
    ? edit(initial(doc.tokens), { type: 'toggle', indices: [...drop] }).tokens
    : doc.tokens
  const arranged = reorderParagraphs({ ...doc, tokens: cuts }, order)
  const fixes = Array.from(correct, ([sourceIndex, to]) => ({
    first: indices[sourceIndex],
    last: indices[sourceIndex],
    from: doc.tokens[sourceIndex].text,
    to,
    count: 1,
  })).sort((a, b) => a.first - b.first)
  const next = fixes.length ? { ...arranged, tokens: applyTerms(arranged.tokens, fixes) } : arranged
  validateArrangement(next, durations)
  const plan = buildPlan(next.tokens, sequenceLength(next.sequence))
  const changes: WordChange[] = [],
    highlights: WordReview['highlights'] = [],
    comments: WordReview['comments'] = []
  for (const row of sheet.rows) {
    const id = row.id
    const after = received.get(id)
    const sourceIndex = row.words[0].index
    if (id !== destination.get(id) && after?.text.trim())
      changes.push({
        id,
        kind: 'move',
        position: visiblePosition.get(id),
        before: row.text,
        after: after.text,
        index: indices[sourceIndex],
        sourceIndex,
      })
    // One listening point per continuous cut. A retained gap separates
    // two joins even if the words on either side disappear in one revision.
    for (let i = 0; i < row.words.length; i++) {
      const cut = row.words[i]
      if (!drop.has(cut.index)) continue
      let through = cut.index
      while (through < rows[id].last && drop.has(through + 1)) through++
      while (i + 1 < row.words.length && row.words[i + 1].index <= through) i++
      changes.push({
        id,
        kind: 'cut',
        before: row.text.slice(cut.start, row.words[i].end),
        after: after?.text.trim() ?? '',
        index: indices[cut.index],
        sourceIndex: cut.index,
      })
    }
    if (!after) continue
    let offset = 0
    const spans: { start: number; end: number; index: number }[] = []
    function consume(text: string) {
      const pos = after!.text.indexOf(text, offset)
      if (pos < 0 || after!.text.slice(offset, pos).trim()) throw ambiguous(row.id)
      offset = pos + text.length
      return pos
    }
    for (const w of row.words) {
      if (drop.has(w.index)) {
        const mark = marks.get(w.index)
        if (mark) {
          consume(mark)
          spans.at(-1)!.end = offset
        }
        continue
      }
      const index = indices[w.index]
      const text = correct.get(w.index) ?? word(row, w)
      if (correct.has(w.index))
        changes.push({
          id,
          kind: 'correct',
          before: word(row, w),
          after: text,
          index,
          sourceIndex: w.index,
        })
      const pos = consume(bases.get(w.index) ?? text)
      spans.push({ start: pos, end: offset, index })
    }
    if (after.text.slice(offset).trim()) throw ambiguous(row.id)
    for (const mark of after.highlights ?? []) {
      const marked = spans.filter((w) => w.end > mark.start && w.start < mark.end)
      if (marked.length) highlights.push({ first: marked[0].index, last: marked.at(-1)!.index })
    }
    for (const note of after.comments ?? []) {
      const at = spans.find((w) => w.end > note.offset) ?? spans.at(-1)
      const index = at?.index ?? indices[sourceIndex]
      comments.push({ index, at: editedAt(plan, next.tokens[index].start), text: note.text })
    }
  }
  highlights.sort((a, b) => a.first - b.first)
  const merged: WordReview['highlights'] = []
  for (const h of highlights) {
    const previous = merged.at(-1)
    if (previous && h.first <= previous.last + 1) previous.last = Math.max(previous.last, h.last)
    else merged.push(h)
  }
  const blocked = merged.some((h) =>
    next.tokens.slice(h.first, h.last + 1).some((t) => t.protected || t.mediaOnly || needsGapReview(t)),
  )
  comments.sort((a, b) => a.at - b.at)
  return {
    next,
    removed,
    corrections: correct.size,
    moved,
    changed: !!(moved || removed || correct.size),
    changes,
    highlights: blocked ? [] : merged,
    clipError: blocked
      ? tr(
          '标黄范围包含锁定语音或需要试听的空白。请调整标黄范围后再导出摘录。',
          'The highlight crosses locked speech or a gap that needs listening. Adjust the highlight before exporting clips.',
        )
      : undefined,
    comments,
    total: plan.total,
  }
}
