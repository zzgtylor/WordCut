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
