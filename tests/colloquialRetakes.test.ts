import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, edit, initial } from '../src/edl'
import { roughItems, selectRows, otherTake, roughAction } from '../src/rough'
function timed(parts: string[]) {
  return tokenize(
    parts.map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.36, speaker: 'A' })),
    parts.length * 0.4,
  )
}
test('spoken Mandarin restart cues survive joined, split and traditional spelling and always require listening', () => {
  for (const cue of [
    ['卡一下，', '我重说一遍。'],
    ['说岔了，咱们重新录一次。'],
    ['打住，', '我', '从头讲一遍。'],
    ['剛才念錯了，', '我重新說一次。'],
    ['停一下，', '我重新录一遍。'],
    ['等', '等，', '我重新说一遍。'],
  ]) {
    const tokens = timed(['今天我们介绍一下', 'ChatGPT，', ...cue, '今天我们介绍一下', 'Claude。'])
    const rows = roughItems(tokens, [])
    const row = rows.find((r) => r.start === 2 && r.end === 1 + cue.length)
    assert.ok(row?.reviewFirst, cue.join(''))
    assert.equal(selectRows(new Set(), rows, true).has(row.id), false)
    assert.equal(row.restartScope, true)
    const prior = otherTake(row)!
    assert.deepEqual([prior.start, prior.end], [0, 1 + cue.length])
    const original = initial(tokens)
    assert.equal(edit(original, roughAction([prior])), original)
    const edited = edit(original, roughAction([prior], 0.3, { confirmedRepeats: [prior.id] }))
    assert.deepEqual(
      edited.tokens.filter((t) => !t.deleted).map((t) => t.text),
      ['今天我们介绍一下', 'Claude。'],
    )
    assert.deepEqual(edit(edited, { type: 'undo' }).tokens, tokens)
  }
})
test('never expand to an earlier fact, protected voice, other speaker or different sentence', () => {
  for (const before of [
    '我们约在星期五，',
    '今天我们不要说，',
    '今天我们买了500件，',
    '他说，',
    '这个项目，',
  ]) {
    const tokens = timed([before, '停一下，我重新录一遍。', '今天我们介绍一下Claude。'])
    assert.ok(!roughItems(tokens, []).some((row) => row.restartScope))
  }
  for (const patch of [
    { speaker: 'B' },
    { protected: true },
    { breakBefore: true },
    { reviewBefore: true },
    { deleted: true },
  ]) {
    const tokens = timed([
      '今天我们来讲',
      '这个问题，',
      '卡一下，我重说一遍。',
      '今天我们来讲',
      '另一个问题。',
    ])
    Object.assign(tokens[1], patch)
    assert.equal(
      roughItems(tokens, []).some((r) => r.restartScope),
      false,
    )
  }
  for (const bad of [
    ['他说，', '停一下，我重新录一遍。', '走吧。'],
    ['你好，', '“打住，我重新录一遍。”', '然后呢。'],
    ['我知道，', '停一下。', '那是个好问题。'],
  ]) {
    assert.equal(
      roughItems(timed(bad), []).some((r) => r.kind === 'repeat'),
      false,
    )
  }
})
test('matching prefixes never justify discarding a spoken count, quantity or a price', () => {
  for (const text of [
    '五百件',
    '十公斤',
    '五萬',
    '三个人',
    '二十美元',
    '第一',
    '三千块钱',
    '一个名额',
    '一瓶水',
    '第一个问题',
    '第六章',
    'twenty people',
    '500件',
    '不能跳过',
  ]) {
    const tokens = timed([
      '今天我们介绍一下',
      text + '，',
      '停一下，我重新录一遍。',
      '今天我们介绍一下',
      '另一个内容。',
    ])
    assert.equal(
      roughItems(tokens, []).some((r) => r.restartScope),
      false,
      text,
    )
  }
})
test('a matched opening cannot cut a separate sentence in the same timing token', () => {
  for (const boundary of ['。', '．', '；', '.', ';', '!', '？', '！', '…', '⋯', '｡', '。 ']) {
    const tokens = timed([
      '今天我们介绍一下苹果' + boundary + '接着聊别的话题，',
      '卡一下，我重说一遍。',
      '今天我们介绍一下香蕉。',
    ])
    assert.equal(
      roughItems(tokens, []).some((r) => r.restartScope),
      false,
      boundary,
    )
  }
})
