import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, initial, edit, type Token } from '../src/edl'
import { roughItems, selectRows, otherTake, roughAction } from '../src/rough'

function timed(parts: string[]) {
  return tokenize(
    parts.map((text, i) => ({ text, start: i * 0.3, end: i * 0.3 + 0.25, speaker: 'A' })),
    parts.length * 0.3,
  )
}
const options = { moreChinese: true, fillers: [] }
const extra = (tokens: Token[]) => roughItems(tokens, [], options).filter((r) => 'supplemental' in r)

test('an optional pass locates two whole takes at distinct timestamps and needs individual consent', () => {
  for (const [parts, a, b, c] of [
    [['是', '是', '这张照片。'], 0, 0, 1],
    [['本来', '打算', '本来打算', '下周去。'], 0, 1, 2],
    [['这个周末，', '我想去', '我', '想去', '北京。'], 1, 1, 3],
    [['今天', '我', '打', '算', '我', '打', '算', '录一集。'], 1, 3, 6],
    [['后来', '發現', '發現', '這條路。'], 1, 1, 2],
    [['出发前', '有', '有', '几件事。'], 1, 1, 2],
  ] as [string[], number, number, number][]) {
    const tokens = timed(parts)
    const more = extra(tokens)
    assert.equal(more.length, 1, parts.join('|'))
    const [row] = more
    assert.equal(row.kind, 'repeat')
    assert.equal(row.reviewFirst, true)
    assert.deepEqual([row.start, row.end], [a, b])
    assert.deepEqual(row.alternate, { start: b + 1, end: c })
    const alternate = otherTake(row)!
    assert.deepEqual(otherTake(alternate), row)
    assert.equal(selectRows(new Set(), more, true).size, 0)
    for (const chosen of [row, alternate]) {
      const before = initial(tokens)
      assert.deepEqual(edit(before, roughAction([chosen])), before)
      const after = edit(before, roughAction([chosen], 0.3, { confirmedRepeats: [chosen.id] }))
      assert.deepEqual(
        after.tokens.map((t) => !!t.deleted),
        tokens.map((_, i) => i >= chosen.start && i <= chosen.end),
      )
      assert.deepEqual(edit(after, { type: 'undo' }).tokens, tokens)
    }
    assert.deepEqual(roughItems(tokens), [])
  }
})

test('short repeat search skips emphasis, conventional reduplication, unsafe context and partial timestamps', () => {
  for (const parts of [
    ['好', '好', '休息。'],
    ['慢', '慢', '说。'],
    ['看', '看', '这里。'],
    ['妈', '妈', '回来了。'],
    ['姐姐', '姐姐', '快看。'],
    ['非常', '非常', '好。'],
    ['谢谢', '谢谢', '各位。'],
    ['小心', '小心', '脚下。'],
    ['没有', '没有', '这回事。'],
    ['我只要', '三十', '三十', '就可以。'],
    ['发言人说，', '下次', '下次', '直接去。'],
    ['上次', '我想去', '我想去', '吗？'],
    ['请告诉', '我', '我', '哪里错了。'],
    ['给', '他', '他', '才能用。'],
    ['他讲“', '下次', '下次', '直接去。”'],
    ['下次', '下次', '别去了。'],
    ['我想去', '我想去', '我想去', '南京。'],
    ['我', '想去', '我想去南京。'],
    ['他想', '他想'],
    ['这次', '这次！', '就去。'],
    ['有', '有', '！'],
    ['真好', '真好', '啊！'],
  ])
    assert.deepEqual(extra(timed(parts)), [], parts.join('|'))
})

test('extra pairs never cross protected, edited, overlapping or unrelated timestamps', () => {
  for (const patch of [
    { speaker: 'B' },
    { breakBefore: true },
    { deleted: true },
    { protected: true },
    { mediaOnly: true },
    { keep: 0.2 },
    { kind: 'pause' as const },
    { start: 0.1 },
    { start: 1.2, end: 1.45 },
    { end: 0.3 },
  ]) {
    const t = timed(['我要去', '我要去', '看看。'])
    Object.assign(t[1], patch)
    assert.deepEqual(extra(t), [], JSON.stringify(patch))
  }
})

test('normal proposals, filler edits and protected copies take priority over the extra scan', () => {
  const tokens = timed(['呃', '原来', '原来', '这里。', '我们', '我们', '出发。'])
  const normal = roughItems(tokens)
  assert.ok(normal.some((r) => r.kind === 'filler'))
  assert.ok(normal.some((r) => r.reviewFirst))
  const all = roughItems(tokens, [], { ...options, fillers: ['呃'] })
  assert.deepEqual(
    all.filter((r) => !('supplemental' in r)),
    normal,
  )
  assert.deepEqual(
    extra(tokens).map((r) => r.start),
    [1],
  )
  for (const i of [1, 2]) {
    const hits = roughItems(tokens, [{ start: i, end: i, reason: 'candidate' }], options)
    assert.ok(hits.some((r) => r.start === i))
    assert.ok(!hits.some((r) => 'supplemental' in r))
  }
  assert.deepEqual(extra(timed(['我', '我', '知道。'])), [])
})
