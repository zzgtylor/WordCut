import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPlan, edit, initial, transcript, type Arrangement, type Token } from '../src/edl'
import { extractHighlights } from '../src/highlights'
import { sequenceLength, splitPlan } from '../src/sequence'
import { makeSheet } from '../src/wordFile'
import { prepareWord, type ImportedRow, type ImportedWord } from '../src/wordEdits'

function demo(text = ['Keep', 'the', 'first.', 'Move', 'me.', '结束。']): Arrangement {
  const tokens: Token[] = text.map((text, i) => ({
    text,
    start: i,
    end: i + 1,
    speaker: i < 3 ? 'Amy' : i < 5 ? 'Benjamin' : 'Lin',
    deleted: false,
    kind: 'word',
  }))
  return { tokens, sequence: [{ asset: 0, start: 0, end: text.length }] }
}
async function prepare(doc = demo()) {
  const sheet = await makeSheet(doc, ['source A'])
  const rows: ImportedRow[] = sheet.rows.map(({ id, text }) => ({ id, text }))
  const input: ImportedWord = { key: sheet.key, rows }
  const duration = sequenceLength(doc.sequence)
  const review = () => prepareWord(doc, sheet, input, [duration])
  return { input, sheet, rows, doc, review }
}
test('plain Word deletion cuts media, correction keeps speech and changing paragraph order moves source spans in a single undo', async () => {
  const { input, rows, doc, review } = await prepare()
  rows[0].text = 'Keep first.'
  rows[1].text = 'Move you.'
  input.rows = [rows[1], rows[0], rows[2]]
  const result = review()
  const { next } = result
  assert.equal(result.removed, 1)
  assert.equal(result.corrections, 1)
  assert.equal(result.moved, true)
  assert.equal(transcript(next.tokens), 'Benjamin　Move you.\n\nAmy　Keep first.\n\nLin　结束。')
  assert.equal(next.tokens[1].originalText, 'me.')
  const clips = splitPlan(next.sequence, buildPlan(next.tokens, 6))
  assert.deepEqual(
    clips.map((c) => [c.start, c.end]),
    [
      [3, 5],
      [0, 1],
      [2, 3],
      [5, 6],
    ],
  )
  const applied = edit(initial(doc.tokens), { type: 'compose', document: next })
  assert.equal(applied.undo.length, 1)
  const restored = edit(applied, { type: 'undo' })
  assert.deepEqual(restored.tokens, doc.tokens)
  assert.deepEqual(edit(restored, { type: 'redo' }).tokens, next.tokens)
})
test('tracked offsets distinguish the first of two identical takes, together with another spelling correction', async () => {
  const { rows, review } = await prepare(demo(['yes', 'yes', 'keep.', '再见。']))
  rows[0].text = 'yes kept.'
  rows[0].original = 'yes yes keep.'
  rows[0].changes = [
    { start: 0, end: 4, insert: '' },
    { start: 8, end: 13, insert: 'kept.' },
  ]
  const result = review()
  assert.deepEqual(
    result.next.tokens.map((t) => t.deleted),
    [true, false, false, false],
  )
  assert.equal(result.next.tokens[2].text, 'kept.')
  assert.equal(result.next.tokens[2].originalText, 'keep.')
})
test('untracked repeated words, duplicated rows, unmatched edits and stale keys fail without changing the project', async () => {
  const { rows, review, doc, input } = await prepare(demo(['yes', 'yes', 'keep.', '再见。']))
  const copy = structuredClone(doc)
  rows[0].text = 'yes keep.'
  assert.throws(review)
  rows[0].text = 'yes yes keep. Added speech'
  assert.throws(review)
  rows[0].text = 'yes yes keep.'
  rows.push(rows[0])
  assert.throws(review)
  rows.pop()
  input.key += 'bad'
  assert.throws(review)
  assert.deepEqual(doc, copy)
})
test('a removed paragraph is a reviewed cut. Whole-recording cuts, protected words and invalid moves are blocked', async () => {
  const { input, review, rows } = await prepare()
  input.rows = rows.slice(1)
  assert.equal(review().removed, 3)
  input.rows = []
  assert.throws(review)
  const locked = demo()
  locked.tokens[0].protected = true
  const p = await prepare(locked)
  p.input.rows = p.rows.slice(1)
  assert.throws(p.review)
  p.input.rows = [p.rows[1], p.rows[0], p.rows[2]]
  assert.throws(p.review)
})
test('Chinese tracked deletions, notes and highlights map onto the edited timeline after a paragraph move', async () => {
  const { input, rows, review } = await prepare(demo(['今天', '真的', '好。', '下次', '再见。', '完。']))
  rows[0].text = '今天好。'
  rows[0].original = '今天真的好。'
  rows[0].changes = [{ start: 2, end: 4, insert: '' }]
  rows[0].highlights = [{ start: 0, end: 2 }]
  rows[0].comments = [{ offset: 2, text: '切在这里' }]
  input.rows = [rows[1], rows[0], rows[2]]
  const result = review()
  assert.deepEqual(result.highlights, [{ first: 2, last: 2 }])
  assert.equal(result.comments[0].text, '切在这里')
  assert.equal(result.comments[0].at, 3)
  const clip = extractHighlights(result.next, result.highlights)
  assert.equal(transcript(clip.tokens), 'Amy　今天')
  assert.deepEqual(clip.sequence, [{ asset: 0, start: 0, end: 1 }])
})
test('partial word replacements keep audio, deletions skip audible gaps and do not restore a hidden word', async () => {
  const same = await prepare()
  same.rows[0].text = 'Kee the first.'
  assert.equal(same.review().removed, 0)
  assert.equal(same.review().next.tokens[0].text, 'Kee')
  const d = demo()
  d.tokens[1] = { ...d.tokens[1], kind: 'pause', text: '', audible: true }
  d.tokens[4].deleted = true
  const p = await prepare(d)
  p.rows[0].text = ''
  const { next } = p.review()
  assert.equal(next.tokens[1].deleted, false)
  assert.equal(next.tokens[4].deleted, true)
  assert.equal(next.tokens[0].deleted, true)
  assert.equal(next.tokens[2].deleted, true)
})
test('a plain edit may drop multiple words. A solid highlight spans a pause but never includes unrelated words', async () => {
  const { rows, review } = await prepare(demo(['one', 'two', 'three', 'four']))
  rows[0].text = 'two'
  const result = review()
  assert.deepEqual(
    result.next.tokens.map((t) => t.deleted),
    [true, false, true, false],
  )
  assert.equal(result.removed, 2)
  const d = demo()
  d.tokens[1] = { ...d.tokens[1], kind: 'pause', text: '' }
  const p = await prepare(d)
  p.rows[0].highlights = [{ start: 0, end: p.rows[0].text.length }]
  const same = p.review()
  assert.deepEqual(same.highlights, [{ first: 0, last: 2 }])
  p.rows[0].text = ''
  const cut = p.review()
  assert.equal(cut.next.tokens[1].deleted, true)
})
test('unchanged copies preserve every token, including a previous deletion and its protected tail', async () => {
  const d = demo()
  d.tokens[0].deleted = true
  d.tokens[5].protected = true
  const { review } = await prepare(d)
  const result = review()
  assert.equal(result.changed, false)
  assert.deepEqual(result.next, d)
  assert.deepEqual(result.changes, [])
})

test('crossing an audible gap blocks the highlight clip without discarding other edits', async () => {
  const doc = demo()
  doc.tokens[1] = { ...doc.tokens[1], kind: 'pause', text: '', audible: true }
  const { rows, review } = await prepare(doc)
  rows[0].highlights = [{ start: 0, end: rows[0].text.length }]
  rows[1].text = 'Move'
  const result = review()
  assert.ok(result.clipError)
  assert.equal(result.removed, 1)
  assert.equal(result.highlights.length, 0)
})

test('moving unequal length paragraphs reports the destination even when a token index coincides', async () => {
  const doc = demo(['A', 'a', 'B', 'C', 'D'])
  doc.tokens.forEach((t, i) => {
    t.speaker = i === 0 ? '1' : String(i)
  })
  const { input, rows, review } = await prepare(doc)
  input.rows = [rows[2], rows[3], rows[1], rows[0]]
  assert.equal(review().changes.filter((c) => c.kind === 'move').length, 4)
})

test('annotations on a cleared paragraph point to its join rather than disappearing', async () => {
  const { rows, review } = await prepare()
  rows[0].text = ''
  rows[0].comments = [{ text: 'Listen to join', offset: 0 }]
  assert.equal(review().comments[0].at, 0)
})

test('aligned adjacent replacements preserve both timestamps and reject invented timing', async () => {
  const { rows, review } = await prepare()
  rows[0].text = 'Find my first.'
  assert.equal(review().removed, 0)
  assert.deepEqual(
    review()
      .next.tokens.slice(0, 2)
      .map((t) => [t.text, t.start, t.end]),
    [
      ['Find', 0, 1],
      ['my', 1, 2],
    ],
  )
  rows[0].text = 'This is an entirely new phrase.'
  assert.throws(review)
})
test('a spelling suffix keeps its timestamp, but pasted new words cannot invent source media', async () => {
  const { rows, review } = await prepare(demo(['cat', 'plays.']))
  rows[0].text = 'cats plays.'
  const result = review()
  assert.equal(result.removed, 0)
  assert.deepEqual(
    result.next.tokens.map((t) => [t.text, t.start, t.end]),
    [
      ['cats', 0, 1],
      ['plays.', 1, 2],
    ],
  )
  rows[0].text = 'cat suddenly plays.'
  assert.throws(review)
})

test('a moved paragraph reports its actual position among retained paragraphs', async () => {
  const { input, rows, review } = await prepare()
  input.rows = [rows[2], rows[0]]
  const moves = review().changes.filter((c) => c.kind === 'move')
  assert.deepEqual(
    moves.map((c) => [c.id, c.position]),
    [
      [0, 1],
      [2, 0],
    ],
  )
})

test('multiple safely tracked changes can coexist with repeated words, but a fractured timing stays intact', async () => {
  const { rows, review } = await prepare(demo(['I', 'like', 'like', 'like', 'cats.']))
  rows[0].original = rows[0].text
  rows[0].text = 'I like'
  rows[0].changes = [{ start: 2, end: 7, insert: '' }]
  const value = review()
  assert.deepEqual(
    value.next.tokens.map((t) => t.deleted),
    [false, true, false, false, false],
  )
  const one = await prepare(demo(['I like cats.', 'Hello.']))
  one.rows[0].text = 'I cats. Hello.'
  assert.equal(one.review().removed, 0)
  assert.equal(one.review().next.tokens[0].end, 1)
})

test('review strikes only the lost words and offers a separate listen at every distinct cut', async () => {
  const { rows, review } = await prepare()
  rows[0].text = 'the'
  const cuts = review().changes.filter((c) => c.kind === 'cut')
  assert.deepEqual(
    cuts.map((c) => [c.before, c.after, c.sourceIndex]),
    [
      ['Keep', 'the', 0],
      ['first.', 'the', 2],
    ],
  )
  rows[0].text = 'Keep'
  assert.deepEqual(
    review().changes.map((c) => c.before),
    ['the first.'],
  )
})

test('a spoken word may be deleted without its punctuation, in tracked or accepted text', async () => {
  for (const [words, end, remaining] of [
    [['咱们', '今天。'], '。', '咱们'],
    [['咱们', '今', '天。'], '。', '咱们'],
    [['Go', 'right', 'now.'], '.', 'Go'],
    [['Keep', 'Friday.'], '.', 'Keep'],
    [['去', '这里，', '坐。'], '，', '去'],
    [['Go', 'now,', 'please.'], ',', 'Go'],
  ] as const) {
    for (const tracked of [false, true]) {
      const { rows, review, sheet } = await prepare(demo([...words]))
      const old = rows[0].text
      const at = old.indexOf(end)
      const start = remaining.length
      rows[0].text = remaining + old.slice(at)
      if (tracked) {
        rows[0].original = old
        rows[0].changes = [{ start, end: at, insert: '' }]
      }
      const result = review()
      const count = sheet.rows[0].words.filter((w) => w.start >= start && w.start < at).length
      assert.ok(count > 0)
      assert.equal(result.removed, count)
      assert.equal(result.total, words.length - count)
      assert.equal(result.next.tokens[0].text, remaining + end)
      assert.equal(result.next.tokens[0].end, 1)
      assert.ok(result.next.tokens.slice(1, count + 1).every((t) => t.deleted))
    }
  }
})

test('sentence punctuation cannot identify which repeated take was kept. Revisions can', async () => {
  for (const [a, b] of [
    ['yes', 'yes.'],
    ['好', '好。'],
  ]) {
    const { rows, review } = await prepare(demo([a, b]))
    const old = rows[0].text
    rows[0].text = b
    assert.throws(review)
    rows[0].original = old
    rows[0].changes = [{ start: a.length, end: old.length - 1, insert: '' }]
    assert.deepEqual(
      review().next.tokens.map((t) => t.deleted),
      [false, true],
    )
    rows[0].changes = [{ start: 0, end: old.length - b.length, insert: '' }]
    assert.deepEqual(
      review().next.tokens.map((t) => t.deleted),
      [true, false],
    )
  }
})

test('a leftover mark never silently replaces speech or jumps to another paragraph', async () => {
  const example = demo(['Go', 'now.', 'Next.'])
  const twoStops = await prepare(example)
  twoStops.rows[0].text = 'Go .'
  assert.throws(twoStops.review)
  example.tokens[2].speaker = 'Lin'
  const { rows, review } = await prepare(example)
  assert.equal(rows.length, 2)
  rows[0].text = 'Go .'
  rows[0].comments = [{ offset: 3, text: 'mark' }]
  rows[0].highlights = [{ start: 3, end: 4 }]
  assert.equal(review().removed, 1)
  assert.equal(review().next.tokens[0].text, 'Go.')
  assert.equal(review().comments[0].index, 0)
  assert.deepEqual(review().highlights, [{ first: 0, last: 0 }])
  rows[0].text = '.'
  assert.throws(review)
  rows[0].text = 'Go !'
  assert.throws(review)
  rows[0].text = 'Go now'
  assert.equal(review().removed, 0)
  const protectedDoc = demo(['Go', 'now.'])
  protectedDoc.tokens[1].protected = true
  const protectedRow = await prepare(protectedDoc)
  protectedRow.rows[0].text = 'Go.'
  assert.throws(protectedRow.review)
})

test('control whitespace round-trips without rewriting original timestamps, highlights or comment anchors', async () => {
  const source = 'A\r\nB\tC & <汉> 🎧'
  const original = demo([source, 'here', 'ok.'])
  original.tokens[1].spaceBefore = true
  const { rows, review, doc, sheet } = await prepare(original)
  assert.equal(rows[0].text, 'A  B C & <汉> 🎧 here ok.')
  assert.deepEqual(review().next, doc)
  const oneLine = structuredClone(original)
  oneLine.tokens[0].text = source.replace(/[\r\n\t]/gu, ' ')
  const flat = await prepare(oneLine)
  assert.equal(flat.rows[0].text, rows[0].text)
  assert.notEqual(flat.sheet.key, sheet.key)
  rows[0].original = rows[0].text
  const i = rows[0].text.indexOf('here')
  rows[0].changes = [{ start: i, end: i + 5, insert: '' }]
  rows[0].text = rows[0].text.replace('here ', '')
  rows[0].highlights = [{ start: i, end: i + 1 }]
  rows[0].comments = [{ offset: i, text: 'mark' }]
  const result = review()
  assert.equal(result.next.tokens[0].text, source)
  assert.equal(result.removed, 1)
  assert.deepEqual(result.highlights, [{ first: 2, last: 2 }])
  assert.equal(result.comments[0].index, 2)
})

test('a correction of a single timed word cannot introduce a free-standing phrase', async () => {
  const { rows, review } = await prepare(demo(['I', 'am', 'fine.']))
  rows[0].original = rows[0].text
  rows[0].changes = [{ start: 2, end: 4, insert: 'am not really feeling' }]
  rows[0].text = 'I am not really feeling fine.'
  assert.throws(review)
})

test('an untracked repeated character can be either a correction or a whole take', async () => {
  const first = demo(['谢谢', '谢', '大家。'])
  first.tokens[2].speaker = first.tokens[0].speaker
  const { rows, review } = await prepare(first)
  const old = rows[0].text
  rows[0].text = '谢谢大家。'
  assert.throws(review, /Track Changes|修订/)
  rows[0].original = old
  rows[0].changes = [{ start: 0, end: 1, insert: '' }]
  assert.equal(review().removed, 0)
  assert.equal(review().corrections, 1)
  rows[0].changes = [{ start: 2, end: 3, insert: '' }]
  assert.deepEqual(
    review().next.tokens.map((t) => t.deleted),
    [false, true, false],
  )
})

test('accepted English word deletions preserve explicit spaces even with shared prefixes', async () => {
  for (const [words, text, index] of [
    [['Um,', 'we', 'will', 'see'], 'Um, will see', 1],
    [['the', 'theme', 'is', 'easy'], 'theme is easy', 0],
  ] as const) {
    const doc = demo([...words])
    for (const t of doc.tokens) t.speaker = 'A'
    const { rows, review } = await prepare(doc)
    rows[0].text = text
    const cut = review()
    assert.equal(cut.removed, 1)
    assert.equal(cut.next.tokens[index].deleted, true)
  }
})

test('each untracked cut must be unambiguous even when two separate phrases change', async () => {
  for (const [words, text] of [
    [['谢谢', '谢', '大家', '嗯', '今天'], '谢谢大家今天'],
    [['谢谢', '嗯', '大家', '谢', '谢谢'], '谢谢大家谢谢'],
    [['𠀀𠀀', '𠀀', '大家', '嗯', '今天'], '𠀀𠀀大家今天'],
  ] as const) {
    const doc = demo([...words])
    for (const t of doc.tokens) t.speaker = 'A'
    const { rows, review } = await prepare(doc)
    assert.equal(rows[0].text, words.join(''))
    rows[0].text = text
    assert.throws(review, /Track Changes|修订/)
  }
})

test('distinct Mandarin cuts and different non-BMP characters do not require revision marks', async () => {
  const doc = demo(['谢谢', '嗯', '大家', '啊', '今天'])
  for (const t of doc.tokens) t.speaker = 'A'
  const { rows, review } = await prepare(doc)
  rows[0].text = '谢谢大家今天'
  assert.equal(review().removed, 2)
  const other = demo(['咱们', '𠮟', '𠮠大家'])
  const revised = await prepare(other)
  revised.rows[0].text = '咱们𠮠大家'
  assert.equal(revised.review().removed, 1)
})
