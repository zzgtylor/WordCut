import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tokenize, buildPlan, transcript, edit, initial } from '../src/edl'
import { fromTrack } from '../src/sequence'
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
test('a dictionary never crosses voices, protected speech, deleted words, gaps, paragraphs or media-only clips', () => {
  const rules = parseTerms('word cut => WordCut')
  for (const patch of [
    { speaker: 'B' },
    { protected: true },
    { deleted: true },
    { kind: 'pause' as const, text: '' },
    { breakBefore: true },
    { mediaOnly: true },
  ]) {
    const t = tokens('word', 'cut')
    t[1] = { ...t[1], ...patch }
    assert.deepEqual(suggestTerms(t, rules), [])
  }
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
