import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize } from '../src/edl'
import { findMatches, rematch, resumeMatch, stepMatch } from '../src/matches'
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

test('after a hidden cut, next and previous continue from the cut instead of skipping a match', () => {
  const p = words('x', 'a', 'x', 'b', 'x', 'c', 'x')
  const all = findMatches(p, 'x', false)
  assert.equal(stepMatch(all, all[1], 1), 2)
  assert.equal(stepMatch(all, all[1], -1), 0)
  assert.equal(stepMatch(all, all[3], 1), 0)
  assert.equal(stepMatch(all, all[0], -1), 3)
  p[2].deleted = true
  const left = findMatches(p, 'x', false)
  assert.equal(left.length, 3)
  // The word at token 2 is gone. Next is token 4 and previous is token 0.
  assert.equal(left[stepMatch(left, all[1], 1)].anchor, 4)
  assert.equal(left[stepMatch(left, all[1], -1)].anchor, 0)
  assert.equal(stepMatch([], all[1], 1), -1)
  assert.equal(stepMatch(left, undefined, 1), 0)
})
test('stepping visits every repeated hit inside one long cue', () => {
  const p = words('先前', '面包店面包店。', '面包店')
  const hits = findMatches(p, '面包店', true)
  assert.equal(stepMatch(hits, hits[0], 1), 1)
  assert.equal(stepMatch(hits, hits[1], 1), 2)
  assert.equal(stepMatch(hits, hits[2], -1), 1)
})
test('showing or hiding cuts resumes at the same hit or its nearest neighbor', () => {
  const cue = words('先前', '面包店面包店。', '面包店')
  const from = findMatches(cue, '面包店', true)[1]
  assert.equal(resumeMatch(findMatches(cue, '面包店', false), from), 1)
  const p = words('x', 'a', 'x', 'b', 'x', 'c', 'x')
  const last = findMatches(p, 'x', true)[3]
  p[6].deleted = true
  // Nothing follows the removed last hit. Stay near the end, not at the start.
  assert.equal(resumeMatch(findMatches(p, 'x', false), last), 2)
  assert.equal(resumeMatch([], last), -1)
  assert.equal(resumeMatch(findMatches(p, 'x', false), undefined), 0)
})
test('stepping reaches every hit in a token made of punctuation', () => {
  const hits = findMatches(words('!!', 'b', 'aaa'), '!', true)
  assert.equal(hits.length, 2)
  assert.equal(stepMatch(hits, hits[0], 1), 1)
  assert.equal(stepMatch(hits, hits[1], -1), 0)
})
