import test from 'node:test'
import assert from 'node:assert/strict'
import { initial, tokenize, edit } from '../src/edl'
import {
  filterModelRetakes,
  roughItems,
  roughAction,
  selectRows,
  otherTake,
  quickEditGuards,
  selectedFiller,
} from '../src/rough'
import { parseCaptions } from '../src/intake'
import { alignedWords } from '../src/localAsrAudio'
import { alignmentHints } from '../src/mandarinRepairs'

const timed = (parts: string[]) =>
  tokenize(
    parts.map((text, i) => ({ start: i * 0.3, end: i * 0.3 + 0.25, speaker: 'A', text })),
    parts.length * 0.3,
  )
const proposals = (list: ReturnType<typeof timed>) =>
  roughItems(list, [], { moreChinese: true, fillers: [] }).filter((r) => r.kind === 'repeat')
test('an explicit instruction to discard a take has an independent, unselected scope that preserves the restart', () => {
  for (const take of [['价格是', '三百元。'], ['今', '天', '先', '试', '音。'], ['我们从西门进去，']]) {
    const list = timed(['上期回顾。', ...take, '这段', '剪掉，', '重来。', '请从北门进入。'])
    const [cue] = proposals(list)
    const whole = otherTake(cue)!
    assert.ok(whole, take.join(''))
    assert.equal(whole.start, 1)
    assert.equal(whole.end, cue.end)
    assert.equal(cue.start, 1 + take.length)
    assert.deepEqual(otherTake(whole), cue)
    assert.equal(selectRows(new Set(), [whole], true).size, 0)
    const before = initial(list)
    assert.equal(edit(before, roughAction([whole], 0.3, { confirmedRepeats: [cue.id] })), before)
    const applied = edit(before, roughAction([whole], 0.3, { confirmedRepeats: [whole.id] }))
    assert.deepEqual(
      applied.tokens.filter((t) => !t.deleted).map((t) => t.text),
      ['上期回顾。', '请从北门进入。'],
    )
    assert.deepEqual(edit(applied, { type: 'undo' }).tokens, list)
    assert.deepEqual(filterModelRetakes(list, [{ start: 1, end: 1, reason: 'model' }]), [])
  }
})
test('a restart respects sentence marks and treats a split decimal as a single price', () => {
  for (const mark of ['。', '.', '．', '…', '⋯', '……', ';', '；']) {
    const first = '开场' + mark
    for (const price of [
      ['价格是3.14元。'],
      ['价格是3.', '14元。'],
      ['价格是', '３．', '１４元。'],
      ['价格是', '3', '.', '14元。'],
      ['价格是', '３', '．', '１４元。'],
    ]) {
      const list = timed([first, ...price, '这段剪掉重来。', '正确价格是5元。'])
      const [row] = proposals(list)
      assert.equal(row?.alternate?.start, 1, list.map((t) => t.text).join('|'))
      const shared = timed([first + '价格三元。', '这段剪掉重来。', '正确价格是5元。'])
      assert.equal(proposals(shared)[0]?.alternate, undefined)
    }
  }
})
test('the entire replacement sentence stays out of automatic and model cuts', () => {
  const list = timed(['先试音。', '这段剪掉重来。', '价格是', '呃', '3.', '14元。', '后续介绍。'])
  const suggestion = (n: number) => ({ start: n, end: n, reason: 'model' })
  for (const i of [0, 1, 2, 3, 4, 5]) {
    assert.deepEqual(filterModelRetakes(list, [suggestion(i)]), [], String(i))
  }
  assert.equal(
    roughItems(list).some((r) => r.kind === 'filler'),
    false,
  )
  assert.equal(filterModelRetakes(list, [suggestion(6)]).length, 1)
})
test('a restart protects whole new sentences, including shared timing, punctuation and internal restarts', () => {
  for (const words of [
    ['这段剪掉重来。', '欢迎', '大家！'],
    ['这段剪掉重来。', '欢迎大家！'],
    ['这段剪掉重来。', '欢迎', '大家。）'],
    ['这段剪掉重来。', '欢迎', '大家。接着说'],
    ['这段剪掉重来。', '欢迎', '各位：', '呃', '晚上好。'],
    ['这段剪掉重来。', '大家', '好', '，', '呃', '欢迎收听。'],
    ['这段剪掉重来。', '价格是3', '.', '14元。'],
    ['这段剪掉重来。', '欢迎', '大家?'],
    ['这段剪掉重来。价格是', '呃', '五元。'],
    ['这段剪掉重来。', '价格是', '3', '.', '14', '呃', '元。'],
    ['这段剪掉重来。', '价格是', '３', '．', '１４', '呃', '元。'],
    ['这段剪掉重来。', '因为', '因为有空。'],
    ['这段剪掉重来。', '我', '我', '准备出发。'],
  ]) {
    const list = timed(['开场。', '旧句。', ...words, '后续。'])
    const why = words.join('|')
    for (let at = 2; at < list.length - 1; at++) {
      assert.deepEqual(
        filterModelRetakes(list, [{ start: at, end: at, reason: 'model' }]),
        [],
        why + ' at ' + at,
      )
    }
    const n = list.length - 1
    assert.equal(filterModelRetakes(list, [{ start: n, end: n, reason: 'model' }]).length, 1, why)
    const rows = roughItems(list, [], { moreChinese: true })
    if (words[0].includes('价格')) {
      assert.deepEqual(alignmentHints(list), [2], why)
      assert.deepEqual(rows, [], why)
    } else {
      assert.deepEqual(
        rows.map((r) => [r.start, r.end]),
        [[2, 2]],
        why,
      )
    }
  }
})
test('quick cleanup cannot remove a filler with long punctuation inside the surviving take', () => {
  const list = timed([
    '开场。',
    '错误。',
    '这段剪掉重来。',
    '欢迎',
    '呃' + '，'.repeat(16),
    '大家。',
    '下一句。',
  ])
  assert.equal(selectedFiller(list, 4, new Set(['呃'])), false)
  assert.equal(quickEditGuards(list).reserved[4], 1)
  assert.deepEqual(proposals(timed(['旧句。', '这段剪掉重来？', '欢迎'])), [])
})
test('a shared initial command stays protected even with the extended recording verb', () => {
  for (const verb of ['重来', '重新录制', '重新錄製', '我从头说']) {
    const list = timed(['这段剪掉' + verb + '。欢迎', '呃', '各位！', '后续。'])
    assert.deepEqual(alignmentHints(list), [0], verb)
    assert.deepEqual(proposals(list), [], verb)
    assert.deepEqual(roughItems(list), [], verb)
    for (let at = 0; at < 3; at++)
      assert.deepEqual(filterModelRetakes(list, [{ start: at, end: at, reason: 'model' }]), [], verb)
    assert.equal(filterModelRetakes(list, [{ start: 3, end: 3, reason: 'model' }]).length, 1, verb)
  }
})
test('a replacement guard stops at a speaker change, source splice, edit or long gap', () => {
  for (const change of [{ speaker: 'B' }, { breakBefore: true }, { start: 2, end: 2.3 }]) {
    const t = timed(['旧句。', '这段剪掉重来。', '请继续', '后续。'])
    Object.assign(t[3], change)
    assert.equal(
      filterModelRetakes(t, [{ start: 3, end: 3, reason: 'model' }]).length,
      1,
      JSON.stringify(change),
    )
  }
  const t = timed(['旧句。', '这段剪掉重来。', '请继续', '旧词', '后续。'])
  t[3].deleted = true
  assert.equal(filterModelRetakes(t, [{ start: 4, end: 4, reason: 'model' }]).length, 1)
})
test('the whole explicit instruction stays selectable with optional endings on one timestamp', () => {
  for (const verb of ['重新录制。', '重来一次。', '重新錄製一遍。', '重来！', '从头说。']) {
    const list = timed(['旧句。', '这段剪掉' + verb, '新句。'])
    assert.deepEqual(alignmentHints(list), [], verb)
    const rows = proposals(list)
    assert.deepEqual(
      rows.map((r) => [r.start, r.end]),
      [[1, 1]],
      verb,
    )
    assert.equal(rows[0].alternate?.start, 0, verb)
  }
})
test('subtitle and on-device punctuation both preserve the full price and replacement', () => {
  const text = ['开场。', '价格是3', '.', '14元。', '这段剪掉重新录制。', '欢迎', '大家', '！', '结束。']
  const stamp = (ms: number) => '00:00:0' + Math.floor(ms / 1000) + ',' + String(ms % 1000).padStart(3, '0')
  const srt = text
    .map((t, i) => [i + 1, stamp(i * 300) + ' --> ' + stamp(i * 300 + 250), t].join('\n'))
    .join('\n\n')
  const duration = text.length * 0.3
  const chunks = text.map((t, i) => ({ text: t, timestamp: [i * 0.3, i * 0.3 + 0.25] as [number, number] }))
  const sources = [
    parseCaptions(srt, duration),
    alignedWords(chunks, { from: 0, to: duration, start: 0, end: duration }, 'A'),
  ]
  for (const source of sources) {
    const list = tokenize(source, duration)
    const row = proposals(list)[0]
    assert.equal(row?.alternate?.start, 1, list.map((t) => t.text).join('|'))
    const take = otherTake(row)!
    const result = edit(initial(list), roughAction([take], 0.3, { confirmedRepeats: [take.id] }))
    assert.equal(
      result.tokens
        .filter((t) => !t.deleted)
        .map((t) => t.text)
        .join(''),
      '开场。欢迎大家！结束。',
    )
    const at = list.findIndex((t) => t.text.includes('大家'))
    assert.deepEqual(filterModelRetakes(list, [{ start: at, end: at, reason: 'model' }]), [])
  }
})
test('a literal restart can end in a separate punctuation label and keeps quotations inside the new sentence', () => {
  for (const punctuation of ['。', '!', '！', ',', '，', '……', '…', '.', '．', '、']) {
    for (const replacement of [
      ['欢迎', '大家。'],
      ['请联系', '“小王”', '确认。'],
      ['请联系', '「', '小张', '」', '确认。'],
    ]) {
      const list = timed(['开场。', '旧句。', '这段剪掉重来', punctuation, ...replacement, '后续。'])
      const label = list.map((t) => t.text).join('|')
      const rows = proposals(list)
      assert.deepEqual(
        rows.map((r) => [r.start, r.end]),
        [[2, 3]],
        label,
      )
      const take = otherTake(rows[0])!
      const result = edit(initial(list), roughAction([take], 0.3, { confirmedRepeats: [take.id] }))
      assert.deepEqual(
        result.tokens.filter((t) => !t.deleted).map((t) => t.text),
        ['开场。', ...replacement, '后续。'],
        label,
      )
      for (let at = 2; at < list.length - 1; at++) {
        assert.deepEqual(filterModelRetakes(list, [{ start: at, end: at, reason: 'model' }]), [], label)
      }
      const at = list.length - 1
      assert.equal(filterModelRetakes(list, [{ start: at, end: at, reason: 'model' }]).length, 1, label)
    }
  }
  for (const text of ['？', '?', '“引语”。']) {
    assert.deepEqual(proposals(timed(['旧句。', '这段剪掉重来', text, '今天。'])), [])
  }
})
test('an exclamation in a shared cue cannot hide the surviving words from protection', () => {
  for (const mark of ['！', '!', '！。', '，', '。', '：']) {
    const list = timed(['开场。', '旧句。', '这段剪掉重来' + mark + '欢迎', '呃', '大家。', '下句。'])
    assert.deepEqual(alignmentHints(list), [2], mark)
    assert.deepEqual(roughItems(list), [], mark)
    for (const at of [2, 3, 4])
      assert.deepEqual(filterModelRetakes(list, [{ start: at, end: at, reason: 'model' }]), [], mark)
  }
})
test('quoted punctuation, filenames and spaced decimals are not the end of the replacement', () => {
  for (const parts of [
    ['听到', '“小心！”', '后'],
    ['听到', '“', '小心！', '”', '后'],
    ['请把', 'demo.mp4', '放到'],
    ['请把', '录音.mp4', '放到'],
    ['请把', '录音', '.', 'mp4', '放到'],
    ['请访问', '例子.com', '查看'],
    ['请访问', 'wordcut.org', '查看'],
    ['请发至', 'a@wordcut.org', '然后'],
    ['请把', 'demo', '.', 'mp4', '放到'],
    ['价格是3. 14'],
    ['价格是3 .', '14'],
    ['价格是3', '. 14'],
  ]) {
    const t = timed(['旧句。', '这段剪掉重来。', ...parts, '呃', '继续。', '后续。'])
    assert.deepEqual(
      roughItems(t).map((r) => [r.start, r.end]),
      [[1, 1]],
      parts.join('|'),
    )
    const at = t.length - 2
    assert.deepEqual(filterModelRetakes(t, [{ start: at, end: at, reason: 'model' }]), [], parts.join('|'))
    assert.equal(
      filterModelRetakes(t, [{ start: at + 1, end: at + 1, reason: 'model' }]).length,
      1,
      parts.join('|'),
    )
  }
  for (const parts of [['价格是3 .', '14元。'], ['价格是', '3', '.', '14元。'], ['价格是3. 14元。']]) {
    const list = timed(['开场。', ...parts, '这段剪掉重来。', '继续。'])
    assert.equal(proposals(list)[0]?.alternate?.start, 1, parts.join('|'))
  }
  for (const parts of [
    ['咨询请拨打12345.', '4月我们增加了两项服务。'],
    ['客服电话是400-123-4567.', '4月我们增加了两项服务。'],
    ['服务热线为12345.', '4月我们增加了两项服务。'],
    ['我的号码是', '１２３４５', '．', '４月我们增加了两项服务。'],
    ['使用 12345', '.', '7月开通。'],
    ['短号为112.', '3月上线。'],
    ['第1.', '3个苹果。'],
  ]) {
    const list = timed(['开场。', ...parts, '这段剪掉重来。', '继续。'])
    const row = proposals(list)[0]
    assert.ok(row && !row.alternate, parts.join('|'))
  }
})
test('a file extension on a separate timestamp cannot leave a clipped name or lose the rest of a shared take', () => {
  for (const name of ['demo', '录音', '素材-2']) {
    for (const words of [
      [name + '.', 'mp4'],
      [name, '.', 'mp4'],
    ]) {
      const list = timed(['开场。', '请把', ...words, '放到桌面。', '这段剪掉重来。', '继续。'])
      const row = proposals(list)[0]
      assert.ok(row && (!row.alternate || row.alternate.start === 1), words.join('|'))
      const t = timed([
        '旧句。',
        '这段剪掉重来。请把' + words[0],
        ...words.slice(1),
        '放到',
        '呃',
        '桌面。',
        '后续。',
      ])
      assert.deepEqual(roughItems(t), [], words.join('|'))
      const at = t.length - 2
      assert.deepEqual(
        filterModelRetakes(t, [{ start: at, end: at, reason: 'model' }]),
        [],
        words.join('|'),
      )
    }
  }
})
test('an explicit recording instruction includes the whole verb even when it is split', () => {
  for (const parts of [
    ['这段剪掉，', '重新录', '制'],
    ['這段剪掉，', '從頭錄', '製'],
  ]) {
    const list = timed(['试音结束。', ...parts, '欢迎收听。'])
    const [cue] = proposals(list)
    assert.deepEqual([cue?.start, cue?.end], [1, 3])
  }
})
test('a filler inside a discarded take cannot be selected by quick edits', () => {
  const list = timed(['欢迎。', '我来', '呃', '试音。', '这段剪掉重来。', '请讲。'])
  const row = proposals(list)[0]
  assert.equal(otherTake(row)?.start, 1)
  assert.equal(quickEditGuards(list).reserved[2], 1)
  assert.equal(
    roughItems(list).some((r) => r.kind === 'filler'),
    false,
  )
})
test('an expanded restart cannot reach into a different sentence, an edit, quoted speech or an unrelated correction', () => {
  for (const parts of [
    ['价格是', '三百，', '说错了，', '是', '三十。'],
    ['我们去西门。', '等等，', '让我重新说一遍。', '去北门。'],
    ['第一句。没有边界，', '这段掐掉重来。', '保留这句。'],
    ['上一句。', '“引用的句子。”', '这段掐掉重来。', '保留这句。'],
    ['先读一下。', '这段掐掉重来。', '这次试音。', '这段剪掉重来。', '最后一次。'],
  ]) {
    const rows = proposals(timed(parts))
    if (parts[0] === '先读一下。')
      assert.deepEqual(
        rows.map((r) => [r.start, r.alternate?.start]),
        [
          [1, 0],
          [3, undefined],
        ],
      )
    assert.ok(!rows.at(-1)?.alternate, parts.join(''))
  }
  for (const change of [
    { speaker: 'B' },
    { breakBefore: true },
    { reviewBefore: true },
    { protected: true },
    { deleted: true },
    { waveCut: true },
    { trim: { left: 0, right: 1, keep: 0 } },
  ]) {
    const list = timed(['开场。', '第一', '遍，', '这段剪掉重来。', '保留这句。'])
    Object.assign(list[2], change)
    assert.ok(proposals(list).every((r) => !r.alternate))
  }
})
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
