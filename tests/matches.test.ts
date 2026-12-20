import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize } from '../src/edl'
import { findMatches, rematch } from '../src/matches'
const words = (...text: string[]) =>
  tokenize(
    text.map((text, i) => ({ text, speaker: 'A', start: i, end: i + 1 })),
    text.length,
  )
test('partial hits are explicit while full words ignore trailing punctuation', () => {
  const parts = words('Hello', 'the bakery.', '面包店面包店。')
  assert.deepEqual(findMatches(parts, 'HELLO the bakery', true), [{ anchor: 0, edge: 1 }])
  assert.deepEqual(findMatches(parts, 'bakery', true), [
    { anchor: 1, edge: 1, partial: { offset: 3, length: 6 } },
  ])
  assert.deepEqual(findMatches(parts, '面包店', true), [
    { anchor: 2, edge: 2, partial: { offset: 0, length: 3 } },
    { anchor: 2, edge: 2, partial: { offset: 3, length: 3 } },
  ])
  assert.deepEqual(findMatches(words('内部备注。'), '内部备注', true), [{ anchor: 0, edge: 0 }])
  assert.deepEqual(findMatches(words('💡 idea'), 'idea', true), [
    { anchor: 0, edge: 0, partial: { offset: 2, length: 4 } },
  ])
})
test('rematching a repeated hit follows its original offset after timing changes', () => {
  const original = words('先前', '面包店面包店。', '然后')
  const matches = findMatches(original, '面包店', true)
  const split = words('先前', '面', '包', '店', '面', '包', '店。', '然后')
  assert.deepEqual(rematch(split, 1, 6, matches[1].partial!), { anchor: 4, edge: 6 })
  assert.equal(rematch(split, 1, 5, matches[1].partial!), null)
  assert.ok(findMatches(words('！！好！！'), '！', true).every((m) => m.partial))
  assert.deepEqual(findMatches(words('！！好！！'), '好', true), [{ anchor: 0, edge: 0 }])
})
test('mixed visible and hidden matches preserve the distinction between removed and retained words', () => {
  const p = words('hel', 'lo', 'there')
  p[0].deleted = true
  assert.deepEqual(findMatches(p, 'hello', true), [{ anchor: 0, edge: 1, mixed: true }])
  assert.equal(findMatches(p, 'ello', true)[0].mixed, true)
  assert.equal(findMatches(p, 'hel', true)[0].mixed, undefined)
  p[1].deleted = true
  assert.equal(findMatches(p, 'hello', true)[0].mixed, undefined)
  p[0].deleted = false
  assert.equal(findMatches(p, 'helthere', false)[0].mixed, true)
})
test('a match spanning an unlabelled pause or a hidden edit also needs scope review', () => {
  const p = words('One', 'hidden', 'two')
  p[1].deleted = true
  assert.ok(findMatches(p, 'one two', false)[0].partial)
  assert.equal(findMatches(p, 'one two', true).length, 0)
  p[1] = { ...p[1], kind: 'pause', text: '', deleted: false }
  assert.ok(findMatches(p, 'one two', true)[0].partial)
})
