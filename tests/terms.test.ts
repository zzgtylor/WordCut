import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tokenize, buildPlan, transcript, edit, initial } from '../src/edl'
import { fromTrack } from '../src/sequence'
import { delivery } from '../src/delivery'
import { markers } from '../src/studio'
import { parseTerms, suggestTerms, applyTerms, saveTerms, loadTerms } from '../src/terms'
const tokens = (...words: string[]) =>
  tokenize(
    words.map((text, i) => ({ text, speaker: 'A', start: i, end: i + 1 })),
    words.length,
  )

test('glossary accepts bilingual tab, => and arrow pairs, ignores identical entries and pinpoints conflicts', () => {
  assert.deepEqual(parseTerms('  沉默 => 陈默\r\nword cut\tWordCut\n AI → AI\n GPU → 显卡  '), [
    { from: '沉默', to: '陈默' },
    { from: 'word cut', to: 'WordCut' },
    { from: 'GPU', to: '显卡' },
  ])
  assert.deepEqual(parseTerms(''), [])
  for (const line of ['xxx', 'a => ', 'a => b => c', 'NAME => A\nname => B', 'a => ' + 'A'.repeat(121)])
    assert.throws(() => parseTerms(line))
})
test('replace a repeated Chinese name across words, combine only the affected spans and apply once', () => {
  const t = tokens('欢迎', '沉', '默', '。', '沉默', '先生')
  const changes = suggestTerms(t, parseTerms('沉默 => 陈默'))
  assert.deepEqual(
    changes.map((x) => [x.first, x.last, x.to]),
    [
      [1, 2, '陈默'],
      [4, 4, '陈默'],
    ],
  )
  const out = applyTerms(t, changes)
  assert.equal(out.length, 5)
  assert.equal(out[0], t[0])
  assert.equal(out[4], t[5])
  assert.deepEqual([out[1].start, out[1].end, out[1].originalText], [1, 3, '沉默'])
  assert.deepEqual(buildPlan(out, 6), buildPlan(t, 6))
  assert.match(transcript(out), /欢迎陈默。陈默先生/)
  const h = edit(initial(t), { type: 'compose', document: fromTrack(out, 6) })
  assert.deepEqual(edit(h, { type: 'undo' }).tokens, t)
  assert.equal(applyTerms(t, changes.slice(1))[1].text, '沉')
})
test('match longest first, preserve punctuation and literal replacement text, and never cascade within the same batch', () => {
  const t = tokens('WORD', 'cut,', 'Word Cut is not WordCutting', 'ABC, abc; 1ABC', 'A+B', 'ABC')
  const changes = suggestTerms(
    t,
    parseTerms('word => WRONG\nword cut => WordCut\nwordcut => wrong again\nabc => ABC!\nA+B => $10'),
  )
  const out = applyTerms(t, changes)
  assert.deepEqual(
    out.map((t) => t.text),
    ['WordCut,', 'WordCut is not WordCutting', 'ABC!, ABC!; 1ABC', '$10', 'ABC!'],
  )
  assert.equal(
    changes.reduce((a, c) => a + c.count, 0),
    6,
  )
  assert.equal(suggestTerms(tokens('WordCut'), parseTerms('wordcut => WordCut')).length, 0)
})
test('do not add a second accent to a decomposed brand name during batch replacement', () => {
  const t = tokens('Nestle\u0301, NESTLE!')
  const changes = suggestTerms(t, parseTerms('Nestle => Nestlé'))
  assert.equal(applyTerms(t, changes)[0].text, 'Nestle\u0301, Nestlé!')
  assert.equal(changes[0].count, 1)
})
test('a chapter added after preview blocks stale merges ending at or spanning the chapter', () => {
  const t = tokens('Word', 'cut', 'again')
  const marked = edit(initial(t), { type: 'chapter', index: 1, label: 'Middle' }).tokens
  for (const pair of ['Word cut => WordCut', 'Word cut again => Repeat']) {
    const rules = parseTerms(pair)
    const pending = suggestTerms(t, rules)
    assert.equal(pending.length, 1)
    assert.throws(() => applyTerms(marked, pending))
    assert.deepEqual(suggestTerms(marked, rules), [])
  }
})
test('shorter matches on both sides of a chapter keep its original time in the delivery ZIP', async () => {
  const t = tokens('Word', 'cut', 'New', 'York')
  t[2].chapter = 'Middle'
  const rules = parseTerms('Word cut New York => Wrong\nWord cut => WordCut\nNew York => NYC')
  const out = applyTerms(t, suggestTerms(t, rules))
  assert.deepEqual(
    out.map((w) => [w.text, w.start, w.end]),
    [
      ['WordCut', 0, 2],
      ['NYC', 2, 4],
    ],
  )
  const plan = buildPlan(out, 4)
  assert.deepEqual(plan, buildPlan(t, 4))
  assert.deepEqual(markers(out, plan), [{ index: 1, time: 2, title: 'Middle' }])
  const zip = await (await delivery(out, plan)).text()
  assert.match(zip, /chapters\.txt/)
  assert.match(zip, /00:02 Middle/)
})
test('a merge keeps review warnings at the beginning and end of the corrected speech', () => {
  const t = tokenize(
    [
      { text: 'Say', speaker: 'A', start: 0, end: 1 },
      { text: 'Word', speaker: 'A', start: 1.1, end: 2, reviewBefore: true },
      { text: 'cut', speaker: 'A', start: 2, end: 3, reviewAfter: true },
    ],
    3.1,
  )
  const out = applyTerms(t, suggestTerms(t, parseTerms('Word cut => WordCut')))
  assert.equal(out[1].text, 'WordCut')
  assert.equal(out[1].reviewBefore, true)
  assert.equal(out[1].reviewAfter, true)
  assert.deepEqual(out[2], t[3])
})
test('preview and apply both respect word locks, speaker changes, breaks and audio boundaries', () => {
  const rules = parseTerms('word cut => WordCut')
  const pending = suggestTerms(tokens('word', 'cut'), rules)
  for (const patch of [
    { speaker: 'B' },
    { protected: true },
    { deleted: true },
    { kind: 'pause' as const, text: '' },
    { breakBefore: true },
    { mediaOnly: true },
    { reviewBefore: true, start: 1.1 },
    { leadIn: 0.1, start: 1.1 },
  ]) {
    const t = tokens('word', 'cut')
    t[1] = { ...t[1], ...patch }
    assert.deepEqual(suggestTerms(t, rules), [])
    assert.throws(() => applyTerms(t, pending))
  }
  const tail = tokens('word', 'cut')
  tail[0].reviewAfter = true
  assert.deepEqual(suggestTerms(tail, rules), [])
  assert.throws(() => applyTerms(tail, pending))
  const before = tokens('Word Cut')
  before[0].originalText = 'Werd Kut'
  const corrected = applyTerms(before, suggestTerms(before, rules))
  assert.equal(corrected[0].originalText, 'Werd Kut')
  assert.throws(() => applyTerms(tokens('an unrelated sentence'), suggestTerms(before, rules)))
})
test('explicit save supports clearing the local dictionary without touching other preferences', () => {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key),
  }
  saveTerms('John => Joan', storage)
  assert.equal(loadTerms(storage), 'John => Joan')
  assert.throws(() => saveTerms('invalid', storage))
  assert.equal(loadTerms(storage), 'John => Joan')
  saveTerms('', storage)
  assert.equal(map.size, 0)
  assert.equal(
    loadTerms({
      getItem() {
        throw Error()
      },
    }),
    '',
  )
  assert.throws(() =>
    saveTerms('name => target', {
      setItem() {
        throw Error()
      },
      removeItem() {},
    }),
  )
})
