import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, initial, edit } from '../src/edl'
import {
  filterModelRetakes,
  otherTake,
  localRetakes,
  roughItems,
  roughAction,
  refreshSelection,
  selectRows,
} from '../src/rough'
import { evalCases } from '../src/eval'
import { plan } from '../src/sdk'
const words = (parts: string[]) =>
  parts.map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.26, speaker: 'A' }))
const timed = (parts: string[]) => tokenize(words(parts), parts.length * 0.4)
const spans = (parts: string[]) => localRetakes(timed(parts)).map((r) => [r.start, r.end, !!r.reviewFirst])
test('refresh does not extend one explicit approval to a wider model suggestion', () => {
  const tokens = timed(['开头。', '一', '起', '出发吧。', '后续。'])
  const small = { start: 1, end: 1, reason: 'first' }
  const wide = { start: 1, end: 2, reason: 'wide' }
  const before = roughItems(tokens, [small])
  assert.equal(before[0].reviewFirst, true)
  const selected = selectRows(new Set(), before, true, true)
  assert.equal(selected.size, 1)
  for (const order of [
    [small, wide],
    [wide, small],
  ]) {
    const filtered = filterModelRetakes(tokens, order)
    const updated = roughItems(tokens, filtered)
    assert.equal(updated[0].end, 2)
    assert.equal(updated[0].reviewFirst, true)
    assert.equal(selectRows(new Set(), updated, true).size, 0)
    assert.equal(refreshSelection(before, selected, updated).size, 0)
    const chosen = selectRows(new Set(), updated, true, true)
    const h = initial(tokens)
    assert.equal(edit(h, roughAction(updated, 0.3, { confirmedRepeats: [...selected] })), h)
    assert.deepEqual(
      edit(h, roughAction(updated, 0.3, { confirmedRepeats: [...chosen] }))
        .tokens.filter((t) => t.deleted)
        .map((t) => t.text),
      ['一', '起'],
    )
  }
  const [changed] = roughItems(tokens, [wide])
  const independent = { ...changed, start: 4, end: 4, id: 'repeat-4-4' }
  assert.deepEqual([...refreshSelection(before, selected, [changed, independent])], [independent.id])
  assert.deepEqual([...refreshSelection(before, selected, before)], [before[0].id])
})
test('neither side of a reviewed choice can silently become an ordinary item', () => {
  const tokens = timed(['开场。', '错误。', '这段剪掉重来。', '正确。'])
  const first = roughItems(tokens)[0]
  const second = otherTake(first)!
  for (const old of [first, second]) {
    const selected = selectRows(new Set(), [old], true, true)
    const ordinary = { ...otherTake(old)!, reviewFirst: false }
    assert.equal(refreshSelection([old], selected, [ordinary]).size, 0)
    const h = initial(tokens)
    assert.equal(
      edit(h, roughAction([{ ...otherTake(old)!, id: old.id }], 0.3, { confirmedRepeats: [old.id] })),
      h,
    )
  }
})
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

// The same cue can arrive as a whole caption, two chunks, or one timing
// per character. Score the entire cue and never let it absorb the date.
test('spoken Mandarin restarts preserve surrounding facts across three timing granularities', () => {
  const misses: string[] = []
  for (const [lead, restart] of [
    ['哎不对，', '我重说一遍。'],
    ['哦，不对，', '我再重新说一遍。'],
    ['嗯，刚才那句说错了，', '我从头说一遍。'],
    ['等一下啊，', '我重讲一次。'],
    ['不好意思，', '让我重新录一下。'],
    ['等会儿，', '重新录一遍。'],
    ['不对不对，', '重新来过。'],
    ['不對，', '讓我再重說一遍。'],
    ['刚刚说错了，', '重来。'],
    ['不对。', '我重说一遍。'],
    ['等等。', '让我重说一次。'],
    ['我说错了。', '再来一次。'],
    ['等下，', '让我重说一下。'],
    ['剛才這句說錯了，', '我從頭講一遍。'],
    ['不对，', '我再说一遍。'],
    ['哎，口误了。', '我再讲一次。'],
    ['我刚才口误了，', '重新说。'],
    ['不好意思，', '我从头讲一下。'],
    ['不對，', '我重說。'],
    ['我说错了，', '让我再讲一遍。'],
  ]) {
    const whole = lead + restart
    const characters = whole.match(/[^。，][。，]?/gu)!
    for (const cue of [[whole], [lead, restart], characters]) {
      const tokens = timed(['周二在北京，', ...cue, '下午就动身。'])
      const items = roughItems(tokens, [], { threshold: Infinity, fillers: [] })
      const [only] = items
      if (items.length !== 1 || !only.reviewFirst || only.start !== 1 || only.end !== cue.length) {
        misses.push(cue.join('|'))
        continue
      }
      const before = initial(tokens)
      assert.equal(edit(before, roughAction(items)), before)
      const after = edit(before, roughAction(items, 0.3, { confirmedRepeats: [only.id] }))
      assert.deepEqual(
        after.tokens.filter((t) => !t.deleted).map((t) => t.text),
        ['周二在北京，', '下午就动身。'],
      )
      assert.deepEqual(edit(after, { type: 'undo' }).tokens, tokens)
    }
  }
  assert.deepEqual(misses, [])
})

test('a sentence break or filler cannot detach a quoted, negated or unrelated restart', () => {
  for (const parts of [
    ['她说，', '哎，', '不对，', '我重说一遍。', '接着走。'],
    ['他', '说，', '嗯，', '刚才那句', '说错了，', '重来一遍。', '继续。'],
    ['请不要', '哎不对，', '我重说一遍。', '继续。'],
    ['他没有', '刚刚', '说错了，', '重来。', '继续。'],
    ['他说，', '不好意思，', '让我重新录一下。', '继续。'],
    ['你先去，', '不对。', '别走。', '我重说一遍。', '听好。'],
    ['我没有', '口误了，', '重说。', '继续。'],
    ['他说，', '我刚才口误了，', '我再讲一次。', '继续。'],
    ['她说', '刚才这句', '说错了，', '我再说一遍。', '继续。'],
    ['请', '等下，', '我再说一遍。', '再记笔记。'],
    ['这是他', '口误了，', '重说。', '继续。'],
    ['明明都', '不对，', '我再说一遍吗？', '继续。'],
    ['我知道，', '等下，', '再说。', '散会。'],
    ['周五，', '我口误了。', '周六来。', '继续。'],
    ['周五，', '不对，', '我再说一遍，周六。', '继续。'],
    ['下一步，', '等一下，', '我再来一次。', '先歇一会。'],
    ['下一步，', '不好意思，', '我们重新录一下。', '先歇一会。'],
    ['走吧。', '等一下啊，', '我重讲一次？', '好。'],
    ['周二，不好意思，', '让我重新录一下。', '出发。'],
    ['周二，', '不对，', '让我重新录一次，周五出发。', '结束。'],
    ['周二，', '我说错了。', '再来一次。'],
  ])
    assert.deepEqual(spans(parts), [], parts.join('|'))
})

test('an unfinished opening can repeat inside a longer timestamp only as a listen-first suggestion', () => {
  for (const parts of [
    ['今天我们一起来看……', '今天我们一起来看一个例子。'],
    ['这次我们', '来聊聊——', '这次我们来聊聊音乐。'],
    ['今天我们一起来看…', '今天', '我们', '一起来看', '一个例子。'],
  ]) {
    const found = localRetakes(timed(parts))
    assert.deepEqual(
      found.map((r) => [r.start, r.end, r.reviewFirst]),
      [[0, parts.length === 3 ? 1 : 0, true]],
    )
  }
  for (const parts of [
    ['今天我们一起来看，', '今天我们一起来看一个例子。'],
    ['今天我们一起来看。', '今天我们一起来看一个例子。'],
    ['我们不要出门……', '我们不要出门了。'],
    ['大家一定注意……', '大家一定注意安全！'],
    ['她说“今天我们一起来看……', '今天我们一起来看一个例子。”'],
    ['明天我们去北京……', '明天我们去上海。'],
  ])
    assert.deepEqual(spans(parts), [], parts.join('|'))
})

test('numbers and Latin text in a Mandarin restart never bypass listen-first review', () => {
  for (const text of ['明天早上8点', '明天早上八点', '今天我们讲AI', '今天我们讲人工智能']) {
    for (const rest of [[text, '还有新内容。'], [text + '还有新内容。']]) {
      const tokens = timed([text + '……', ...rest])
      const rows = roughItems(tokens)
      assert.deepEqual(
        rows.map((r) => [r.start, r.end, r.reviewFirst]),
        [[0, 0, true]],
        text,
      )
      assert.equal(selectRows(new Set(), rows, true).size, 0)
      const before = initial(tokens)
      assert.equal(edit(before, roughAction(rows)), before)
      const after = edit(before, roughAction(rows, 0.3, { confirmedRepeats: [rows[0].id] }))
      assert.deepEqual(
        after.tokens.filter((t) => !t.deleted).map((t) => t.text),
        rest,
      )
      assert.deepEqual(edit(after, { type: 'undo' }).tokens, before.tokens)
    }
  }
})

test('Mandarin interruption marks stay out of bulk edits across writing systems', () => {
  const prefix = '明天早上8點'
  for (const mark of ['……', '⋯⋯', '⋯', '。。。', '...', '．．．', '——']) {
    for (const second of [prefix + '。', prefix + '一起出發。']) {
      const tokens = timed([prefix + mark, second])
      const rows = roughItems(tokens)
      assert.deepEqual(
        rows.map((r) => [r.start, r.end, r.reviewFirst]),
        [[0, 0, true]],
        mark + second,
      )
      assert.equal(selectRows(new Set(), rows, true).size, 0)
      const label = tokenize(
        [
          { text: prefix, speaker: 'A', start: 0, end: 0.31 },
          { text: mark, speaker: 'A', start: 0.31, end: 0.31 },
          { text: second, speaker: 'A', start: 0.45, end: 0.76 },
        ],
        0.76,
      )
      assert.equal(label[0].text, prefix + mark)
      assert.equal(localRetakes(label)[0]?.reviewFirst, true)
    }
  }
  assert.deepEqual(spans([prefix + '。', prefix + '一起出發。']), [])
  assert.deepEqual(spans(['他說⋯⋯', '等一下，', '讓我重新說一遍。', '接著走。']), [])
  assert.deepEqual(spans(['她說「明天早上8點⋯⋯', '明天早上8點。」']), [])
  assert.deepEqual(spans(['我們不要出門⋯⋯', '我們不要出門了。']), [])
  assert.deepEqual(spans(['周二出發，', '等一下⋯⋯', '讓我重新說一遍。', '明天出發。']), [[1, 2, true]])
})

test('short Mandarin restarts are opt-in across word, character, and joined timing boundaries', () => {
  const phrases: [string[], number, number][] = [
    [['因为', '因为', '今天下雨。'], 0, 0],
    [['昨晚，', '因', '为', '因为路上堵车。'], 1, 2],
    [['然后，', '然后', '我们转弯了。'], 0, 0],
    [['其', '實', '其', '實', '我', '知道。'], 0, 1],
    [['我们', '我们已经到了。'], 0, 0],
    [['我觉得', '我', '觉得', '可以再试试。'], 0, 0],
    [['她', '就', '她就', '先回去了。'], 0, 1],
    [['因', '因为', '时间有限。'], 0, 0],
    [['比', '比较方便。'], 0, 0],
    [['我', '就', '就', '先走了。'], 1, 1],
    [['其实', '我', '我', '已经明白了。'], 1, 1],
    [['如', '果', '你', '你觉得合适。'], 2, 2],
    [['我', '觉', '得', '他', '他', '还是会来的。'], 3, 3],
  ]
  for (const [parts, start, end] of phrases) {
    const tokens = timed(parts)
    assert.deepEqual(spans(parts), [[start, end, true]], parts.join('|'))
    const rows = roughItems(tokens, [{ start: 0, end: end + 1, reason: 'wide cut' }])
    assert.deepEqual(
      rows.map((r) => [r.start, r.end, r.reviewFirst]),
      [[start, end, true]],
    )
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    const h = initial(tokens)
    assert.equal(edit(h, roughAction(rows)), h)
    const cut = edit(h, roughAction(rows, 0.3, { confirmedRepeats: [rows[0].id] }))
    assert.deepEqual(
      cut.tokens.filter((t) => !t.deleted).map((t) => t.text),
      parts.filter((_, i) => i < start || i > end),
    )
    assert.deepEqual(edit(cut, { type: 'undo' }).tokens, tokens)
  }
})

test('short restarts cannot silently rewrite emphasis, common words, negation or quotes', () => {
  for (const parts of [
    ['姐姐', '姐姐', '快看。'],
    ['好', '好', '休息。'],
    ['慢', '慢', '说。'],
    ['看', '看', '这个。'],
    ['非常', '非常', '好。'],
    ['谢谢', '谢谢', '大家。'],
    ['人人', '人人', '都有。'],
    ['不', '不', '不是。'],
    ['没有', '没有', '你说的事。'],
    ['因为', '因为', '不合适。'],
    ['我问', '你', '你', '明白吗？'],
    ['请告诉', '我', '我', '哪里错了。'],
    ['她说，', '其实', '其实', '有人在。'],
    ['她说“', '我们', '我们', '应该走了。”'],
    ['昨天，', '我们', '我们', '不要走。'],
    ['我们！', '我们', '来了。'],
    ['我们', '我们', '真的可以吗？'],
    ['因为', '因为'],
    ['因为', '因为', '因为', '天气冷。'],
    ['我就', '我就', '我就', '这么想。'],
    ['成', '就', '就', '是今天。'],
    ['他会', '比', '比较对象更好。'],
    ['我想', '我想', '要。'],
    ['我们我们现在出发。'],
    ['上周我们', '我们开会了。'],
    ['就是', '就是', '！'],
    ['嗯', '嗯', '好的。'],
    ['如果', '如果', '2026年。'],
    ['我', '我的朋友来过。'],
  ])
    assert.deepEqual(spans(parts), [], parts.join('|'))
})

test('a short restart breaks at unsafe timestamps on either side', () => {
  for (const index of [0, 1, 2, 3, 4]) {
    for (const attrs of [
      { speaker: 'B' },
      { mediaOnly: true },
      { protected: true },
      { deleted: true },
      { keep: 0.1 },
      { reviewBefore: true },
      { waveCut: true },
      { trim: { start: 10 } },
      { breakBefore: true },
    ]) {
      const t = timed(['因', '为', '因', '为', '天气好。'])
      Object.assign(t[index], attrs)
      assert.deepEqual(localRetakes(t), [], JSON.stringify({ index, attrs }))
    }
  }
  const t = timed(['因', '为', '因', '为', '天气好。'])
  t[2].start = t[1].end - 0.05
  assert.deepEqual(localRetakes(t), [])
  const wordsWithPause = words(['因为', '因为', '天气好。'])
  for (const w of wordsWithPause.slice(1)) {
    w.start += 0.7
    w.end += 0.7
  }
  assert.deepEqual(localRetakes(tokenize(wordsWithPause, 2)), [])
})

test('a neighboring copy cannot reappear as a bulk filler or model deletion', () => {
  for (const [parts, kept] of [
    [['然后，', '然后', '现在开始。'], 1],
    [['然后', '然', '后', '继续。'], 2],
    [['我', '我', '可以。'], 0],
    [['我', '我觉得很好。', '还有个问题。'], 1],
  ] as [string[], number][]) {
    const tokens = timed(parts)
    const rows = roughItems(tokens, [{ start: kept, end: kept, reason: 'other take' }], {
      fillers: ['然后'],
    })
    assert.equal(rows.length, 1, parts.join('|'))
    assert.equal(rows[0].reviewFirst, true)
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    assert.equal(edit(initial(tokens), roughAction(rows)).tokens[kept].deleted, false)
  }
})

test('switching the proposed copy requires fresh consent and never deletes a joined timestamp', () => {
  for (const parts of [
    ['我', '我', '想继续。'],
    ['因为', '因', '为', '天气很好。'],
    ['我觉得', '我觉得', '可以试一试。'],
  ]) {
    const tokens = timed(parts)
    const [item] = roughItems(tokens)
    const alternate = otherTake(item)
    assert.ok(alternate)
    assert.equal(alternate.reviewFirst, true)
    assert.notEqual(item.id, alternate.id)
    assert.deepEqual(otherTake(alternate), item)
    const older = selectRows(new Set(), [item], true, true)
    assert.equal(refreshSelection([item], older, [alternate]).size, 0)
    const h = initial(tokens)
    assert.equal(edit(h, roughAction([alternate], 0.3, { confirmedRepeats: [item.id] })), h)
    const after = edit(h, roughAction([alternate], 0.3, { confirmedRepeats: [alternate.id] }))
    assert.ok(after.tokens.slice(alternate.start, alternate.end + 1).every((t) => t.deleted))
    assert.ok(after.tokens.slice(item.start, item.end + 1).every((t) => !t.deleted))
    assert.equal(after.tokens.at(-1)!.deleted, false)
    assert.deepEqual(edit(after, { type: 'undo' }).tokens, tokens)
  }
  for (const p of [
    ['我', '我觉得你说得有道理。'],
    ['因为', '因为今天下雨。'],
    ['我们', '我们需要保留这句。'],
    ['昨天，', '等一下，让我重说一遍。', '今天。'],
  ]) {
    const [row] = roughItems(timed(p))
    assert.ok(row.reviewFirst)
    assert.equal(otherTake(row), undefined)
  }
  const same = timed(['因为', '因为', '我想去。'])
  same[1].end += 0.8
  same[2].start += 0.8
  same[2].end += 0.8
  const [long] = roughItems(same)
  assert.ok(long.reviewFirst)
  assert.equal(otherTake(long), undefined)
})

test('ordinary repeated sentences and wide model cuts cannot swallow a separate reviewed restart', () => {
  for (const [parts, start, end] of [
    [['早上八点，', '呃', '等一下，', '我重新说一遍。', '我重新说一遍。', '晚点再来。'], 1, 3],
    [['我', '我', '今天出发。', '我', '今天出发。', '晚点见。'], 1, 1],
  ] as [string[], number, number][]) {
    for (const proposals of [[], [{ start: 0, end: 4, reason: 'broad' }]]) {
      const t = timed(parts)
      const rows = roughItems(t, proposals)
      assert.deepEqual(
        rows.map((r) => [r.start, r.end, r.reviewFirst]),
        [[start, end, true]],
      )
      const before = initial(t)
      assert.equal(edit(before, roughAction(rows)), before)
      assert.equal(selectRows(new Set(), rows, true).size, 0)
    }
  }
})

test('a model proposal must not erase the take that a local repeat would keep', () => {
  for (const parts of [
    ['我们今天回家。', '我们今天回家。', '晚点见。'],
    ['我们明天去北京，', '等等，我重说一遍。', '我们明天去广州。', '晚点见。'],
    ['We found it.', 'We found it.', 'Keep going.'],
  ]) {
    const tokens = timed(parts)
    const at = parts.length - 2
    const rows = roughItems(tokens, [{ start: at, end: at, reason: 'second copy' }])
    assert.equal(rows.length, 1, parts.join('|'))
    assert.deepEqual([rows[0].start, rows[0].end], [0, at - 1])
    const after = edit(initial(tokens), roughAction(rows, 0.3, { confirmedRepeats: [rows[0].id] }))
    assert.equal(after.tokens[at].deleted, false)
    assert.equal(after.tokens[0].deleted, true)
  }
})

test('Mandarin review limits mean the same thing at the start and hours into a recording', () => {
  const at = (offset: number, parts: [string, number, number][]) => {
    // Translate the same tokens. An artificial leading pause would also
    // change whether a pronoun is at the start of a sentence.
    const tokens = tokenize(
      parts.map(([text, start, end]) => ({ text, start, end, speaker: 'A' })),
      4,
    ).map((t) => ({ ...t, start: t.start + offset, end: t.end + offset }))
    const items = roughItems(tokens, [], { moreChinese: true }).filter((r) => r.kind === 'repeat')
    assert.ok(items.every((r) => r.reviewFirst))
    return items.map((r) => [!!r.supplemental, !!r.alternate])
  }
  for (const offset of [0, 60, 3600, 28800]) {
    const cue = (gap: number): [string, number, number][] => [
      ['上周五', 0.1, 1],
      ['等等，', 1, 1.5],
      ['我重新说一遍。', 1.5 + gap, 3.15],
      ['咱们在北门见面', 3.45, 3.9],
    ]
    assert.deepEqual(at(offset, cue(0.55)), [[false, false]])
    assert.deepEqual(at(offset, cue(0.551)), [])
    assert.deepEqual(
      at(offset, [
        ['我', 0, 0.45],
        ['我', 0.8, 1.25],
        ['准备出门', 1.5, 2.1],
      ]),
      [[false, true]],
    )
    assert.deepEqual(
      at(offset, [
        ['本来', 0, 0.96],
        ['本来', 1.31, 2.27],
        ['打算出门', 2.6, 3.5],
      ]),
      [[true, true]],
    )
    assert.deepEqual(
      at(offset, [
        ['我们', 0, 0.92],
        ['我们', 1.27, 2.19],
        ['准备出门', 2.22, 3.1],
      ]),
      [[false, true]],
    )
  }
})

test('a short interrupted Mandarin opening needs real punctuation and individual consent', () => {
  for (const first of ['我打算', '这次我', '我們要去', '今天先']) {
    const parts = [first + '……', first + '去现场看看。']
    const tokens = timed(parts)
    const rows = roughItems(tokens)
    assert.deepEqual(
      rows.map((r) => [r.start, r.end, r.reviewFirst]),
      [[0, 0, true]],
      first,
    )
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    const h = initial(tokens)
    assert.equal(edit(h, roughAction(rows)), h)
    assert.equal(otherTake(rows[0]), undefined)
    assert.deepEqual(spans([first + '，', parts[1]]), [])
    assert.deepEqual(spans([first + '。', parts[1]]), [])
    assert.deepEqual(spans(['他说，', ...parts]), [])
    assert.deepEqual(spans([first + '……', first + '去哪儿？']), [])
  }
  for (const p of [
    ['不要去……', '不要去北京。'],
    ['非常好……', '非常好吃！'],
    ['我去——', '我去现场。'],
    ['我打算…', '我打算'],
    ['好好好…', '好好好吃。'],
  ])
    assert.deepEqual(spans(p), [], p.join('|'))
})

test('a quiet hesitation between short openings preserves the pause and the complete take', () => {
  const make = (gap: number) =>
    tokenize(
      [
        { text: '因为', speaker: 'A', start: 0, end: 0.38 },
        { text: '因为', speaker: 'A', start: 0.38 + gap, end: 0.76 + gap },
        { text: '下雨了。', speaker: 'A', start: 0.87 + gap, end: 1.45 + gap },
      ],
      1.45 + gap,
    )
  const tokens = make(0.55)
  assert.equal(tokens[1].kind, 'pause')
  const rows = roughItems(tokens, [], { threshold: 0.45 })
  assert.deepEqual(
    rows.map((r) => [r.start, r.end, r.reviewFirst, r.alternate]),
    [[0, 0, true, { start: 2, end: 2 }]],
  )
  assert.equal(selectRows(new Set(), rows, true).size, 0)
  for (const r of [rows[0], otherTake(rows[0])!]) {
    const h = initial(tokens)
    const cut = edit(h, roughAction([r], 0.3, { confirmedRepeats: [r.id] }))
    assert.deepEqual(
      cut.tokens.filter((t) => !t.deleted).map((t) => t.text),
      tokens.filter((t, i) => i !== r.start).map((t) => t.text),
    )
    assert.deepEqual(cut.tokens[1], tokens[1])
    assert.deepEqual(edit(cut, { type: 'undo' }).tokens, tokens)
  }
  for (const patch of [
    { reviewBefore: true },
    { audible: true },
    { protected: true },
    { deleted: true },
    { keep: 0.2 },
    { speaker: 'B' },
    { breakBefore: true },
    { waveCut: true },
  ]) {
    const t = make(0.48)
    Object.assign(t[1], patch)
    assert.deepEqual(localRetakes(t), [], JSON.stringify(patch))
  }
  assert.deepEqual(localRetakes(make(0.751)), [])
})

test('a short interrupted opening must lead into the same thought', () => {
  for (const p of [
    ['我打算……', '我打算。', '他要走。'],
    ['我打算……', '我打算', '不再做了。'],
    ['我打算……', '我打算不去了。'],
    ['我打算……', '我打算', '出门吗？'],
    ['这是他', '刚才口误了，', '重说。', '继续。'],
    ['这是她', '刚', '才', '口', '误', '了，', '我再说一次。', '继续。'],
    ['她说', '这句', '说错了，', '再来一次。', '接着走。'],
  ])
    assert.deepEqual(spans(p), [], p.join('|'))
  for (const attr of [
    { reviewBefore: true },
    { waveCut: true },
    { trim: { left: 0, right: 0, keep: 0 } },
  ]) {
    const words = timed(['我打算……', '我打算去看看。'])
    Object.assign(words[1], attr)
    assert.deepEqual(localRetakes(words), [])
  }
})

test('amounts, identifiers and dates cannot be removed by bulk review or a model', () => {
  for (const pieces of [
    ['一千五百元。'],
    ['一千', '五百元。'],
    ['壹仟伍佰元。'],
    ['一', '二', '三', '四', '五。'],
    ['二零二六年。'],
    ['１２月１６日。'],
    ['100万元。'],
    ['3点钟。'],
    ['1.5万元。'],
    ['会议在三点钟。'],
    ['会费是五元。'],
    ['会议在周五。'],
  ]) {
    const tokens = timed(['请记下来，', ...pieces, ...pieces, '要核实。'])
    for (const model of [[], [{ start: 1, end: 2 * pieces.length, reason: 'model' }]]) {
      const rows = roughItems(tokens, model, { moreChinese: true })
      assert.equal(rows.length, 1, pieces.join('|'))
      assert.equal(rows[0].reviewFirst, true, pieces.join('|'))
      assert.equal(selectRows(new Set(), rows, true).size, 0)
      const h = initial(tokens)
      assert.equal(edit(h, roughAction(rows)), h)
      const cut = edit(h, roughAction(rows, 0.3, { confirmedRepeats: [rows[0].id] }))
      assert.deepEqual(
        cut.tokens.filter((t) => !t.deleted).map((t) => t.text),
        ['请记下来，', ...pieces, '要核实。'],
      )
      assert.deepEqual(edit(cut, { type: 'undo' }).tokens, tokens)
    }
  }
  const tokens = timed(['费用是', '一千', '五百元。', '请核对。'])
  const [hit] = filterModelRetakes(tokens, [{ start: 1, end: 2, reason: 'model' }])
  assert.equal(hit.reviewFirst, true)
  const rows = roughItems(tokens, [hit])
  assert.equal(selectRows(new Set(), rows, true).size, 0)
})

test('short amounts, questions and reported speech cannot masquerade as restarts', () => {
  for (const parts of [
    ['预算，', '三百元……', '三百元可以报销。'],
    ['约在', '三点半……', '三点半左右到。'],
    ['拨打', '一二三……', '一二三是号码。'],
    ['他写，', '我打算……', '我打算出发。'],
    ['他問，', '我打算……', '我打算出發。'],
    ['我打算……', '我打算', '去', '吗？'],
    ['我没', '口误了，', '重说。', '继续。'],
    ['这是他', '刚才', '这句', '口误了，', '重说。', '继续。'],
    ['她剛才這', '句', '口誤了，', '重說。', '繼續。'],
  ])
    assert.deepEqual(spans(parts), [], parts.join('|'))
  for (const intro of [['我说，'], ['记者写，'], ['例如，'], ['比', '如，']]) {
    for (const copies of [
      ['我打算……', '我打算出发。'],
      ['快到家里来。', '快到家里来。'],
    ]) {
      const tokens = timed([...intro, ...copies, '之后就回去了。'])
      for (const start of [intro.length, intro.length + 1]) {
        const proposed = [{ start, end: start, reason: 'model' }]
        assert.deepEqual(filterModelRetakes(tokens, proposed), [], intro.join('|') + copies[0])
        assert.deepEqual(roughItems(tokens, proposed, { moreChinese: true }), [])
      }
    }
  }
})

test('short restarts can contain common expressions that resemble quantities', () => {
  for (const [opening, ending] of [
    ['一时兴起', '去旅行。'],
    ['我十分', '赞成。'],
    ['我有一点', '紧张。'],
    ['万一有', '变化。'],
  ]) {
    assert.deepEqual(spans([opening + '……', opening + ending]), [[0, 0, true]], opening)
  }
})

test('spoken quantities protect the entire proposed take, regardless of token boundaries', () => {
  for (const phrase of [
    '价格是五块钱。',
    '我们有三个人。',
    '温度零下五度。',
    '我们有三张票。',
    '项目分成三组。',
    '会议时间是三 pm。',
    '报名费是一英鎊。',
    '只剩一張票。',
    '请预订六间房。',
    '需要五美元。',
    '金额是伍圆。',
    '总共是三欧元。',
    '费用是三毛钱。',
    '重量为三公斤。',
    '这是第七名。',
    '价格是壹元。',
    '編號是貳號。',
    '请记住周三。',
    '會議在週五。',
    '请记录五折。',
    'One hundred dollars.',
    'Meet at five.',
    'The code is zero one two.',
    'We paid TWENTY-FIVE euros.',
    'Use MIⅣ post.',
  ]) {
    for (const parts of [
      [phrase],
      // Do not invent a separate source timestamp for a space between scripts.
      /\p{Script=Han}/u.test(phrase)
        ? [...phrase.slice(0, -2), phrase.slice(-2)].filter((p) => p.trim())
        : phrase.split(' '),
    ]) {
      const tokens = timed([...parts, ...parts, 'Thanks.'])
      const [local] = localRetakes(tokens)
      assert.equal(local?.reviewFirst, true, parts.join('|'))
      const modelInput = timed(['Start.', ...parts, 'Thanks.'])
      const [model] = filterModelRetakes(modelInput, [{ start: 1, end: parts.length, reason: 'model' }])
      assert.equal(model?.reviewFirst, true, 'model ' + parts.join('|'))
      assert.equal(selectRows(new Set(), roughItems(tokens, []), true).size, 0)
      const h = initial(tokens)
      assert.equal(edit(h, roughAction(roughItems(tokens, []))), h)
    }
  }
  for (const parts of [
    ['价格是', '五', '元。'],
    ['时间是', '三', '点半。'],
    ['日期是周', '一', '上午。'],
    ['I paid', 'five', 'dollars.'],
  ]) {
    const tokens = timed(parts)
    const [model] = filterModelRetakes(tokens, [{ start: 1, end: 1, reason: 'model' }])
    assert.equal(model?.reviewFirst, true, parts.join('|'))
    assert.equal(selectRows(new Set(), roughItems(tokens, [model]), true).size, 0)
  }
  for (const line of [
    'We will pay 500 dollars. Let me start over. We will pay 600 dollars.',
    'The code is 1234. Sorry, I meant the code is 1243.',
    'We will pay nine dollars. Let me start over. We will pay ten dollars.',
  ]) {
    const tokens = timed(line.split(' '))
    const [row] = roughItems(tokens, [])
    assert.equal(row?.reviewFirst, true, line)
    assert.equal(selectRows(new Set(), [row], true).size, 0)
  }
  for (const phrase of [
    '一起去公园。',
    '第三个重点是价格。',
    '我們一起回家。',
    '我们一定准时。',
    'Everyone just arrived.',
    'We called someone.',
    'Please use stone.',
  ]) {
    assert.deepEqual(spans([phrase, phrase]), [[0, 0, false]], phrase)
  }
})

test('a sentence stop before a quiet pause permits review of a repeated subject only', () => {
  for (const [parts, target] of [
    [['好了。', '我', '我', '去'], 3],
    [['好了。', '我', '我觉得可以'], 2],
    [['Done.', 'I', 'I', 'think'], 3],
  ] as const) {
    const spoken = words([...parts]).map((w, i) =>
      i ? { ...w, start: w.start + 0.9, end: w.end + 0.9 } : w,
    )
    const tokens = tokenize(spoken, spoken.at(-1)!.end)
    assert.equal(tokens[1].kind, 'pause')
    const repeats = (input: typeof tokens) => roughItems(input).filter((r) => r.kind === 'repeat')
    const rows = repeats(tokens)
    assert.deepEqual(
      rows.map((r) => [r.start, r.end, r.reviewFirst]),
      [[target, target, true]],
    )
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    for (const patch of [
      { audible: true },
      { reviewBefore: true },
      { deleted: true },
      { protected: true },
      { breakBefore: true },
      { waveCut: true },
      { keep: 0.2 },
      { speaker: 'other' },
    ]) {
      assert.deepEqual(repeats(tokens.map((t, i) => (i === 1 ? { ...t, ...patch } : t))), [])
    }
    assert.deepEqual(repeats(tokens.map((t, i) => (i === 0 ? { ...t, text: '她说' } : t))), [])
  }
})

test('a real speaker change before a repeated subject is a sentence boundary', () => {
  const tokens = tokenize(
    words(['好了。', '我', '我', '去']).map((w, i) =>
      i ? { ...w, speaker: 'B', start: w.start + 0.8, end: w.end + 0.8 } : w,
    ),
    2.4,
  )
  const result = localRetakes(tokens)
  assert.deepEqual(
    result.map((r) => [r.start, r.end, r.reviewFirst]),
    [[3, 3, true]],
  )
  tokens[3].speaker = 'C'
  assert.deepEqual(localRetakes(tokens), [])
})
