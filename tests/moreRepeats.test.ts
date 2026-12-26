import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, initial, edit, type Token } from '../src/edl'
import {
  roughItems,
  selectRows,
  otherTake,
  roughAction,
  refreshSelection,
  selectedFiller,
  quickEditGuards,
  filterModelRetakes,
} from '../src/rough'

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

test('model coverage of both takes cannot disable the separate review, even across partial ranges', () => {
  for (const [parts, conflicts] of [
    [
      ['原来', '原来', '是你。'],
      [
        [[0, 1]],
        [
          [0, 0],
          [1, 1],
        ],
      ],
    ],
    [
      ['本来', '打算', '本来打算', '下周去。'],
      [
        [[1, 2]],
        [
          [0, 0],
          [2, 2],
        ],
      ],
    ],
  ] as [string[], number[][][]][]) {
    const tokens = timed([...parts, '另外，', '今天。'])
    const before = roughItems(tokens)
    for (const ranges of conflicts) {
      const model = [...ranges, [parts.length, parts.length]].map(([start, end]) => ({
        start,
        end,
        reason: 'model',
      }))
      for (const moreChinese of [false, true]) {
        const rows = roughItems(tokens, model, { moreChinese })
        const selected = refreshSelection(before, new Set(), rows)
        assert.deepEqual([...selected], ['repeat-' + parts.length + '-' + parts.length])
        assert.equal(rows.filter((r) => r.supplemental).length, moreChinese ? 1 : 0)
        assert.deepEqual(
          rows.filter((r) => !r.supplemental).map((r) => r.start),
          [parts.length],
        )
      }
    }
  }
})
test('short repeats do not cut into negation, open quotes or object and subject boundaries', () => {
  for (const parts of [
    ['下次', '下次', '甭去了。'],
    ['下次', '下次', '唔好去。'],
    ['下次', '下次', '禁止进入。'],
    ['他没', '有', '有', '效签证。'],
    ['我', '有', '有', '效证件。'],
    ['我', '有', '有', '关文件。'],
    ['他喜欢', '我', '我', '也喜欢他。'],
    ['我支持', '你', '你', '可以走。'],
    ['他说：', '“', '下次', '下次', '回来。'],
    ['他说：', '「', '下次', '下次', '回来。'],
  ])
    assert.deepEqual(extra(timed(parts)), [], parts.join('|'))
})

test('prefer a longer timed pair over a single overlapping character', () => {
  for (const [prefix, second, third] of [
    ['这', '里', '这里'],
    ['在', '家', '在家'],
    ['还', '能', '还能'],
    ['有', '效', '有效'],
  ]) {
    const t = timed(['我', prefix, prefix, second, third, '试试看。'])
    assert.deepEqual(
      extra(t).map((r) => [r.start, r.end, r.alternate]),
      [[2, 3, { start: 4, end: 4 }]],
      third,
    )
  }
  for (const parts of [
    ['下次', '下次', '下次', '下次', '来吧。'],
    ['请回答', '＂', '明晚', '明晚', '见。＂'],
  ]) {
    assert.deepEqual(extra(timed(parts)), [])
  }
})
test('a single false-start comma can close a take but other punctuation cannot', () => {
  const cases = ['本来', '我想去']
  for (const text of cases) {
    for (const comma of [',', '，']) {
      const t = timed([text + comma, text, '准备出发。'])
      assert.deepEqual(
        extra(t).map((r) => [r.start, r.end, r.alternate]),
        [[0, 0, { start: 1, end: 1 }]],
      )
    }
    for (const end of ['。', '!', '？', '！', '；'])
      assert.deepEqual(extra(timed([text + end, text, '出发。'])), [])
  }
})
test('model approval of one take must not combine with fillers on the other take', () => {
  const tokens = timed(['呃', '嗯', '呃嗯', '我们走。'])
  const model = [{ start: 2, end: 2, reason: 'model' }]
  for (const moreChinese of [false, true]) {
    const rows = roughItems(tokens, model, { moreChinese })
    const selected = selectRows(new Set(), rows, true)
    const after = edit(initial(tokens), roughAction(rows.filter((r) => selected.has(r.id))))
    assert.ok(!after.tokens[2].deleted || (!after.tokens[0].deleted && !after.tokens[1].deleted))
  }
})

test('refreshing a model scan cannot upgrade a bulk choice into consent for either copy', () => {
  const tokens = timed(['原来', '原来', '这里。'])
  for (const i of [0, 1]) {
    const prev = roughItems(tokens, [{ start: i, end: i, reason: 'model' }])
    const row = extra(tokens)[0]
    const next = [i === 0 ? row : otherTake(row)!]
    assert.equal(refreshSelection(prev, selectRows(new Set(), prev, true), next).size, 0)
    assert.equal(refreshSelection(next, new Set([next[0].id]), next).size, 1)
  }
})
test('a long repeat following a prohibition or a quote is never preselected', () => {
  for (const parts of [
    ['请记录', '＂', '祝大家身体健康。', '祝大家身体健康。', '＂', '这句话。'],
    ['请记录', '＇', '祝大家身体健康。', '祝大家身体健康。', '＇', '这句话。'],
    ['例句是', '“', '祝大家身体健康。', '祝大家身体健康。', '接着看。'],
    ['绝对不要', '忘记带钥匙。', '忘记带钥匙。', '就进不去了。'],
  ]) {
    const t = timed(parts)
    assert.equal(selectRows(new Set(), roughItems(t), true).size, 0, parts.join('|'))
  }
})

test('model hits on one side must cover exactly one whole copy and get manual approval', () => {
  const tokens = timed(['本来', '打算', '本来打算', '周末去。'])
  for (const [start, end] of [
    [0, 0],
    [1, 1],
    [2, 3],
  ]) {
    const model = [{ start, end, reason: 'partial or overlong' }]
    assert.deepEqual(roughItems(tokens, model), [])
    assert.equal(roughItems(tokens, model, options)[0].supplemental, true)
  }
  for (const [start, end] of [
    [0, 1],
    [2, 2],
  ]) {
    const rows = roughItems(tokens, [{ start, end, reason: 'one complete take' }], options)
    assert.equal(rows.length, 1)
    assert.deepEqual([rows[0].start, rows[0].end], [start, end])
    assert.equal(rows[0].reviewFirst, true)
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    assert.ok(otherTake(rows[0]))
  }
})
test('negated long phrases remain protected across word and character boundaries', () => {
  for (const lead of [
    ['绝对不', '要'],
    ['我没', '有'],
    ['我不', '是'],
    ['我不', '能'],
    ['他沒', '有，'],
  ]) {
    const a = timed([...lead, '忘记带钥匙。', '忘记带钥匙。', '就进不去了。'])
    assert.equal(selectRows(new Set(), roughItems(a), true).size, 0, lead.join('|'))
  }
})

test('quick fillers cannot punch matching holes in two adjacent phrases', () => {
  const t = timed(['那个', '人', '那个', '人', '来了。'])
  const allowed = new Set(['那个'])
  const guards = quickEditGuards(t)
  for (const i of [0, 2]) assert.equal(selectedFiller(t, i, allowed, guards), false)
  assert.deepEqual(roughItems(t, [], { fillers: [...allowed] }), [])
  const rows = roughItems(t, [], { moreChinese: true, fillers: [...allowed] })
  assert.equal(rows.length, 1)
  assert.ok(rows[0].supplemental && rows[0].reviewFirst)
})

test('a timed false start inside a connective is available only for individual review', () => {
  for (const [a, b] of [
    ['所', '有文件。'],
    ['自', '己决定。'],
    ['每', '個人都去。'],
    ['反', '正明天就出发。'],
    ['另', '外还有事。'],
    ['特', '别高兴。'],
    ['当', '然可以。'],
  ]) {
    const words = timed(['请先，', a, a, b])
    const rows = extra(words)
    assert.deepEqual(
      rows.map((r) => [r.start, r.end, r.reviewFirst, r.alternate]),
      [[1, 1, true, { start: 2, end: 2 }]],
      a,
    )
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    assert.deepEqual(roughItems(words), [])
  }
  for (const parts of [
    ['一', '所', '所', '有学生都喜欢的学校。'],
    ['他来', '自', '自', '己的家乡。'],
    ['想', '想', '办法。'],
    ['特别', '特别', '认真。'],
    ['我', '特', '特', '意来。'],
    ['他說，', '每', '每', '个人都要来。'],
    ['我', '反', '反', '复复地看。'],
    ['你好，', '另', '另外请听。'],
  ])
    assert.deepEqual(extra(timed(parts)), [], parts.join('|'))
})

test('the end of an ordinary word can be the first syllable of the next one', () => {
  for (const [before, syllable, after] of [
    ['然', '后', '来我们改了。'],
    ['來', '自', '己的選擇。'],
    ['已经出', '现', '在前面了。'],
    ['这个场', '所', '有东西都齐。'],
    ['对', '比', '较明显。'],
    ['应', '当', '然可以。'],
    ['并非理所当', '然', '后就知道了。'],
    ['每个场', '所', '以安全为先。'],
  ])
    assert.deepEqual(extra(timed([before, syllable, syllable, after])), [], before + syllable)
})

test('a clipped word is only proposed at a lexical boundary, even with full-width numbers', () => {
  for (const parts of [
    ['说清原', '因', '因', '为很重要。'],
    ['他有许', '可', '可', '以进入。'],
    ['我已经答', '应', '应', '该去。'],
    ['他们同意承', '包', '包', '括维护。'],
    ['这个模', '特', '特', '别高。'],
    ['作个比', '如', '如', '果要去。'],
    ['１２', '所', '所', '有学生都喜欢的学校。'],
  ])
    assert.deepEqual(extra(timed(parts)), [], parts.join('|'))
})

test('an isolated syllable can restart a longer word without enabling a bulk cut', () => {
  for (const [syllable, rest] of [
    ['经', '济方面。'],
    ['科', '学方面。'],
    ['工', '程方面。'],
    ['质', '量方面。'],
    ['技', '术方面。'],
  ]) {
    for (const ending of [[rest], [rest[0], rest.slice(1)]]) {
      const tokens = timed(['关于，', syllable, syllable, ...ending])
      const rows = extra(tokens)
      assert.equal(rows.length, 1, syllable + rest)
      const [row] = rows
      assert.deepEqual([row.start, row.end, row.reviewFirst], [1, 1, true])
      assert.deepEqual(row.alternate, { start: 2, end: 2 })
      assert.deepEqual(roughItems(tokens), [])
      assert.equal(selectRows(new Set(), rows, true).size, 0)
      const h = initial(tokens)
      assert.equal(edit(h, roughAction(rows)), h)
      const updated = edit(h, roughAction(rows, 0.3, { confirmedRepeats: [row.id] }))
      assert.deepEqual(
        updated.tokens.filter((t) => t.deleted).map((t) => t.text),
        [syllable],
      )
      assert.equal(
        updated.tokens
          .filter((t) => !t.deleted)
          .map((t) => t.text)
          .join(''),
        '关于，' + syllable + rest,
      )
      assert.deepEqual(edit(updated, { type: 'undo' }).tokens, tokens)
    }
  }
})

test('extra word starts respect conventional doubling, word endings and edit boundaries', () => {
  for (const parts of [
    ['这家店，', '好', '好', '吃饭。'],
    ['先', '想', '想', '办法。'],
    ['看', '看', '电影。'],
    ['慢', '慢', '学习。'],
    ['让他', '试', '试', '用这个。'],
    ['我', '单', '单', '纯纯地想。'],
    ['可以', '交', '交', '朋友。'],
    ['我已', '经', '经', '过这里。'],
    ['大学文', '科', '科', '学研究。'],
    ['他写，', '经', '经', '济方面。'],
    ['关于，', '经', '经济方面。'],
    ['今天，', '经', '经', '济如何？'],
    ['设计', '三', '三', '角形。'],
    ['关于，', '经', '经', '经', '济方面。'],
  ])
    assert.deepEqual(extra(timed(parts)), [], parts.join('|'))
  for (const patch of [
    { speaker: 'B' },
    { breakBefore: true },
    { protected: true },
    { deleted: true },
    { trim: { left: 0, right: 0, keep: 0 } },
    { waveCut: true },
    { reviewBefore: true },
  ]) {
    const tokens = timed(['关于，', '经', '经', '济方面。'])
    Object.assign(tokens[3], patch)
    assert.deepEqual(extra(tokens), [], JSON.stringify(patch))
  }
})

test('a repeated verb before its object and a shared noun ending need no extra suggestion', () => {
  for (const phrase of [
    '读读书',
    '寫寫字',
    '爬爬山',
    '弹弹琴',
    '遛遛狗',
    '开开车',
    '摆摆手',
    '游游泳',
    '帮帮忙',
    '握握手',
    '讲讲课',
    '填填表',
    '浇浇水',
    '扫扫地',
    '理理发',
    '听听歌',
    '試試用',
    '玩玩具',
  ]) {
    const parts = ['有空，', phrase[0], phrase[1], phrase[2] + '也不错。']
    assert.deepEqual(extra(timed(parts)), [], phrase)
  }
  for (const parts of [
    ['办公', '室', '室', '内很安静。'],
    ['李', '强', '强', '调安全。'],
    ['昨天。', '李', '强', '强', '调安全。'],
    ['主持人请王', '军', '军', '训后发言。'],
    ['会议结束，李', '强', '强', '调安全。'],
    ['介绍完毕。', '郁', '文', '文', '明天来。'],
    ['李', '文', '文', '明天来。'],
    ['王', '军', '军', '训刚结束。'],
    ['请看这', '本', '本', '子。'],
    ['这', '张', '张', '贴画。'],
    ['壹佰', '美', '美', '元。'],
    ['请', '帮', '帮', '忙。'],
    ['周末', '下', '下', '棋。'],
    ['请', '敲', '敲', '门。'],
    ['一起', '见', '见', '面。'],
    ['第叁', '章', '章', '节介绍。'],
    ['车', '站', '站', '台很宽。'],
    ['壹', '经', '经', '济指标。'],
    ['开', '开', '心', '心地走。'],
  ])
    assert.deepEqual(extra(timed(parts)), [], parts.join('|'))
})

test('model safeguards for both copies hold even when lexical review skips or prefers a longer match', () => {
  for (const parts of [
    ['关于'.repeat(40), '经', '经', '济方面。'],
    ['关于，', '经', '经', '济', '经', '济', '问题。'],
    ['有空，', '读，', '读', '书。'],
    ['请先，', '看', '看', '这里。'],
  ]) {
    const tokens = timed(parts)
    const suggestions = (a: number, b: number) => ({ start: a, end: b, reason: 'model' })
    for (const model of [[suggestions(1, 2)], [suggestions(1, 1), suggestions(2, 2)]]) {
      const rows = roughItems(tokens, model)
      assert.deepEqual(rows, [], parts.join('|'))
    }
    const rows = roughItems(tokens, [suggestions(1, 1)])
    assert.equal(rows[0]?.reviewFirst, true, parts.join('|'))
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    const h = initial(tokens)
    assert.equal(edit(h, roughAction(rows)), h)
  }
})

test('recover clipped clause starts and multiple subject hesitations for optional review only', () => {
  for (const [source, retained] of [
    ['我|我|我|觉|得|可以。', '我觉得可以。'],
    ['她|她|她|她|当时|在现场。', '她当时在现场。'],
    ['我|我|我觉得还不错。', '我觉得还不错。'],
    ['我們原本|我們原本計劃明天出發。', '我們原本計劃明天出發。'],
    ['我本来，|我本来打算去北京。', '我本来打算去北京。'],
    ['我们|打|算|我们打算拍一期节目。', '我们打算拍一期节目。'],
    ['昨天，|他们准备，|他们准备上线。', '昨天，他们准备上线。'],
    ['我|我|我|我|我|当时|很忙。', '我当时很忙。'],
  ]) {
    const list = timed(source.split('|'))
    const rows = extra(list)
    assert.equal(rows.length, 1, source)
    assert.equal(rows[0].reviewFirst, true)
    assert.equal(rows[0].alternate, undefined)
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    assert.deepEqual(roughItems(list), [])
    const result = edit(initial(list), roughAction(rows, 0.3, { confirmedRepeats: rows.map((r) => r.id) }))
    assert.equal(
      result.tokens
        .filter((t) => !t.deleted)
        .map((t) => t.text)
        .join(''),
      retained,
      source,
    )
    const model = [{ start: rows[0].end + 1, end: rows[0].end + 1, reason: 'candidate' }]
    assert.deepEqual(roughItems(list, model, options), rows)
  }
})
test('extra clause hints protect deliberate repetition, quotes, negation and uncertain timings', () => {
  for (const s of [
    '我|我|我|走。',
    '他|他|他|吗？',
    '我|我|我|不能去。',
    '他问，|我本来|我本来在哪？',
    '请告诉|我|我|我|觉得可以。',
    '他讲，|我本来|我本来打算走。',
    '第|一|一|一|名。',
    '我想去|我想去|我想去|南京。',
    '我|我|我|我们|当时|没去。',
    '现在，|“我们准备|我们准备开始。”',
    '我们准备|我们准备取消吗？',
    '我本来|我本来不准备买。',
    '这次。|我要|我要！',
  ])
    assert.deepEqual(extra(timed(s.split('|'))), [], s)
  for (const change of [
    { speaker: 'B' },
    { reviewBefore: true },
    { breakBefore: true },
    { deleted: true },
    { protected: true },
    { trim: { left: 0, right: 1, keep: 0 } },
  ]) {
    const list = timed(['我', '我', '我', '当时', '在场。'])
    Object.assign(list[2], change)
    assert.deepEqual(extra(list), [])
  }
})
test('an isolated subject before a joined time phrase leaves the entire second timestamp intact', () => {
  for (const source of [
    '我|我当时还在北京。',
    '我，|我已经准备好了。',
    '她|她現在開始錄音。',
    '你|你之前|也来过。',
    '我|我当|时还在北京。',
  ]) {
    const tokens = timed(source.split('|'))
    const rows = extra(tokens)
    assert.deepEqual(
      rows.map((r) => [r.start, r.end, r.reviewFirst, r.alternate]),
      [[0, 0, true, undefined]],
      source,
    )
    assert.deepEqual(roughItems(tokens), [])
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    const h = initial(tokens)
    assert.equal(edit(h, roughAction(rows)), h)
    const cut = edit(h, roughAction(rows, 0.3, { confirmedRepeats: [rows[0].id] }))
    assert.deepEqual(
      cut.tokens.filter((t) => !t.deleted),
      tokens.slice(1),
    )
    assert.deepEqual(edit(cut, { type: 'undo' }).tokens, tokens)
    assert.deepEqual(roughItems(tokens, [{ start: 1, end: 1, reason: 'model' }], options), rows)
  }
  for (const source of [
    '他|他当时没去。',
    '我|我当时去了吗？',
    '她说，|我|我当时在家。',
    '给|我|我之前的录音。',
    '我|我们已经准备好了。',
    '我|我的同事已经来了。',
    '我|我现在。',
    '我|我之前我之前说过。',
    '我|我之前|不去。',
    '我我当时在北京。',
    '“我|我之前见过。”',
  ])
    assert.deepEqual(extra(timed(source.split('|'))), [], source)
  for (const change of [
    { speaker: 'B' },
    { reviewBefore: true },
    { breakBefore: true },
    { waveCut: true },
    { deleted: true },
    { protected: true },
    { keep: 0.1 },
    { start: 0.1 },
    { end: 0.3 },
  ]) {
    const tokens = timed(['我', '我当时还在北京。'])
    Object.assign(tokens[1], change)
    assert.deepEqual(extra(tokens), [], JSON.stringify(change))
  }
})

test('repeated function words need a grammatical continuation and separate consent', () => {
  for (const source of [
    '我们|又|又|开始录了。',
    '项目|又|又|重新启动了。',
    '他|被|被|选中了。',
    '我|把|把|这段剪掉。',
    '他|才|才|知道这件事。',
    '我们|所|所|说的内容。',
    '像|像|我们这样。',
    '她|被|被|要|求|签字。',
    '我|给|给|他们发邮件。',
    '你|被|被|邀请参加节目。',
    '预算|又|又|比较紧张。',
    '我们|所|所|知道的内容。',
  ]) {
    const tokens = timed(source.split('|'))
    const start = source.startsWith('像') ? 0 : 1
    const rows = extra(tokens)
    assert.deepEqual(
      rows.map((r) => [r.start, r.end, r.reviewFirst]),
      [[start, start, true]],
      source,
    )
    assert.deepEqual(roughItems(tokens), [])
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    const h = initial(tokens)
    assert.equal(edit(h, roughAction(rows)), h)
    const cut = edit(h, roughAction(rows, 0.3, { confirmedRepeats: [rows[0].id] }))
    assert.deepEqual(
      cut.tokens.filter((t) => !t.deleted),
      tokens.filter((_, i) => i !== start),
    )
    assert.deepEqual(edit(cut, { type: 'undo' }).tokens, tokens)
    const model = [{ start, end: start + 1, reason: 'model' }]
    assert.deepEqual(roughItems(tokens, model, options), rows)
  }
})

test('short function word checks avoid emphasis, word boundaries, and unsafe completions', () => {
  for (const source of [
    '他|又|又|高又瘦。',
    '这|把|把|手很贵。',
    '一|把|把|这些书分好。',
    '他|被|被|子盖住了。',
    '这张照|像|像|我们吗？',
    '人|才|才|知道这件事。',
    '诊|所|所|说的内容。',
    '洁白的棉|被|被|选中了。',
    '老师说，|又|又|开始录了。',
    '我|又|又|不去了。',
    '我|把|把|这件事忘了吗？',
    '“被|被|要求签字。”',
    '昨天|又|又|又|开始了。',
    '我|又又|开始录了。',
    '我|又|又开始录了。',
    '我|又|又|开始|不|想说了。',
    '他|被|被|要求|别走。',
    '他|被|被|选|中|吗？',
    '给|给|给|他们。',
    '自|给|给|我带来安慰。',
    '他|被|被|告知下周再来。',
  ])
    assert.deepEqual(extra(timed(source.split('|'))), [], source)
  for (const change of [
    { speaker: 'B' },
    { breakBefore: true },
    { reviewBefore: true },
    { protected: true },
    { deleted: true },
    { waveCut: true },
    { keep: 0.1 },
    { trim: { left: 0, right: 0, keep: 0 } },
  ]) {
    for (const index of [1, 2, 3]) {
      const t = timed(['他', '被', '被', '选中了。'])
      Object.assign(t[index], change)
      assert.deepEqual(extra(t), [], JSON.stringify([index, change]))
    }
    const split = timed(['他', '被', '被', '要', '求', '签字。'])
    Object.assign(split[4], change)
    assert.deepEqual(extra(split), [], JSON.stringify(change))
  }
})

test('a familiar connective needs a short context and an untouched completion too', () => {
  for (const patch of [{ trim: { left: 0, right: 0, keep: 0 } }, { waveCut: true }, { keep: 0.2 }]) {
    const t = timed(['请先，', '所', '所', '有文件。'])
    Object.assign(t[3], patch)
    assert.deepEqual(extra(t), [])
  }
  assert.deepEqual(extra(timed(['请先'.repeat(32768), '所', '所', '有文件。'])), [])
})

test('identical phrases that contain a negation or 一 can be reviewed without touching real quantities', () => {
  for (const [parts, end] of [
    [['后来', '有一个', '有一个', '朋友来了。'], 1],
    [['他', '是', '一个', '是', '一个', '老师。'], 2],
    [['我', '不', '知道', '我', '不', '知道', '怎么回事。'], 2],
    [['他们', '没办法', '没办法', '去看电视。'], 1],
    [['引导了', '一些', '一些', '人去看。'], 1],
    [['我', '最近', '最近', '感觉很好。'], 1],
  ] as [string[], number][]) {
    const tokens = timed(parts)
    const more = extra(tokens)
    assert.equal(more.length, 1, parts.join('|'))
    assert.equal(more[0].reviewFirst, true)
    assert.equal(more[0].end, end, parts.join('|'))
    assert.equal(selectRows(new Set(), more, true).size, 0)
    assert.deepEqual(edit(initial(tokens), roughAction(more)).tokens, tokens)
  }
  for (const parts of [
    ['他们', '一个', '一个', '走进来。'],
    ['我们', '一步', '一步', '往前走。'],
    ['一共', '三十三', '三十三', '个人。'],
    ['付了', '一百块', '一百块', '给他。'],
    ['电话是', '一二三', '一二三', '四五六。'],
    ['他是', '第一名', '第一名', '真棒。'],
    ['我们', '星期一', '星期一', '去开会。'],
    ['电话是', '幺一一', '幺一一', '接线员。'],
    ['往前', '走一步', '走一步', '再停下。'],
    ['我们', '下周一', '下周一', '起床。'],
    ['价格', '就是一', '就是一', '百块钱。'],
    ['真的', '没有', '没有', '这回事。'],
    ['这里', '很多', '很多', '人来过。'],
    ['他说：', '我不要', '我不要', '回家。'],
  ])
    assert.deepEqual(extra(timed(parts)), [], parts.join('|'))
})

test('the wider phrases never change default proposals or replace a filler edit', () => {
  const filler = timed(['后来', '呃', '有一个', '呃', '有一个', '朋友来了。'])
  const found = roughItems(filler, [], { ...options, fillers: ['呃'] })
  assert.deepEqual(
    found.map((r) => [r.kind, r.start]),
    [
      ['filler', 1],
      ['repeat', 2],
      ['filler', 3],
    ],
  )
  const spoken = timed(['我', '不', '知道', '我', '不', '知道', '怎么回事。'])
  const hits = [{ start: 0, end: 2, reason: 'model' }]
  assert.deepEqual(filterModelRetakes(spoken, hits), hits)
  assert.deepEqual(roughItems(spoken), [])
})

/** Words with an explicit silence before some of them. */
function paced(parts: [string, number?][]) {
  let at = 0
  const words = parts.map(([text, gap = 0.05]) => {
    const start = at + gap
    at = start + 0.25 * Math.max(1, [...text].length)
    return { text, start, end: at, speaker: 'A' }
  })
  return tokenize(words, at + 0.2)
}
const texts = (tokens: Token[], a: number, b: number) =>
  tokens
    .slice(a, b + 1)
    .map((t) => t.text)
    .join('')

test('a restart after a hesitation or a short pause is offered for review, leaving the hesitation alone', () => {
  for (const [parts, take, bridge] of [
    [[['觉得'], ['头痛'], ['啊'], ['头痛'], ['真的', 0.05], ['难受。']], '头痛', '啊'],
    [[['就是'], ['这样'], ['嗯，'], ['这样'], ['处理。']], '这样', '嗯，'],
    [[['后来'], ['随后'], ['，'], ['随后'], ['在北京。']], '随后', '，'],
    [[['其实'], ['我们'], ['明天'], ['我们', 0.6], ['明天'], ['出发。']], '我们明天', ''],
    [[['很多'], ['免费'], ['呃', 0.5], ['免费', 0.5], ['开放。']], '免费', '呃'],
  ] as [[string, number?][], string, string][]) {
    const tokens = paced(parts)
    const rows = extra(tokens)
    const name = parts.map((p) => p[0]).join('|')
    assert.equal(rows.length, 1, name)
    const [row] = rows
    assert.equal(row.reviewFirst, true)
    assert.equal(texts(tokens, row.start, row.end), take)
    assert.equal(texts(tokens, row.alternate!.start, row.alternate!.end), take)
    assert.equal(texts(tokens, row.end + 1, row.alternate!.start - 1), bridge)
    assert.equal(roughItems(tokens, [], { fillers: [] }).filter((r) => r.kind === 'repeat').length, 0, name)
    const alternate = otherTake(row)!
    for (const chosen of [row, alternate]) {
      const after = edit(
        initial(tokens),
        roughAction([chosen], 0.3, { confirmedRepeats: [chosen.id] }),
      ).tokens
      assert.deepEqual(
        after.map((t) => !!t.deleted),
        tokens.map((_, i) => i >= chosen.start && i <= chosen.end),
      )
    }
  }
})

test('a filler between two takes keeps its own row and both can be applied', () => {
  const tokens = paced([['就是'], ['这样'], ['嗯'], ['这样'], ['处理。']])
  const rows = roughItems(tokens, [], { moreChinese: true, fillers: ['嗯'] })
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['repeat', 'filler'],
  )
})

test('distant, edited, uncertain, numeric or emphatic repeats are not joined across a break', () => {
  for (const parts of [
    [['其实'], ['车站'], ['车站', 1.2], ['出发。']],
    [['选了'], ['第一'], ['嗯'], ['第一'], ['名。']],
    [['这个'], ['非常'], ['啊'], ['非常'], ['重要。']],
    [['听到'], ['是', 0.05], ['是', 0.6], ['他。']],
    [['我们'], ['然后'], ['我们'], ['出发。']],
    [['他说'], ['快走'], ['！'], ['快走'], ['出去。']],
  ] as [string, number?][][])
    assert.deepEqual(extra(paced(parts)), [], parts.map((p) => p[0]).join('|'))
  const base = paced([['其实'], ['车站'], ['车站', 0.6], ['出发。']])
  assert.equal(extra(base).length, 1)
  const gap = base.findIndex((t, i) => i > 1 && t.kind === 'pause')
  for (const change of [
    { reviewBefore: true },
    { audible: true },
    { protected: true },
    { deleted: true },
    { keep: 0.2 },
  ])
    assert.deepEqual(extra(base.map((t, i) => (i === gap ? { ...t, ...change } : t))), [])
})

test('a comma after the first word of the second take leaves ordinary suggestions as they were', () => {
  const close = (line: string) => {
    let at = 0
    const words = line.split(' ').map((text) => {
      const start = at
      at += 0.2 * text.replace('，', '').length
      return { text, start, end: at, speaker: 'A' }
    })
    return tokenize(words, at)
  }
  const rows = (tokens: Token[], start?: number) =>
    roughItems(
      tokens,
      start === undefined ? [] : filterModelRetakes(tokens, [{ start, end: start, reason: 'm' }]),
    ).map((r) => [r.start, r.end, r.kind, !!r.reviewFirst])
  assert.deepEqual(rows(close('就是， 那个 嗯 那个， 嗯 嗯， 在')), [[2, 2, 'filler', false]])
  assert.deepEqual(rows(close('去 那个 那个， 在'), 1), [])
  assert.deepEqual(rows(close('在 我们 在， 我们 我们，'), 3), [[3, 3, 'repeat', false]])
})

test('a repeated phrase at the end of a sentence keeps the second timestamp and its punctuation', () => {
  for (const words of [
    ['我们需要', '讨论', '讨论'],
    ['我们需要', '讨', '论', '讨', '论', '。'],
    ['我们需要', '讨论', '讨论。'],
    ['会议安排在', '图书馆', '图书', '馆。', '明天见。'],
    ['他开始', '工作', '嗯', '工作。'],
    ['這是', '測試', '測試。'],
  ]) {
    const tokens = timed(words)
    const rows = extra(tokens)
    assert.equal(rows.length, 1, words.join('|'))
    assert.equal(rows[0].start, 1)
    assert.equal(rows[0].end, words[1] === '讨' ? 2 : 1)
    assert.equal(rows[0].reviewFirst, true)
    assert.equal(rows[0].alternate, undefined)
    assert.equal(selectRows(new Set(), rows, true).size, 0)
    assert.equal(roughItems(tokens, [], { fillers: [] }).length, 0)
  }
})

test('phrase endings respect emphasis, questions, quotations, pauses and distinct speakers', () => {
  for (const plain of [
    '我们需要|讨论|讨论？',
    '我们需要|讨论|讨论！',
    '工作|工作。',
    '他想|他想',
    '我说，|讨论|讨论。',
    '我们|非常|非常。',
    '老师|谢谢|谢谢。',
    '今晚|八点|八点。',
    '他想|试试|试试。',
    '我们|明天|明天|明天。',
    '我们|决定|决定|吗？',
    '我们|决定。|决定。',
    '我们|一定|一定。',
    '我们|不行|不行。',
    '她说“|工作|工作|”。',
    '我|想去|想去南京。',
    '你|加油|加油。',
  ])
    assert.deepEqual(extra(timed(plain.split('|'))), [], plain)
  for (const patch of [
    { speaker: 'B' },
    { protected: true },
    { breakBefore: true },
    { deleted: true },
    { reviewBefore: true },
  ]) {
    const t = timed(['我们需要', '讨论', '讨论。'])
    Object.assign(t[2], patch)
    assert.deepEqual(extra(t), [])
  }
})

test('a complete short sentence cannot become a clipped subject before the next sentence', () => {
  for (const parts of [
    ['我', '知道。', '我知道怎么做。'],
    ['我', '知', '道.', '我知道怎么做。'],
    ['他', '发', '现。', '他发现了问题。'],
    ['我', '我。', '我知道怎么做。'],
    ['我', '知道', '。', '我知道怎么做。'],
  ]) assert.deepEqual(extra(timed(parts)), [], parts.join('|'))
})
