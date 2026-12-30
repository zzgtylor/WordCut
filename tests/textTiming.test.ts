import test from 'node:test'
import { cues } from '../src/exports'
import { projectData, openDocument } from '../src/project'
import { edlSchema } from '../src/job'
import { applyTerms, textOf, suggestTerms } from '../src/terms'
import { removeSelection, capture, place } from '../src/sequence'

test('mixed-script timing retains spaces, exact punctuation and spelling on captions and reopened projects', () => {
  for (const label of [
    '这是一个 A / B 测试。',
    'AB & CD',
    '文件 A320，第3期。',
    '打开 WordCut 试一试。',
    'Hello,world!',
    'A new "draft" now.',
    '这是 USD 3.14。',
    'Привет мир',
    'مرحبا بك',
  ]) {
    const original = make(label)
    const split = applyTiming(original, 0, 0, fineTiming(original, 0, 0))
    const asset = { duration: 1, hash: 'a'.repeat(64), name: 'test.wav', title: 'Test' }
    const data = JSON.parse(
      projectData({ ...asset, assets: [asset], sequence: split.sequence }, split.tokens),
    )
    edlSchema.parse(data)
    const { tokens } = openDocument(data, asset)
    assert.equal(textOf(tokens, 0, tokens.length - 1), label)
    assert.equal(transcript(tokens), transcript(original.tokens))
    assert.equal(
      cues(tokens, buildPlan(tokens, 1))
        .map((c) => c.text)
        .join(' '),
      label,
    )
  }
})
test('retiming neighbouring words preserves their earlier spelling and original word clocks', () => {
  const doc = replaceText(make('Speak', 'word', 'cat'), 1, 2, 'Word Cut')
  const next = applyTiming(doc, 0, 2, movePoint(fineTiming(doc, 0, 2), 0, 0.93))
  assert.equal(textOf(next.tokens, 0, 2, true), 'Speak word cat')
  assert.equal(textOf(next.tokens, 0, 2), 'Speak Word Cut')
  assert.equal(next.tokens[2].start, 2)
  assert.equal(next.tokens[2].originalText, 'cat')
})

import assert from 'node:assert/strict'
import { fromTrack, validateArrangement, join, reorderParagraphs } from '../src/sequence'
import { initial, edit, buildPlan, tokenize, transcript, type Token } from '../src/edl'
import { tuneCut } from '../src/trim'
import { roughItems } from '../src/rough'
import {
  wordUnits,
  fineTiming,
  movePoint,
  applyTiming,
  replaceText,
  selectionIssue,
  refine,
  clipMove,
} from '../src/textTiming'

const make = (...labels: string[]) =>
  fromTrack(
    tokenize(
      labels.map((text, i) => ({ text, start: i, end: i + 1, speaker: 'A' })),
      labels.length,
    ),
    labels.length,
  )
test('correction and retiming keep the warning at the last word before unverified audio', () => {
  const doc = fromTrack(
    tokenize(
      [
        { text: 'Word', start: 0, end: 1, speaker: 'A' },
        { text: 'cut', start: 1, end: 2, speaker: 'A', reviewAfter: true },
      ],
      2.1,
    ),
    2.1,
  )
  const merged = replaceText(doc, 0, 1, 'WordCut')
  assert.equal(merged.tokens[0].reviewAfter, true)
  const split = replaceText(merged, 0, 0, 'Word Cut')
  const retimed = applyTiming(split, 0, 0, fineTiming(split, 0, 0))
  assert.equal(retimed.tokens[0].reviewAfter, undefined)
  assert.equal(retimed.tokens[1].reviewAfter, true)
  assert.deepEqual(retimed.tokens[2], doc.tokens[2])
  assert.deepEqual(buildPlan(retimed.tokens, 2.1), buildPlan(doc.tokens, 2.1))
})
test('text selection stops at a preceding review boundary', () => {
  const doc = make('Stay', 'apart')
  doc.tokens[0].reviewAfter = true
  assert.throws(() => replaceText(doc, 0, 1, 'Together'))
  assert.throws(() => fineTiming(doc, 0, 1))
  assert.equal(replaceText(doc, 1, 1, 'here').tokens[0].reviewAfter, true)
})
test('split a sentence into timed Mandarin characters and English words, keeping numerals and punctuation', () => {
  assert.deepEqual(wordUnits('“明天见！”'), ['“明', '天', '见！”'])
  assert.deepEqual(wordUnits('Wait, let’s test WordCut 0.5.2!'), [
    'Wait,',
    'let’s',
    'test',
    'WordCut',
    '0.5.2!',
  ])
  assert.deepEqual(wordUnits('文件 A320，第3期。'), ['文', '件', 'A320，', '第', '3', '期。'])
  assert.deepEqual(wordUnits('e\u0301lan isn’t bad.'), ['e\u0301lan', 'isn’t', 'bad.'])
  assert.deepEqual(wordUnits('👩‍💻工作'), ['👩‍💻', '工', '作'])
  assert.deepEqual(wordUnits('...'), [])
  const doc = make('同学们，', '明天明天', '见。')
  const parts = fineTiming(doc, 1, 1)
  assert.equal(parts.length, 4)
  assert.deepEqual(
    parts.map((x) => [x.start, x.end]),
    [
      [1, 1.25],
      [1.25, 1.5],
      [1.5, 1.75],
      [1.75, 2],
    ],
  )
  const revised = movePoint(parts, 0, 1.21)
  assert.equal(parts[0].end, 1.25)
  assert.equal(revised[0].end, 1.21)
  assert.equal(revised[1].start, 1.21)
  const aligned = applyTiming(doc, 1, 1, revised)
  validateArrangement(aligned, [3])
  assert.equal(transcript(aligned.tokens), transcript(doc.tokens))
  const rows = roughItems(aligned.tokens, [], { moreChinese: true })
  assert.ok(rows.some((r) => r.kind === 'repeat' && r.reviewFirst))
  const base = initial(doc.tokens)
  const h = edit(base, { type: 'compose', document: aligned })
  const cut = edit(h, { type: 'toggle', indices: [1, 2] })
  assert.equal(buildPlan(cut.tokens, 3).total, 2.5)
  assert.ok(transcript(cut.tokens).endsWith('同学们，明天见。'))
  const undo = edit(edit(cut, { type: 'undo' }), { type: 'undo' })
  assert.deepEqual(undo.tokens, doc.tokens)
  assert.deepEqual(edit(undo, { type: 'redo' }).tokens, aligned.tokens)
})
test('snap to a nearby real valley without crossing other boundaries, keep an exact word when audio is uninformative', () => {
  const doc = make('两个')
  const parts = fineTiming(doc, 0, 0)
  const p = new Float32Array(200).fill(0.2)
  for (const input of [undefined, p, new Float32Array(200)]) assert.deepEqual(refine(parts, input), parts)
  p.fill(0, 110, 120)
  const next = refine(parts, p)
  assert.ok(next[0].end > 0.55 && next[0].end < 0.6)
  assert.equal(next[0].end, next[1].start)
  assert.equal(next[0].start, 0)
  assert.equal(next[1].end, 1)
  for (const t of [-1, 0, 1, 2, NaN]) assert.throws(() => movePoint(parts, 0, t))
  assert.throws(() => movePoint(parts, 1, 0.7))
  assert.throws(() => applyTiming(doc, 0, 0, []))
  assert.throws(() => applyTiming(doc, 0, 0, [{ ...parts[0], start: 0.01 }, parts[1]]))
  assert.throws(() => applyTiming(doc, 0, 0, [{ ...parts[0], text: '别' }, parts[1]]))
})
test('word correction and split never change neighbouring cuts, existing silences or source ownership', () => {
  const doc = make('删掉', '明天明天', '再见。')
  doc.tokens[0].deleted = true
  doc.tokens = tuneCut(doc.tokens, 3, 0, 0, 200)
  const parts = fineTiming(doc, 1, 1)
  assert.throws(() => applyTiming(doc, 1, 1, movePoint(parts, 0, 1.1)), /剪口|cut/i)
  assert.deepEqual(buildPlan(applyTiming(doc, 1, 1, parts).tokens, 3), buildPlan(doc.tokens, 3))
  const intro = fromTrack(tokenize([{ text: '原片开头', start: 0.1, end: 1, speaker: 'A' }], 1), 1, 1)
  const multi = join([make('Hi'), intro])
  const split = applyTiming(multi, 1, 1, fineTiming(multi, 1, 1))
  assert.deepEqual(split.sequence, multi.sequence)
  assert.equal(split.tokens[1].leadIn, 0.1)
  assert.ok(split.tokens[1].breakBefore)
  assert.ok(split.tokens.slice(2).every((t) => !t.breakBefore && !t.leadIn))
  validateArrangement(split, [1, 1])
  assert.ok(selectionIssue(multi, 0, 1))
  const cross = {
    ...make('两个'),
    sequence: [
      { asset: 0, start: 0, end: 0.4 },
      { asset: 1, start: 0, end: 0.6 },
    ],
  }
  assert.ok(selectionIssue(cross, 0, 0))
  for (const t of [
    { deleted: true },
    { protected: true },
    { mediaOnly: true },
    { reviewBefore: true },
    { kind: 'pause' },
    { speaker: 'B' },
    { trim: { left: 1, right: 0, keep: 0 } },
  ] as Partial<Token>[]) {
    const x = make('a', 'b')
    Object.assign(x.tokens[1], t)
    assert.ok(selectionIssue(x, 0, 1))
    assert.throws(() => replaceText(x, 0, 1, 'c'))
  }
  const tiny = make('超短')
  tiny.tokens[0].end = 0.02
  assert.throws(() => fineTiming(tiny, 0, 0))
  assert.throws(() => fineTiming(doc, -1, 1))
})
test('inline corrections preserve outer clocks, word spacing and undo together without synthesizing speech', () => {
  const doc = make('Try', 'word', 'cat', 'today.')
  const next = replaceText(doc, 1, 2, 'WordCut')
  assert.equal(next.tokens.length, 3)
  assert.equal(next.tokens[1].originalText, 'word cat')
  assert.equal(next.tokens[1].start, 1)
  assert.equal(next.tokens[1].end, 3)
  assert.equal(next.tokens[2], doc.tokens[3])
  assert.equal(buildPlan(next.tokens, 4).total, 4)
  assert.ok(transcript(next.tokens).endsWith('Try WordCut today.'))
  const changed = replaceText(doc, 1, 2, 'new words')
  assert.equal(changed.tokens.length, 4)
  assert.deepEqual(
    changed.tokens.map((t) => t.start),
    [0, 1, 2, 3],
  )
  assert.equal(replaceText(doc, 1, 2, 'word cat'), doc)
  const h = edit(initial(doc.tokens), { type: 'compose', document: next })
  assert.deepEqual(edit(h, { type: 'undo' }).tokens, doc.tokens)
  for (const string of ['', '  ', 'two\nlines', 'x'.repeat(121)])
    assert.throws(() => replaceText(doc, 1, 2, string))
  const single = make('甲', '乙', '丙')
  const later = replaceText(single, 0, 1, '北京')
  assert.deepEqual(
    later.tokens.map((t) => t.text),
    ['北', '京', '丙'],
  )
})
test('copy, cut and paste keep the same source samples when an adjacent cut has a manual handle', () => {
  const doc = make('A', 'B', 'C', 'D')
  doc.tokens[1].deleted = true
  doc.tokens = tuneCut(doc.tokens, 4, 0, 0, 200)
  assert.throws(() => capture(doc, 2, 2), /剪口|audio/)
  assert.throws(() => removeSelection(doc, 2, 2))
  const d = capture(doc, 3, 3)
  assert.throws(() => place(doc, 2, d))
  assert.throws(() => removeSelection(doc, 0, 1))
  const together = capture(doc, 1, 2)
  const rest = removeSelection(doc, 1, 2)
  assert.deepEqual(
    place(rest, 2, together).tokens.map((t) => t.text),
    ['A', 'D', 'B', 'C'],
  )
  assert.deepEqual(
    place(doc, 4, d).tokens.map((t) => t.text),
    ['A', 'B', 'C', 'D', 'D'],
  )
  doc.tokens = tuneCut(doc.tokens, 4, 0, -200, 0)
  assert.throws(() => capture(doc, 0, 0))
  assert.throws(() => place(doc, 1, d))
})
test('a move cannot transfer a trim into different retained speech', () => {
  const doc = make('A', 'B', 'C', 'D')
  doc.tokens[1].deleted = true
  doc.tokens = tuneCut(doc.tokens, 4, 0, 0, 200)
  assert.throws(() => clipMove(doc, 2, 2, 4))
  assert.throws(() => clipMove(doc, 3, 3, 2))
  doc.tokens.forEach((t, i) => {
    t.speaker = 'Voice ' + i
  })
  assert.throws(() => reorderParagraphs(doc, [0, 1, 3, 2]))
  assert.deepEqual(
    clipMove(doc, 1, 2, 4).doc.tokens.map((t) => t.text),
    ['A', 'D', 'B', 'C'],
  )
})
test('raw spelling survives a split even with incompatible unit counts or punctuation', () => {
  for (const [raw, value] of [
    ['text', '测评'],
    ['短', 'a long transcription'],
    ['Hello world', 'Hello,world'],
    ['hello,world', 'hello world'],
    ['旧名', '新名'],
  ]) {
    const corrected = replaceText(make(raw), 0, 0, value)
    const next = applyTiming(corrected, 0, 0, fineTiming(corrected, 0, 0))
    validateArrangement(next, [1])
    assert.equal(textOf(next.tokens, 0, next.tokens.length - 1), value)
    assert.equal(textOf(next.tokens, 0, next.tokens.length - 1, true), raw)
  }
})
const shared = () => {
  const t = replaceText(make('text'), 0, 0, '中文说明')
  return applyTiming(t, 0, 0, fineTiming(t, 0, 0))
}
test('partial corrections and glossary merges keep one copy of a shared spelling', () => {
  const doc = shared()
  const changes = suggestTerms(doc.tokens, [{ from: '文说', to: '短' }])
  assert.equal(changes.length, 1)
  for (const result of [replaceText(doc, 1, 2, '短').tokens, applyTerms(doc.tokens, changes)]) {
    assert.equal(textOf(result, 0, 2), '中短明')
    assert.equal(textOf(result, 0, 2, true), 'text')
    assert.deepEqual(
      result.map((t) => t.originalPart),
      [0, 1, 2],
    )
    assert.equal(result[0], doc.tokens[0])
  }
  assert.deepEqual(
    doc.tokens.map((t) => t.originalPart),
    [0, 1, 2, 3],
  )
})
test('retime any part twice, without changing its neighbors or joining repeated originals', () => {
  const base = shared()
  for (const i of [0, 1, 3]) {
    const changed = replaceText(base, i, i, '再说')
    const next = applyTiming(changed, i, i, fineTiming(changed, i, i))
    assert.equal(textOf(next.tokens, 0, 4, true), 'text')
    assert.deepEqual(
      next.tokens.map((t) => t.originalPart),
      [0, 1, 2, 3, 4],
    )
    validateArrangement(next, [1])
    const copy = place(next, 5, capture(next, 0, 4))
    assert.equal(textOf(copy.tokens, 0, 9, true), 'text text')
  }
  const reduced = removeSelection(base, 1, 2)
  assert.equal(textOf(reduced.tokens, 0, 1, true), 'text')
  const moved = clipMove(base, 1, 2, 4).doc
  assert.equal(textOf(moved.tokens, 0, 3, true), 'text text')
  assert.deepEqual(
    base.tokens.map((t) => t.originalPart),
    [0, 1, 2, 3],
  )
})
test('preserve separate spelling groups or reject an ambiguous merge and oversized expansion', () => {
  let t = replaceText(make('text', 'text'), 0, 0, '甲乙')
  t = replaceText(t, 1, 1, '丙丁')
  const both = applyTiming(t, 0, 1, fineTiming(t, 0, 1))
  assert.equal(textOf(both.tokens, 0, 3, true), 'text text')
  assert.throws(() => replaceText(both, 1, 2, '一'))
  const enlarged = replaceText(replaceText(both, 1, 1, '乙乙'), 2, 2, '丙丙')
  const split = applyTiming(enlarged, 1, 2, fineTiming(enlarged, 1, 2))
  assert.equal(textOf(split.tokens, 0, 5, true), 'text text')
  assert.deepEqual(
    split.tokens.map((t) => t.originalPart),
    [0, 1, 2, 0, 1, 2],
  )
  const long = make(...Array(240).fill('中'))
  long.tokens = long.tokens.map((t, i) => ({ ...t, originalText: 'text', originalPart: i }))
  const edited = replaceText(long, 2, 2, '长长')
  assert.throws(() => applyTiming(edited, 2, 2, fineTiming(edited, 2, 2)))
})
test('a missing native grapheme splitter never creates invisible joiner cuts', () => {
  const original = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')
  try {
    Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true })
    assert.deepEqual(wordUnits('👩‍💻工作🇨🇳'), ['👩‍💻', '工', '作', '🇨🇳'])
  } finally {
    if (original) Object.defineProperty(Intl, 'Segmenter', original)
  }
})
test('direct drag uses the original timeline, stops at locked tails and preserves source order', () => {
  const doc = make('one', 'two', 'three', 'four')
  const result = clipMove(doc, 0, 1, 4)
  assert.equal(result.at, 2)
  assert.deepEqual(
    result.doc.tokens.map((t) => t.text),
    ['three', 'four', 'one', 'two'],
  )
  assert.deepEqual(result.doc.sequence, [
    { asset: 0, start: 2, end: 4 },
    { asset: 0, start: 0, end: 2 },
  ])
  assert.equal(clipMove(doc, 0, 1, 2).doc, doc)
  assert.equal(clipMove(doc, 2, 3, 0).at, 0)
  doc.tokens[3] = { ...doc.tokens[3], protected: true, kind: 'pause', text: '' }
  assert.throws(() => clipMove(doc, 1, 1, 0))
})
test('Korean split before spaces were recorded can be rejoined by hand without the extra space', () => {
  // Such a project does not say whether 가.나 had a space, so the spelling rule adds one.
  const old = make('가.', '나')
  assert.equal(textOf(old.tokens, 0, 1), '가. 나')
  const fixed = replaceText(old, 0, 1, '가.나')
  assert.equal(textOf(fixed.tokens, 0, fixed.tokens.length - 1), '가.나')
  assert.equal(fixed.tokens[0].end, old.tokens[1].end)
  // New splits remember it.
  const now = make('가.나')
  const split = applyTiming(now, 0, 0, fineTiming(now, 0, 0))
  assert.equal(textOf(split.tokens, 0, split.tokens.length - 1), '가.나')
})
