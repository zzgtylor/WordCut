import { selectedFiller } from './rough'
import { tr } from './i18n'
import { buildPlan, edit, editedAt, initial, paragraphs, type Arrangement, type Token } from './edl'
import { needsGapReview } from './cutRanges'
import { reorderParagraphs, sequenceLength, validateArrangement } from './sequence'
import { applyTerms, textOf, type Correction } from './terms'
import { selectionIssue, wordUnits } from './textTiming'
import type { WordSheet, WordRow, SheetWord } from './wordFile'

type Range = { start: number; end: number }
export type WordStep = { kind: 'del' | 'ins'; id: string; start: number; end: number; text: string }
export type WordPatch = Range & { insert: string; steps?: WordStep[] }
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
  sharedTiming?: boolean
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
  /** Indices in `next.tokens` that were newly deleted by this Word import. */
  dropped?: number[]
  /** Merged token indices in `next.tokens` whose original span carried a pause guard. */
  mergedGuards?: number[]
}
export type RetainedReviewGap = {
  index: number
  start: number
  end: number
  duration: number
}

export function retainedReviewGaps(
  tokens: readonly Token[],
  dropped?: readonly number[],
): RetainedReviewGap[] {
  if (!dropped?.length) return []
  const fresh = new Set(dropped)
  const gaps: RetainedReviewGap[] = []
  for (let i = 1; i < tokens.length - 1; i++) {
    const t = tokens[i]
    if (
      !t.deleted &&
      !t.protected &&
      needsGapReview(t) &&
      fresh.has(i - 1) &&
      fresh.has(i + 1) &&
      tokens[i - 1].deleted &&
      tokens[i + 1].deleted
    )
      gaps.push({ index: i, start: t.start, end: t.end, duration: t.end - t.start })
  }
  return gaps
}
type MergedCorrection = {
  first: number
  last: number
  firstWord: SheetWord
  lastWord: SheetWord
  to: string
}

export const mismatch = () =>
  new Error(
    tr(
      '这份文档和当前剪辑不匹配。请打开导出时的工程，或重新导出 Word 文稿。',
      'This document does not match this edit. Open the project you exported, or export a fresh Word copy.',
    ),
  )
const excerpt = (s: string) => {
  const clean = s.trim().replace(/\s+/gu, ' ')
  return clean.length > 24 ? clean.slice(0, 24) + '…' : clean
}
export function ambiguous(id: number, zhDetail?: string, enDetail?: string) {
  return new Error(
    tr(
      `第 ${id + 1} 段无法安全对齐${zhDetail ? '：' + zhDetail + '。' : '。'}请保留编号，打开 Word 修订后按完整词句修改。原工程未变。`,
      `Paragraph ${id + 1} could not be matched safely${enDetail ? ': ' + enDetail + '.' : '.'} Keep its label, turn on Track Changes and edit whole words. Your project is unchanged.`,
    ),
  )
}
const compact = (s: string) => s.replace(/\s/gu, '')
const word = (row: WordRow, w: SheetWord) => row.text.slice(w.start, w.end)
const spoken = (s: string) => /[\p{L}\p{N}]/u.test(s)
const trailing = (s: string) => (spoken(s) && s.match(/[.,!?;:，。！？、；：…]+$/u)?.[0]) || ''
const hesitationFillers = new Set([
  '嗯',
  '呃',
  '额',
  '啊',
  '呐',
  '唔',
  '噢',
  '哦',
  '唉',
  '哎',
  'um',
  'uh',
  'erm',
  'uhh',
  'umm',
])
function isStandaloneHesitation(t: Token) {
  if (t.kind !== 'word' || t.protected || t.mediaOnly || t.deleted) return false
  const bare = t.text
    .trim()
    .toLowerCase()
    .replace(/^[,，、…⋯\s]+|[,，、…⋯.。!！\s]+$/gu, '')
  return !!trailing(t.text) && hesitationFillers.has(bare) && !/[?？“”"‘’'「」『』]/u.test(t.text)
}

// A tracked range can leave part of the first or last timed word intact.
// Both XML orders must align the complete resulting words, including punctuation.
function replacementText(row: WordRow, hits: SheetWord[], patch: WordPatch) {
  const first = hits[0].start
  const last = hits.at(-1)!.end
  return (
    row.text.slice(first, Math.max(first, patch.start)) +
    patch.insert +
    row.text.slice(Math.min(last, patch.end), last)
  ).trim()
}

function alignReplacementParts(row: WordRow, hits: SheetWord[], value: string): string[] | undefined {
  const hasSpaces = hits.some((w, k) => k > 0 && w.start > hits[k - 1].end) || /\s/u.test(value)
  if (hasSpaces) {
    const split = value.split(/\s+/u)
    return split.length === hits.length ? split : undefined
  }
  const unitCounts = hits.map((w) => wordUnits(word(row, w)).length)
  const totalUnits = unitCounts.reduce((sum, n) => sum + n, 0)
  const nextUnits = wordUnits(value)
  if (unitCounts.every((n) => n > 0) && nextUnits.length === totalUnits) {
    let cursor = 0
    const candidate = unitCounts.map((n) => nextUnits.slice(cursor, (cursor += n)).join(''))
    const droppedClause = hits.some(
      (w, k) => k < hits.length - 1 && trailing(word(row, w)) && !trailing(candidate[k]),
    )
    if (!droppedClause) return candidate
  }
  return undefined
}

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
  if (ways[0][0] > 1) {
    const seen = new Set<string>()
    const dup = words.find((w) => {
      const bare = w.replace(/[.,!?;:，。！？、；：…]+$/u, '')
      if (!bare || !seen.has(bare)) {
        if (bare) seen.add(bare)
        return false
      }
      return true
    })
    const hint = excerpt(dup ?? row.text)
    throw ambiguous(
      row.id,
      `存在重复字词「${hint}」，无法确认要剪哪一处`,
      `repeated words (“${hint}”) make it unclear which take to cut`,
    )
  }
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
    if (canShift(row.text, start, end, -1) || canShift(row.text, start, end, 1)) {
      const hint = excerpt(row.text.slice(start, end))
      throw ambiguous(
        row.id,
        `紧邻重复字「${hint}」边界不唯一，无法区分删词与改字`,
        `adjacent repeated text (“${hint}”) could be either a cut or a spelling edit`,
      )
    }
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

function assertEditable(tokens: readonly Token[], indices: readonly number[], rowId: number, label: string) {
  if (indices.some((i) => tokens[i].protected || tokens[i].mediaOnly || tokens[i].deleted))
    throw new Error(
      tr(
        `第 ${rowId + 1} 段包含锁定内容或重叠发言，无法修改「${excerpt(label)}」。`,
        `Paragraph ${rowId + 1} includes locked or overlapping speech in “${excerpt(label)}” and cannot be modified.`,
      ),
    )
}

function changesFor(
  doc: Arrangement,
  row: WordRow,
  after: ImportedRow,
  drop: Set<number>,
  correct: Map<number, string>,
  merges: Map<number, MergedCorrection>,
  absorbed: Map<number, number>,
  partialCuts: Set<number>,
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
  function disappearedFiller(w: SheetWord, replacement: string) {
    const token = doc.tokens[w.index]
    const bare = token.text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()
    const previous = row.words.find((item) => item.end === w.start)
    if (
      previous &&
      /\p{Script=Han}$/u.test(word(row, previous)) &&
      /^\p{Script=Han}$/u.test(bare) &&
      (bare !== '嗯' || !!trailing(replacement))
    )
      return false
    return (
      isStandaloneHesitation(token) &&
      !replacement.toLowerCase().includes(bare) &&
      selectedFiller(doc.tokens, w.index, hesitationFillers)
    )
  }
  // Word may place the insertion between two deletions of a single
  // compound. Use the same one-to-one alignment as D/D/I when every
  // original clock has a replacement. Only consider a filler cut if this fails.
  const patches: WordPatch[] = []
  for (const patch of tracked ? after.changes! : [plainReplacement(row.text, after.text)]) {
    const previous = patches.at(-1)
    if (previous?.end === patch.start && spoken(previous.insert) && !patch.insert && patch.end > patch.start) {
      const hits = row.words.filter((w) => w.end > previous.start && w.start < patch.end)
      const steps =
        previous.steps || patch.steps
          ? [...(previous.steps ?? []), ...(patch.steps ?? [])]
          : undefined
      const combined: WordPatch = {
        start: previous.start,
        end: patch.end,
        insert: previous.insert,
        ...(steps ? { steps } : {}),
      }
      if (hits.length > 1 && hits.some((w) => w.start >= patch.start) && hits[0].start < patch.start) {
        const value = replacementText(row, hits, combined)
        if (alignReplacementParts(row, hits, value)) {
          patches[patches.length - 1] = combined
          continue
        }
        // A partial edit does not establish that the adjacent sound was
        // independently deleted. Leave full-word filler edits to the checks below.
        if (previous.start > hits[0].start) throw ambiguous(row.id)
      }
    }
    patches.push(patch)
  }
  let last = 0,
    rebuilt = ''
  const touched = new Map<SheetWord, WordPatch[]>()
  for (const [index, p] of patches.entries()) {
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
      if (owners.length !== 1 || /\s/u.test(insert))
        throw ambiguous(
          row.id,
          `新增词句「${excerpt(insert)}」没有对应的原声时间`,
          `new text “${excerpt(insert)}” has no recorded audio timing`,
        )
      hits.push(owners[0])
    }
    const final = hits.at(-1)!
    const tail = trailing(word(row, final))
    if (
      !insert.trim() &&
      start <= hits[0].start &&
      (end >= final.end || (tail && end === final.end - tail.length))
    ) {
      // Word can emit D/I/D for a single name correction. A revision ID
      // identifies markup, not an independent instruction to cut sound.
      const previous = patches[index - 1]
      const next = patches[index + 1]
      const adjacent = [
        previous?.end === start ? previous.insert : '',
        next?.start === end ? next.insert : '',
      ].join('')
      if (tracked && spoken(adjacent) && !hits.every((w) => disappearedFiller(w, adjacent)))
        throw ambiguous(row.id)
      if (end < final.end) marks.set(final.index, tail)
      for (const w of hits) drop.add(w.index)
      continue
    }
    if (hits.length > 1) {
      const first = hits[0],
        endWord = hits.at(-1)!
      const spanText = row.text.slice(first.start, endWord.end)
      const value = replacementText(row, hits, p)
      if (!insert.trim() || !value || /[\r\n]/u.test(value))
        throw ambiguous(
          row.id,
          `「${excerpt(spanText)}」包含不完整的跨词删除，无法确认剪切边界`,
          `“${excerpt(spanText)}” partially deletes across multiple timed words`,
        )
      const delSteps = (p.steps ?? []).filter((s) => s.kind === 'del' && s.end > s.start)
      const parts = alignReplacementParts(row, hits, value)
      if (parts) {
        assertEditable(
          doc.tokens,
          hits.map((w) => w.index),
          row.id,
          spanText,
        )
        if (endWord.index - first.index !== hits.length - 1 && delSteps.length > 1)
          throw ambiguous(
            row.id,
            `「${excerpt(spanText)}」跨越了停顿并包含多步删改，请将删词和改字分开修改`,
            `“${excerpt(spanText)}” crosses a pause with separate revision steps; delete and replace separately`,
          )
        hits.forEach((w, i) => {
          if (
            !parts[i] ||
            parts[i].length > 120 ||
            drop.has(w.index) ||
            correct.has(w.index) ||
            merges.has(w.index) ||
            absorbed.has(w.index) ||
            (spoken(word(row, w)) && !spoken(parts[i]))
          )
            throw ambiguous(row.id)
          if (parts[i] !== word(row, w)) correct.set(w.index, parts[i])
        })
        continue
      }
      if (tracked && delSteps.length > 1) {
        if (start > first.start) throw ambiguous(row.id)
        const boundaries = new Set<number>()
        for (let s = 0; s < delSteps.length - 1; s++)
          if (delSteps[s].end === delSteps[s + 1].start) boundaries.add(delSteps[s].end)
        type SplitCandidate = { cuts: SheetWord[]; reps: SheetWord[]; repValue: string; repParts?: string[] }
        const candidates: SplitCandidate[] = []
        const trySplit = (cuts: SheetWord[], reps: SheetWord[], subStart: number, subEnd: number) => {
          if (!cuts.every((w) => disappearedFiller(w, value))) return
          const repFirst = reps[0],
            repLast = reps.at(-1)!
          const repValue = (
            row.text.slice(repFirst.start, Math.max(repFirst.start, subStart)) +
            insert +
            row.text.slice(Math.min(subEnd, repLast.end), repLast.end)
          ).trim()
          if (!repValue || repValue.length > 120 || /[\r\n]/u.test(repValue) || !spoken(repValue)) return
          if (reps.length === 1) {
            const prev = word(row, repFirst)
            if (!/\s/u.test(prev.trim()) && /\s/u.test(repValue)) return
            candidates.push({ cuts, reps, repValue, repParts: [repValue] })
          } else {
            const repParts = alignReplacementParts(row, reps, repValue)
            if (repParts) candidates.push({ cuts, reps, repValue, repParts })
          }
        }
        for (let k = 1; k < hits.length; k++) {
          const left = hits.slice(0, k),
            right = hits.slice(k)
          if (
            start <= left[0].start &&
            (boundaries.has(left.at(-1)!.end) || boundaries.has(right[0].start))
          )
            trySplit(left, right, Math.max(start, right[0].start), end)
          if (
            end >= right.at(-1)!.end &&
            (boundaries.has(left.at(-1)!.end) || boundaries.has(right[0].start))
          )
            trySplit(right, left, start, Math.min(end, left.at(-1)!.end))
        }
        if (candidates.length === 1) {
          const chosen = candidates[0]
          assertEditable(
            doc.tokens,
            chosen.reps.map((w) => w.index),
            row.id,
            spanText,
          )
          for (const c of chosen.cuts) drop.add(c.index)
          chosen.reps.forEach((w, i) => {
            const nextText = chosen.repParts![i]
            if (
              !nextText ||
              nextText.length > 120 ||
              drop.has(w.index) ||
              correct.has(w.index) ||
              merges.has(w.index) ||
              absorbed.has(w.index) ||
              (spoken(word(row, w)) && !spoken(nextText))
            )
              throw ambiguous(row.id)
            if (nextText !== word(row, w)) correct.set(w.index, nextText)
          })
          continue
        }
      }
      const hasSpaces = hits.some((w, k) => k > 0 && w.start > hits[k - 1].end) || /\s/u.test(value)
      // Unspaced contiguous tokens (e.g. a split Chinese name like “林” + “夏。” -> “欧阳夏。”)
      // may merge as a caption-only correction ONLY when boundaries are unambiguous and unprotected.
      const droppedClause = hits.slice(0, -1).some((w) => !!trailing(word(row, w)))
      if (droppedClause)
        throw ambiguous(
          row.id,
          `「${excerpt(spanText)}」同时跨标点删改，请将删词和改字分开修改`,
          `“${excerpt(spanText)}” mixes a clause deletion with a rewrite; delete and replace separately`,
        )
      if (hasSpaces)
        throw ambiguous(
          row.id,
          `「${excerpt(spanText)}」改为「${excerpt(value)}」后词数不匹配`,
          `“${excerpt(spanText)}” → “${excerpt(value)}” changes the timed word count`,
        )
      assertEditable(
        doc.tokens,
        Array.from({ length: endWord.index - first.index + 1 }, (_, k) => first.index + k),
        row.id,
        spanText,
      )
      const totalUnits = hits.reduce((sum, w) => sum + wordUnits(word(row, w)).length, 0)
      const nextUnits = wordUnits(value)
      const core = value.slice(0, value.length - trailing(value).length)
      // Multiple separate <w:del> steps shrinking non-filler content words are
      // ambiguous between cutting one word's audio and merging a shorter name.
      if (
        endWord.index - first.index !== hits.length - 1 ||
        selectionIssue(doc, first.index, endWord.index) ||
        doc.tokens.slice(first.index + 1, endWord.index + 1).some((t) => t.chapter) ||
        hits.some((w) => drop.has(w.index) || correct.has(w.index) || merges.has(w.index) || absorbed.has(w.index)) ||
        value.length > 120 ||
        !spoken(value) ||
        /[,，。！？；：.!?;:]/u.test(core) ||
        nextUnits.length < 1 ||
        nextUnits.length > totalUnits + 4 ||
        (nextUnits.length < totalUnits && (!tracked || delSteps.length > 1))
      )
        throw ambiguous(
          row.id,
          `「${excerpt(spanText)}」改为「${excerpt(value)}」跨越了停顿、章节或无法唯一对齐边界`,
          `“${excerpt(spanText)}” → “${excerpt(value)}” crosses a pause, chapter or ambiguous boundary`,
        )
      merges.set(first.index, {
        first: first.index,
        last: endWord.index,
        firstWord: first,
        lastWord: endWord,
        to: value,
      })
      for (let k = 1; k < hits.length; k++) absorbed.set(hits[k].index, first.index)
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
      merges.has(w.index) ||
      absorbed.has(w.index) ||
      (spoken(previous) && !spoken(value)) ||
      (!/\s/u.test(previous.trim()) && /\s/u.test(value))
    )
      throw ambiguous(
        row.id,
        `「${excerpt(previous)}」改为「${excerpt(value)}」无法映射为单个时间片段`,
        `“${excerpt(previous)}” → “${excerpt(value)}” cannot map onto one timed word`,
      )
    if (value !== previous) {
      assertEditable(doc.tokens, [w.index], row.id, previous)
      correct.set(w.index, value)
      if (
        parts.every((p) => !p.insert.trim()) &&
        wordUnits(previous).length > 1 &&
        wordUnits(value).length < wordUnits(previous).length
      )
        partialCuts.add(w.index)
    }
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
    correct = new Map<number, string>(),
    merges = new Map<number, MergedCorrection>(),
    absorbed = new Map<number, number>(),
    partialCuts = new Set<number>()
  const marks = new Map<number, string>()
  const bases = new Map<number, string>()
  const rows = paragraphs(doc.tokens)
  let visible = 0
  for (const row of sheet.rows) {
    visible += row.words.length
    const after = received.get(row.id)
    if (after) changesFor(doc, row, after, drop, correct, merges, absorbed, partialCuts, marks)
    else for (const w of row.words) drop.add(w.index)
    // A period left after deleting a word belongs to the preceding retained
    // word in this row. Keep its actual document offset for annotations.
    let prior: SheetWord | undefined
    for (const w of row.words) {
      if (!drop.has(w.index)) prior = w
      const mark = marks.get(w.index)
      if (!mark) continue
      if (!prior) throw ambiguous(row.id)
      const owner = absorbed.get(prior.index) ?? prior.index
      const merged = merges.get(owner)
      if (merged) {
        if (!bases.has(owner)) bases.set(owner, merged.to)
        merged.to += mark
      } else {
        const base = correct.get(prior.index) ?? word(row, prior)
        if (!bases.has(prior.index)) bases.set(prior.index, base)
        correct.set(prior.index, base + mark)
      }
    }
  }
  if (drop.size >= visible)
    throw new Error(tr('请至少保留一个带时间的词。', 'Keep at least one timed word.'))
  const removed = drop.size
  for (const index of drop) {
    const t = doc.tokens[index]
    if (t.protected || t.deleted || t.mediaOnly || correct.has(index) || merges.has(index) || absorbed.has(index))
      throw new Error(tr('无法剪掉锁定内容或重叠发言。', 'Locked or overlapping speech cannot be cut.'))
  }
  for (const index of correct.keys()) {
    const t = doc.tokens[index]
    if (t.protected || t.deleted || t.mediaOnly)
      throw new Error(tr('无法修改锁定内容或重叠发言。', 'Locked or overlapping speech cannot be modified.'))
  }
  for (const m of merges.values()) {
    if (doc.tokens.slice(m.first, m.last + 1).some((t) => t.protected || t.deleted || t.mediaOnly))
      throw new Error(tr('无法修改锁定内容或重叠发言。', 'Locked or overlapping speech cannot be modified.'))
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
  const fixes: Correction[] = [
    ...Array.from(correct, ([sourceIndex, to]) => ({
      first: indices[sourceIndex],
      last: indices[sourceIndex],
      from: doc.tokens[sourceIndex].text,
      to,
      count: 1,
    })),
    ...Array.from(merges.values(), (m) => ({
      first: indices[m.first],
      last: indices[m.last],
      from: textOf(arranged.tokens, indices[m.first], indices[m.last]),
      to: m.to,
      count: 1,
    })),
  ].sort((a, b) => a.first - b.first)
  const next = fixes.length ? { ...arranged, tokens: applyTerms(arranged.tokens, fixes) } : arranged
  const afterIndex = Array.from({ length: arranged.tokens.length }, (_, i) => i)
  if (fixes.some((f) => f.first !== f.last)) {
    let shift = 0,
      fIdx = 0
    for (let i = 0; i < arranged.tokens.length; i++) {
      const f = fixes[fIdx]
      if (f && i >= f.first && i <= f.last) {
        afterIndex[i] = f.first - shift
        if (i === f.last) {
          shift += f.last - f.first
          fIdx++
        }
      } else {
        if (f && i > f.last) fIdx++
        afterIndex[i] = i - shift
      }
    }
  }
  const finalIndex = (sourceIdx: number) => afterIndex[indices[sourceIdx]]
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
        index: finalIndex(sourceIndex),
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
        index: finalIndex(cut.index),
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
      if (absorbed.has(w.index)) continue
      const index = finalIndex(w.index)
      const merged = merges.get(w.index)
      if (merged) {
        changes.push({
          id,
          kind: 'correct',
          before: row.text.slice(merged.firstWord.start, merged.lastWord.end),
          after: merged.to,
          index,
          sourceIndex: w.index,
        })
        const pos = consume(bases.get(w.index) ?? merged.to)
        spans.push({ start: pos, end: offset, index })
        continue
      }
      const text = correct.get(w.index) ?? word(row, w)
      if (correct.has(w.index))
        changes.push({
          id,
          kind: 'correct',
          before: word(row, w),
          after: text,
          index,
          sourceIndex: w.index,
          ...(partialCuts.has(w.index) ? { sharedTiming: true } : {}),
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
      const index = at?.index ?? finalIndex(sourceIndex)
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
  const totalCorrections = correct.size + merges.size
  const dropped = [...new Set([...drop].map(finalIndex))].sort((a, b) => a - b)
  const mergedGuards = [...merges.values()]
    .filter((m) =>
      doc.tokens.slice(m.first, m.last + 1).some((t) => t.unsure || t.reviewAfter || needsGapReview(t)),
    )
    .map((m) => finalIndex(m.first))
  comments.sort((a, b) => a.at - b.at)
  return {
    next,
    removed,
    corrections: totalCorrections,
    moved,
    changed: !!(moved || removed || totalCorrections),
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
    dropped,
    ...(mergedGuards.length ? { mergedGuards } : {}),
  }
}
