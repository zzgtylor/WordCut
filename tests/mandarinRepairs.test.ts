import test from 'node:test'
import assert from 'node:assert/strict'
import { initial, tokenize, edit } from '../src/edl'
import { filterModelRetakes, roughItems, roughAction, selectRows } from '../src/rough'
import { alignmentHints } from '../src/mandarinRepairs'

const timed = (parts: string[]) =>
  tokenize(
    parts.map((text, i) => ({ start: i * 0.3, end: i * 0.3 + 0.25, speaker: 'A', text })),
    parts.length * 0.3,
  )
const proposals = (list: ReturnType<typeof timed>) =>
  roughItems(list, [], { moreChinese: true, fillers: [] }).filter((r) => r.kind === 'repeat')
test('a change of fact is listen-first and the replacement cannot be removed with it', () => {
  for (const [input, output] of [
    ['价格是|三百，|说错了，|是|三十。', '价格是三十。'],
    ['价格是|三百，|我说错了，|应该是|三十。', '价格是三十。'],
    ['我们|下周三|上线，|不对，|是|下周五|上线。', '我们下周五上线。'],
    ['我們|下週三|上線，|不對，|是|下週五|上線。', '我們下週五上線。'],
    ['费用是|300元，|说错了，|是|30元。', '费用是30元。'],
    ['今天|开始|录音。|刚刚|那段|不要，|重来。|大家好。', '今天开始录音。大家好。'],
    [
      '这期|我们讲|理财，|算了，|这段|掐掉，|从头|来。|这期|我们聊|储蓄。',
      '这期我们讲理财，这期我们聊储蓄。',
    ],
    ['我先试一下。|这段剪掉从头说。|大家好。', '我先试一下。大家好。'],
  ]) {
    for (const parts of [
      input.split('|'),
      input.split('|').flatMap((t) => t.match(/[\p{L}\p{N}][，。]?/gu)!),
    ]) {
      const list = timed(parts)
      const rows = proposals(list)
      assert.equal(rows.length, 1, parts.join('|'))
      const r = rows[0]
      assert.equal(r.reviewFirst, true)
      assert.equal(selectRows(new Set(), rows, true).size, 0)
      const before = initial(list)
      assert.equal(edit(before, roughAction(rows)), before)
      const after = edit(before, roughAction(rows, 0.3, { confirmedRepeats: [r.id] }))
      assert.equal(
        after.tokens
          .filter((t) => !t.deleted)
          .map((t) => t.text)
          .join(''),
        output,
        parts.join('|'),
      )
      assert.deepEqual(edit(after, { type: 'undo' }).tokens, list)
      assert.equal(
        filterModelRetakes(list, [{ start: r.start, end: r.end + 1, reason: 'everything' }]).length,
        0,
      )
    }
  }
})
test('quoted instructions, negation, protected speech and uncertain substitutes stay untouched', () => {
  for (const s of [
    '他说，|这段|掐掉|重来。|大家好。',
    '别把|这段|掐掉|重来。|大家好。',
    '价格是|三百，|不对，|是|三十|吗？',
    '他|说|价格是|三百，|不对，|是|三十。',
    '不能把|这段|剪掉|重来。|继续。',
    '请不要|这段|剪掉|重来。|大家好。',
    '先说|“这段剪掉重来。”|继续。',
    '价格是|三百，|不对，|是|三百。',
    '价格是|三百，|不对，|是|三十吗？',
    '他说|三百，|不对，|是|三十。',
    '今天|三百，|不对，|是|三点。',
    '价格是|三百，|我说错了。|再见。',
    '时间|周三|开会，|不对，|是|周五|下班。',
  ]) {
    assert.deepEqual(proposals(timed(s.split('|'))), [], s)
  }
  for (const change of [
    { protected: true },
    { speaker: 'B' },
    { reviewBefore: true },
    { breakBefore: true },
    { deleted: true },
  ]) {
    const list = timed(['现在。', '这段', '剪掉', '重来。', '继续。'])
    Object.assign(list[2], change)
    assert.deepEqual(proposals(list), [])
  }
})
test('both facts and the cue stay reserved until a combined label is split', () => {
  for (const [text, at] of [
    ['价格是|三百|说错了，|是三十。|我们走吧。', 3],
    ['我们|下周三|上线，|不对，|是下周五|上线。|还有消息。', 4],
    ['费用是三百，|说错了，|是|三十。', 0],
  ] as const) {
    const list = timed(text.split('|'))
    assert.ok(alignmentHints(list).includes(at))
    assert.deepEqual(proposals(list), [])
    for (let i = at === 0 ? 0 : 1; i <= (at || 3); i++)
      assert.deepEqual(filterModelRetakes(list, [{ start: i, end: i, reason: 'model' }]), [], text)
  }
})
test('multiple repairs in one uninterrupted passage stay in order', () => {
  const list = timed([
    '费用是',
    '三百，',
    '说错了，',
    '是',
    '三十。',
    '试音。',
    '这段掐掉重来。',
    '大家好。',
  ])
  assert.deepEqual(
    proposals(list).map((r) => [r.start, r.end]),
    [
      [1, 3],
      [6, 6],
    ],
  )
})
test('merged timestamps can be surfaced for alignment but never deleted as a whole by the model', () => {
  for (const phrase of ['明天明天', '我们决定我们决定明天发布。', '价格是三百，说错了，是三十。']) {
    const list = timed(['听，', phrase, '继续。'])
    assert.deepEqual(alignmentHints(list), [1])
    assert.deepEqual(proposals(list), [])
    assert.deepEqual(filterModelRetakes(list, [{ start: 1, end: 1, reason: 'repeat' }]), [])
  }
  for (const phrase of ['看看', '妈妈', '非常非常', '谢谢谢谢', '不行不行', '明天'])
    assert.deepEqual(alignmentHints(timed([phrase])), [])
})
