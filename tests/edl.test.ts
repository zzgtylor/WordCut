import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  needsSpace,
  tokenize,
  initial,
  edit,
  buildPlan,
  sourceAt,
  editedAt,
  transcript,
  fmt,
  defaultFillers,
  fillerWords,
} from '../src/edl'
import { projectData, openDocument, type Track } from '../src/project'
import { alignedWords, windows } from '../src/localAsrAudio'
const words = [
  { text: '甲', start: 0.1, end: 1, speaker: 'A' },
  { text: '乙', start: 1.4, end: 2, speaker: 'A' },
  { text: '丙', start: 3, end: 4, speaker: 'B' },
]
const tokens = tokenize(words, 4.2)
const toggle = (...indices: number[]) => ({ type: 'toggle' as const, indices })
test('a gap of 400ms is not a pause, 401ms is', () => {
  assert.equal(tokens.length, 4)
  assert.equal(tokens[2].kind, 'pause')
  assert.equal(tokenize([{ ...words[0], start: 0.401 }], 1).length, 2)
})
test('mixed selections, undo/redo, branching edits', () => {
  const a = edit(initial(tokens), toggle(2))
  const b = edit(a, toggle(1, 2))
  assert.deepEqual(
    b.undo.map((p) => p.indices),
    [[2], [1]],
  )
  const u = edit(b, { type: 'undo' })
  assert.deepEqual(u.tokens, a.tokens)
  assert.deepEqual(edit(u, { type: 'redo' }), b)
  assert.deepEqual(edit(u, toggle(2)).tokens, tokens)
  assert.equal(edit(u, toggle(0)).redo.length, 0)
  assert.equal(transcript(b.tokens), 'A　甲\n\nB　丙')
})
test('coalesce adjacent cuts, closed-open seek boundaries', () => {
  const p = buildPlan(edit(initial(tokens), toggle(1, 2)).tokens, 4.2)
  assert.deepEqual(p.cuts, [{ start: 1.4, end: 2.97 }])
  assert.equal(sourceAt(p, 1.4), 2.97)
  assert.equal(editedAt(p, 2.5), 1.4)
  assert.ok(Math.abs(p.total - 2.63) < 1e-7)
  assert.equal(buildPlan(edit(initial(tokens), toggle(0, 1, 2, 3)).tokens, 4.2).total, 0)
})
test('all deletion masks partition source and map playback time reversibly', () => {
  for (let m = 0; m < 16; m++) {
    const p = buildPlan(
      tokens.map((t, i) => ({ ...t, deleted: !!((m >> i) & 1) })),
      4.2,
    )
    assert.ok(Math.abs(p.total + p.cuts.reduce((s, c) => s + c.end - c.start, 0) - 4.2) < 1e-7)
    for (let t = 0; t < p.total; t += 0.01) assert.ok(Math.abs(editedAt(p, sourceAt(p, t)) - t) < 1e-7)
  }
})
test('Studio still attaches untimed punctuation to the preceding word without inventing speech', () => {
  const track = { name: 'test.wav', title: 'test', hash: 'abc', duration: 2 }
  const first = { text: '你好', start: 0, end: 1 }
  const mark = { text: '，', start: 1, end: 1 }
  const last = { text: '世界', start: 1, end: 2 }
  const open = (rows: unknown[]) => openDocument(rows, track).tokens
  const result = open([
    first,
    mark,
    last,
    { text: '⋯', start: 2, end: 2 },
    { text: '！', start: 2, end: 2 },
  ])
  assert.deepEqual(
    result.map((t) => [t.text, t.start, t.end]),
    [
      ['你好，', 0, 1],
      ['世界⋯！', 1, 2],
    ],
  )
  assert.equal(first.text, '你好')
  assert.throws(() => open([mark, last]), /1/)
  assert.throws(() => open([first, { ...mark, start: 1.1, end: 1 }]), /2/)
  assert.throws(() => open([first, { ...mark, start: 2.01, end: 2.01 }]), /2/)
  assert.throws(() => open([first, { ...mark, text: '?no' }]), /2/)
})
test('reject an imported word that would silently disappear at zero duration or past EOF', () => {
  const track = { name: 'test.wav', title: 'test', hash: 'abc', duration: 2 }
  const a = { text: 'hello', start: 0, end: 0.5 }
  for (const b of [
    { text: 'world', start: 1, end: 1 },
    { text: 'world', start: 2, end: 2.1 },
    { text: 'world', start: 2.1, end: 2.2 },
    { text: '  ', start: 1, end: 1.5 },
    { text: 'word', start: null, end: 1.5 },
    { text: 'word', start: 1, end: '1.5' },
  ]) {
    assert.throws(() => openDocument([a, b], track), /2/)
  }
  const ok = openDocument([a, { text: 'world', start: 1.95, end: 2.1 }], track)
  assert.deepEqual(
    ok.tokens.filter((t) => t.kind === 'word').map((t) => [t.text, t.end]),
    [
      ['hello', 0.5],
      ['world', 2],
    ],
  )
})
test('EDL roundtrip, fingerprint mismatch and unsafe imports', () => {
  const track = { name: 'test.wav', duration: 4.2, title: 'test', hash: 'abc' } as Track
  const state = edit(initial(tokens), toggle(0, 2))
  const doc = JSON.parse(projectData(track, state.tokens))
  assert.deepEqual(openDocument(doc, track).tokens, state.tokens)
  assert.throws(() => openDocument(doc, { ...track, hash: 'b' }))
  assert.throws(() => openDocument([...words].reverse(), track))
  assert.throws(() => openDocument([{}], track))
  assert.throws(() => openDocument({ format: 'wordcut-edl' }, track))
  assert.equal(fmt(3601.55, true), '01:00:01.5')
})

test('deleting a word protects 30ms of available lead-in, without resurrecting speech', () => {
  const partial = buildPlan(edit(initial(tokens), toggle(0)).tokens, 4.2)
  assert.ok(Math.abs(partial.clips[0].start - 1.37) < 1e-7)
  const close = tokenize([words[0], { ...words[1], start: 1.013 }], 2)
  const touching = tokenize([words[0], { ...words[1], start: 1 }], 2)
  for (const t of [close, touching])
    assert.equal(buildPlan(edit(initial(t), toggle(0)).tokens, 2).clips[0].start, 1)
})

test('shortening preserves room tone at both edges, follows undo/redo and resets', () => {
  const a = edit(initial(tokens), { type: 'shorten', indices: [0, 2, 2], keep: 0.3 })
  assert.equal(a.tokens[2].keep, 0.3)
  assert.equal(a.tokens[2].deleted, false)
  assert.equal(a.tokens[0].keep, undefined)
  const plan = buildPlan(a.tokens, 4.2)
  assert.deepEqual(plan.cuts, [{ start: 2.15, end: 2.85 }])
  assert.ok(Math.abs(editedAt(plan, 3) - 2.3) < 1e-8)
  assert.ok(Math.abs(plan.total - 3.5) < 1e-8)
  const b = edit(a, { type: 'shorten', indices: [2], keep: 0.25 })
  assert.equal(edit(b, { type: 'undo' }).tokens[2].keep, 0.3)
  assert.equal(edit(b, { type: 'shorten', indices: [2], keep: 0 }).tokens[2].keep, undefined)
  assert.deepEqual(edit(a, { type: 'undo' }).tokens, tokens)
  assert.deepEqual(edit(edit(a, { type: 'undo' }), { type: 'redo' }), a)
  const track = { name: 'test.wav', duration: 4.2, title: 'test', hash: 'abc' } as Track
  assert.deepEqual(openDocument(JSON.parse(projectData(track, b.tokens)), track).tokens, b.tokens)
})

test('long unmatched tails are always protected, even after suspicious re-import', () => {
  assert.ok(!tokenize([words[0]], 121).at(-1)?.protected)
  const t = tokenize([words[0]], 121.001)
  assert.equal(t[1].protected, true)
  assert.deepEqual(edit(initial(t), toggle(1)), initial(t))
  assert.deepEqual(edit(initial(t), { type: 'shorten', indices: [1], keep: 0.3 }), initial(t))
  const dangerous = t.map((x) => ({ ...x, deleted: true }))
  const plan = buildPlan(dangerous, 121.001)
  assert.deepEqual(plan.clips, [{ start: 1, end: 121.001, offset: 0 }])
  const track = { name: 'test.wav', duration: 121.001, title: 'test', hash: 'abc' } as Track
  const doc = JSON.parse(projectData(track, dangerous))
  delete doc.tokens[1].protected
  doc.tokens[1].keep = 0.28
  assert.deepEqual(openDocument(doc, track).tokens[1], t[1])
})

test('speaker rename is transactional and reversible even after merging two names', () => {
  const a = edit(initial(tokens), { type: 'rename', from: 'A', to: 'B' })
  assert.ok(a.tokens.every((t) => t.speaker === 'B'))
  assert.deepEqual(edit(a, { type: 'undo' }).tokens, tokens)
  assert.ok(transcript(a.tokens).startsWith('B'))
})

test('common linking words and Cantonese negation are opt-in', () => {
  for (const t of ['呃', '额', '嗯', 'um', 'uh']) assert.ok(defaultFillers.includes(t))
  for (const t of ['那个', '然后', '就是', '唔']) {
    assert.ok(!defaultFillers.includes(t))
    assert.ok(fillerWords.includes(t))
  }
})

test('Korean words are separated, while Chinese, Japanese and counted units are not', () => {
  assert.equal(needsSpace('저는', '학교에'), true)
  assert.equal(needsSpace('갑니다.', '날씨가'), true)
  assert.equal(needsSpace('저는', 'AI'), true)
  assert.equal(needsSpace('3', '개'), false)
  assert.equal(needsSpace('你好。', '世界'), false)
  assert.equal(needsSpace('私は', '学生'), false)
})

test('sub-threshold head and tail review gaps become review pauses, survive deletion and V2 reopen, and alignedWords keeps reviewAfter', () => {
  for (const gap of [0.2, 0.3, 0.4]) {
    const duration = 1.8 + gap
    const [win] = windows(0, duration)
    const headWords = alignedWords(
      [
        { text: 'stop', timestamp: [gap, 0.8 + gap], reviewBefore: true },
        { text: 'here', timestamp: [0.8 + gap, duration] },
      ],
      win,
      'A',
    )
    assert.equal(headWords[0].reviewBefore, true)
    const headTokens = tokenize(headWords, duration)
    assert.equal(headTokens[0].kind, 'pause')
    assert.equal(headTokens[0].start, 0)
    assert.ok(Math.abs(headTokens[0].end - gap) < 1e-7)
    assert.equal(headTokens[0].reviewBefore, true)
    const headDeleted = edit(initial(headTokens), toggle(1)).tokens
    const headPlan = buildPlan(headDeleted, duration)
    assert.equal(headPlan.cuts.length, 1)
    assert.ok(Math.abs(headPlan.cuts[0].start - gap) < 1e-7)
    assert.ok(Math.abs(headPlan.cuts[0].end - (0.8 + gap)) < 1e-7)
    const headTrack = { name: 'h.wav', duration, title: 'h', hash: 'a'.repeat(64) } as Track
    const headReopened = openDocument(JSON.parse(projectData(headTrack, headDeleted)), headTrack)
    assert.deepEqual(buildPlan(headReopened.tokens, duration).cuts, headPlan.cuts)

    const tailWords = alignedWords(
      [
        { text: 'keep', timestamp: [0, 1] },
        { text: 'stop', timestamp: [1, 1.8], reviewAfter: true },
      ],
      win,
      'A',
    )
    assert.equal(tailWords[1].reviewAfter, true)
    const tailTokens = tokenize(tailWords, duration)
    const tailPause = tailTokens.at(-1)!
    assert.equal(tailPause.kind, 'pause')
    assert.equal(tailPause.start, 1.8)
    assert.ok(Math.abs(tailPause.end - duration) < 1e-7)
    assert.equal(tailPause.reviewBefore, true)
    const tailDeleted = edit(initial(tailTokens), toggle(1)).tokens
    const tailPlan = buildPlan(tailDeleted, duration)
    assert.deepEqual(tailPlan.cuts, [{ start: 1, end: 1.8 }])
    const tailTrack = { name: 't.wav', duration, title: 't', hash: 'b'.repeat(64) } as Track
    const tailReopened = openDocument(JSON.parse(projectData(tailTrack, tailDeleted)), tailTrack)
    assert.deepEqual(buildPlan(tailReopened.tokens, duration).cuts, tailPlan.cuts)
  }

  const plain = tokenize(
    [
      { text: 'one', start: 0.2, end: 1, speaker: 'A' },
      { text: 'two', start: 1, end: 1.8, speaker: 'A' },
    ],
    2,
  )
  assert.deepEqual(
    plain.map((t) => t.kind),
    ['word', 'word'],
  )
})
