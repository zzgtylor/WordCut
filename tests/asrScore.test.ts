import test from 'node:test'
import assert from 'node:assert/strict'
import {
  align,
  errorRate,
  missedNumbers,
  numbersIn,
  regions,
  speakerShare,
  units,
} from '../scripts/asrScore'

test('spoken and written forms of the same number compare as equal', () => {
  for (const [a, b] of [
    ['1959年', '一九五九年'],
    ['1990 年', '1990年'],
    ['1990 年', '一九九零年'],
    ['12000年前', '一万两千年前'],
    ['120000 年', '十二万年'],
    ['他有3000人', '他有三千人'],
    ['1,200 米', '一千二百米'],
    ['105个', '一百零五个'],
    ['12%', '百分之十二'],
    ['2.5倍', '二点五倍'],
    ['200万', '两百万'],
    ['10010', '一万零一十'],
    ['8:30', '八点三十'],
    ['8:05', '八点零五'],
    ['1,2,3', '一、二、三'],
    ['1.5万元', '15000元'],
    ['一点五万元', '一万五千元'],
    ['1.25亿', '125000000'],
    ['0.5亿', '五千万'],
    ['十二点五万', '125,000'],
    ['1.23456万', '一点二三四五六万'],
    ['共100，50人', '共一百，五十人'],
    ['有3，5个', '有三五个'],
    ['1,234,567', '一百二十三万四千五百六十七'],
    ['8:00', '八点'],
    ['20世纪90年代', '二十世纪九十年代'],
  ])
    assert.deepEqual(units(a), units(b), a)
  assert.notDeepEqual(units('13个'), units('30个'))
})

test('punctuation, case and transcript tags do not count, Latin words count once', () => {
  assert.deepEqual(units('你好，<sil>Hello World！'), ['你', '好', 'hello', 'world'])
})

test('alignment separates substitutions, deletions and insertions', () => {
  const r = align([...'今天天气好'], [...'今天气好啊'])
  assert.deepEqual([r.sub, r.del, r.ins, r.n], [0, 1, 1, 5])
  const s = align([...'北京'], [...'背景'])
  assert.deepEqual([s.sub, s.del, s.ins], [2, 0, 0])
  assert.deepEqual(s.pairs, [
    ['北', '背'],
    ['京', '景'],
  ])
  assert.deepEqual([align([], ['啊']).ins, align(['啊'], []).del], [1, 1])
})

test('the error rate pools clips by length and its interval contains it', () => {
  const clips = [
    { sub: 1, del: 0, ins: 0, n: 10 },
    { sub: 0, del: 0, ins: 0, n: 90 },
  ]
  const r = errorRate(clips)
  assert.equal(r.rate, 0.01)
  assert.ok(r.low <= 0.01 && r.high >= 0.01)
  assert.deepEqual(errorRate(clips), r)
})

test('numbers are found once in either written form', () => {
  assert.deepEqual(numbersIn('1959年有三千人，占12%'), ['一九五九', '三千', '百分之十二'])
  assert.deepEqual(numbersIn('有一些人一起去'), [])
})

test('speech regions join close segments and mark simultaneous voices', () => {
  const r = regions([
    { start: 0, end: 1, speaker: 'A', text: '你好' },
    { start: 1.2, end: 2, speaker: 'B', text: '嗯' },
    { start: 4, end: 6, speaker: 'A', text: '开始' },
    { start: 5, end: 7, speaker: 'B', text: '好的' },
  ])
  assert.deepEqual(
    r.map((x) => [x.start, x.end, x.text, x.overlap]),
    [
      [0, 2, '你好嗯', false],
      [4, 7, '开始好的', true],
    ],
  )
})

test('a number inside a longer or different number is not a match', () => {
  assert.deepEqual(missedNumbers('12人', '112人'), ['十二'])
  assert.deepEqual(missedNumbers('12人', '12%的人'), ['十二'])
  assert.deepEqual(missedNumbers('投资1.5亿元', '投资1.5万元'), ['一亿五千万'])
  assert.deepEqual(missedNumbers('1.5亿元', '一点五亿元'), [])
  assert.deepEqual(missedNumbers('12人和12人', '十二人'), ['十二'])
  assert.deepEqual(missedNumbers('1959年有三千人', '一九五九年有3000人'), [])
})

test('speech that was never transcribed lowers the speaker score', () => {
  const segments = [
    { start: 0, end: 60, speaker: 'A', text: '甲' },
    { start: 60, end: 100, speaker: 'B', text: '乙' },
    { start: 90, end: 100, speaker: 'A', text: '甲' },
  ]
  const share = speakerShare(segments, [
    { start: 0, end: 30, group: 0 },
    { start: 60, end: 70, group: 1 },
    { start: 70, end: 80, group: 0 },
  ])
  // Overlapping speech at 90–100 s has no single right answer.
  assert.deepEqual(
    [share.all, share.covered, share.right].map((x) => Math.round(x)),
    [90, 50, 40],
  )
  assert.deepEqual([share.groups, share.people], [2, 2])
})
