import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, initial, edit } from '../src/edl'
import { localRetakes, roughItems, roughAction, refreshSelection, selectRows } from '../src/rough'
import { evalCases } from '../src/eval'
import { plan } from '../src/sdk'
const words = (parts: string[]) =>
  parts.map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.26, speaker: 'A' }))
const timed = (parts: string[]) => tokenize(words(parts), parts.length * 0.4)
const spans = (parts: string[]) => localRetakes(timed(parts)).map((r) => [r.start, r.end, !!r.reviewFirst])
test('a paraphrase offers just a self-repair cue, preserving the earlier facts, across token boundaries', () => {
  for (const cue of [
    ['等一下，', '让我', '重说', '一次。'],
    ['等等，讓我重新說一遍。'],
    ['不对，', '我', '重', '来', '一', '遍。'],
    ['抱歉，', '我重新录一次。'],
  ]) {
    const parts = ['上周三，', ...cue, '换个角度看。']
    assert.deepEqual(spans(parts), [[1, cue.length, true]])
    assert.equal(
      plan({
        version: 1,
        locale: 'zh',
        sources: [{ name: 'a.wav', words: words(parts), duration: parts.length * 0.4 }],
      }).suggestions[0].reviewFirst,
      true,
    )
  }
})
test('a short isolated repeated subject at a sentence boundary is review-only', () => {
  for (const p of [
    ['我', '我', '去过。'],
    ['你', '你', '先走。'],
    ['结束。', '我', '我', '明白。'],
    ['I', 'I', 'think so.'],
  ]) {
    assert.deepEqual(spans(p), [[p.length - 2, p.length - 2, true]])
  }
})
test('emphasis, quotation, negation, lost context and mixed-timestamp facts are never proposed', () => {
  for (const p of [
    ['下午两点，', '我再说一遍。', '今天不上课。'],
    ['我说的是', '“等等，', '让我重新说一遍。”', '她走了。'],
    ['场景一。', '等一下，让我重新说一遍？', '好。'],
    ['他们说，', '等等，让我重新说一遍。', '继续。'],
    ['我没有', '等等，让我重新说一遍。', '走。'],
    ['星期二，等等，让我重新说一遍。', '明早来。'],
    ['上周，', '等等，让我重新说一遍。'],
    ['先来。', '等等，让我重说一次，星期三。', '然后呢。'],
    ['我', '我'],
    ['我！', '我', '走。'],
    ['我', '我', '我', '走。'],
    ['我', '我，', '不行。'],
    ['不', '不', '不行。'],
    ['真的', '真的', '好吃。'],
    ['你', '你', '你呢？'],
    ['她说', '我', '我', '去过。'],
    ['他', '他', '！'],
    ['我', '我', '？'],
    ['我', '我', '！'],
    ['“我', '我', '走。”'],
  ])
    assert.deepEqual(spans(p), [], p.join('|'))
  for (const p of [
    ['我', '我', '觉得。'],
    ['那时，', '等等，', '让我重新说一遍。', '天亮了。'],
  ]) {
    for (const patch of [
      { deleted: true },
      { speaker: 'B' },
      { protected: true },
      { breakBefore: true },
      { mediaOnly: true },
      { keep: 0.1 },
    ]) {
      const t = timed(p)
      Object.assign(t[1], patch)
      assert.deepEqual(localRetakes(t), [])
    }
    const t = timed(p)
    t[1].start += 1
    t[1].end += 1
    assert.deepEqual(localRetakes(t), [])
  }
})
test('bulk actions and wider model proposals cannot silently remove facts or both copies', () => {
  const tokens = evalCases.zh.tokens
  const rows = roughItems(
    tokens,
    [
      { start: 6, end: 17, reason: 'too broad' },
      { start: 29, end: 30, reason: 'both' },
    ],
    { threshold: Infinity, fillers: [] },
  )
  assert.deepEqual(
    rows.map((r) => [r.start, r.end, r.reviewFirst]),
    [
      [13, 17, true],
      [30, 30, true],
    ],
  )
  const before = initial(tokens)
  assert.equal(selectRows(new Set(), rows, true).size, 0)
  assert.equal(refreshSelection([], new Set(), rows).size, 0)
  assert.equal(edit(before, roughAction(rows)), before)
  const one = selectRows(new Set(), [rows[0]], true, true)
  const partial = edit(before, roughAction(rows, 0.3, { confirmedRepeats: [...one] }))
  assert.deepEqual(
    partial.tokens.flatMap((t, i) => (t.deleted ? [i] : [])),
    [13, 14, 15, 16, 17],
  )
  assert.deepEqual(edit(partial, { type: 'undo' }).tokens, before.tokens)
})

test('spoken correction cues survive alternate Chinese segmentation and brief pauses', () => {
  for (const cue of [
    ['我说错了，我重来一遍。'],
    ['我', '說錯了，', '讓我', '重新說一下。'],
    ['我刚才说错了。', '重录一次。'],
    ['抱歉，', '我', '重新讲一遍。'],
    ['不对，重来。'],
    ['等一下，', '让我', '重说一遍。'],
  ]) {
    const parts = ['车票是周二，', ...cue, '明早出发。']
    assert.deepEqual(spans(parts), [[1, cue.length, true]], cue.join('|'))
  }
  const raw = words(['车票是周二，', '我说错了，', '重来一遍。', '明早出发。'])
  for (const [i, w] of raw.entries()) {
    w.start = i * 0.77
    w.end = w.start + 0.26
  }
  const ts = tokenize(raw, 2.61)
  assert.equal(ts.length, 7)
  const found = localRetakes(ts)
  assert.deepEqual(
    found.map((r) => [r.start, r.end, r.reviewFirst]),
    [[2, 4, true]],
  )
  for (const idx of [1, 3, 5]) {
    for (const attrs of [
      { reviewBefore: true },
      { audible: true },
      { deleted: true },
      { keep: 0.25 },
      { breakBefore: true },
      { protected: true },
      { mediaOnly: true },
      { speaker: 'B' },
    ]) {
      const unsafe = ts.map((t, i) => (i === idx ? { ...t, ...attrs } : t))
      assert.deepEqual(localRetakes(unsafe), [], JSON.stringify({ idx, attrs }))
    }
  }
  const late = ts.map((t, i) => (i > 4 ? { ...t, start: t.start + 1, end: t.end + 1 } : t))
  assert.deepEqual(localRetakes(late), [])
})

test('a restarted subject can share its timestamp with a verb, keeping the complete word intact', () => {
  for (const t of [
    ['我', '我觉得今天可以。'],
    ['我，', '我想先试试。'],
    ['结束。', '他', '他准备好了。'],
    ['我', '我認為這樣可以。'],
  ]) {
    assert.deepEqual(spans(t), [[t.length - 2, t.length - 2, true]])
    const rows = roughItems(timed(t))
    assert.equal(selectRows(new Set(), rows, true).size, 0)
  }
  for (const t of [
    ['我我觉得可以。'],
    ['我', '我们出发。'],
    ['我', '我不想去。'],
    ['我', '我想？'],
    ['她说，', '我', '我觉得可以。'],
    ['她', '她们先走。'],
    ['我！', '我想喝茶。'],
    ['他问，', '我说错了，我重来一遍？', '听众点头。'],
    ['他没有', '我说错了，重来一遍。', '行了。'],
    ['我', '我想', '我想要。'],
    ['不对，', '重来一次。', '我觉得可以。'],
  ])
    assert.deepEqual(spans(t), [], t.join('|'))
})

test('a split preceding quotation or negation cannot expose the tail of a blocked cue', () => {
  for (const left of [['她', '说，'], ['比如'], ['他', '没', '有'], ['请', '不', '要'], ['对方说，']]) {
    for (const cue of [
      ['我', '说错了，', '我重来一次。'],
      ['等一下，', '让我重说一遍。'],
    ]) {
      assert.deepEqual(spans([...left, ...cue, '明早再来。']), [], left.join('|') + cue.join('|'))
    }
  }
})

test('matching openings with different facts remain opt-in even after a broader proposal', () => {
  for (const input of [
    ['我们明天去北京，', '等等，我重说一遍。', '我们明天去。'],
    ['请大家明天', '不要来。', '等等，我重说一遍。', '请大家明天', '准时来。'],
    ['活動定在週五，', '我重新說一次。', '活動定在週六。'],
  ]) {
    const tokens = timed(input)
    const original = initial(tokens)
    const items = roughItems(tokens, [{ start: 0, end: input.length - 2, reason: 'broad' }])
    assert.equal(items.length, 1)
    assert.equal(items[0].reviewFirst, true)
    assert.equal(items[0].end, input.length === 5 ? 2 : 1)
    assert.equal(selectRows(new Set(), items, true).size, 0)
    assert.equal(edit(original, roughAction(items)), original)
    const accepted = edit(original, roughAction(items, 0.3, { confirmedRepeats: [items[0].id] }))
    assert.ok(accepted.tokens[0].deleted)
    assert.ok(!accepted.tokens.at(-1)!.deleted)
    assert.deepEqual(edit(accepted, { type: 'undo' }).tokens, tokens)
  }
  assert.deepEqual(spans(['火车是周一，', '等等，', '我重说。', '改成周二。']), [[1, 2, true]])
  assert.deepEqual(spans(['火车是周一，', '等等，', '我重说', '一遍。', '改成周二。']), [[1, 3, true]])
})

test('unlabelled audio between two similar clauses blocks automatic retake matching', () => {
  const tokens = tokenize(
    [
      { text: '再见朋友们，', speaker: 'A', start: 0, end: 1 },
      { text: '再见朋友们。', speaker: 'A', start: 1.56, end: 2.55 },
    ],
    2.55,
  )
  assert.equal(localRetakes(tokens).length, 1)
  for (const flag of [{ audible: true }, { reviewBefore: true }])
    assert.deepEqual(localRetakes([tokens[0], { ...tokens[1], ...flag }, tokens[2]]), [])
})
