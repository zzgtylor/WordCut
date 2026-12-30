import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlan, tokenize } from '../src/edl'
import {
  collectCutMatchIndices,
  findMatches,
  planMatchReplacements,
  quickStepIndex,
  rematch,
  resumeMatch,
  stepMatch,
} from '../src/matches'
import { fromTrack, validateArrangement } from '../src/sequence'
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

test('planMatchReplacements handles single-token substrings, punctuation, repeated hits, and targeted single replacement while preserving timings', () => {
  const base = words('林夏说', '“内部备注。”', '他说林夏和林夏都来了。', 'Hello   world!')
  base[0].unsure = true
  base[0].chapter = '开场'

  // Single-token substring replacement preserves audio timing, chapter, originalText, and clears unsure
  const sub = planMatchReplacements(base, '林夏', '林霞')
  assert.equal(sub.count, 3)
  assert.equal(sub.skipped, 0)
  assert.equal(sub.firstIndex, 0)
  assert.equal(sub.tokens[0].text, '林霞说')
  assert.equal(sub.tokens[0].originalText, '林夏说')
  assert.equal(sub.tokens[0].unsure, undefined)
  assert.equal(sub.tokens[0].chapter, '开场')
  assert.equal(sub.tokens[0].start, 0)
  assert.equal(sub.tokens[0].end, 1)
  assert.equal(sub.tokens[2].text, '他说林霞和林霞都来了。')
  assert.equal(sub.tokens[2].originalText, '他说林夏和林夏都来了。')
  validateArrangement(fromTrack(sub.tokens, 4), [4])

  // Leading/trailing punctuation and internal whitespace preserved
  const punct = planMatchReplacements(base, '内部备注', '公开说明')
  assert.equal(punct.count, 1)
  assert.equal(punct.tokens[1].text, '“公开说明。”')
  const spaced = planMatchReplacements(base, 'WORLD', 'friends')
  assert.equal(spaced.count, 1)
  assert.equal(spaced.tokens[3].text, 'Hello   friends!')
  validateArrangement(fromTrack(spaced.tokens, 4), [4])

  // Targeted single replacement inside a token with two hits replaces only the targeted hit
  const hits = findMatches(base, '林夏', false)
  assert.equal(hits.length, 3)
  const onlySecondInCue = planMatchReplacements(base, '林夏', '林霞', { target: hits[2] })
  assert.equal(onlySecondInCue.count, 1)
  assert.equal(onlySecondInCue.firstIndex, 2)
  assert.equal(onlySecondInCue.tokens[0].text, '林夏说')
  assert.equal(onlySecondInCue.tokens[2].text, '他说林夏和林霞都来了。')
  validateArrangement(fromTrack(onlySecondInCue.tokens, 4), [4])

  // Empty replacement or empty query is a safe no-op
  assert.equal(planMatchReplacements(base, '林夏', '   ').count, 0)
  assert.equal(planMatchReplacements(base, '', '林霞').count, 0)
})

test('planMatchReplacements rewrites multi-char Chinese names across tokens with equal or different lengths without losing audio', () => {
  // 1. Equal unit count: ['林', '夏'] -> '林霞' and ['林', '夏。'] -> '林霞'
  const pair = words('欢迎', '林', '夏。', '到来')
  const sameLen = planMatchReplacements(pair, '林夏', '林霞')
  assert.equal(sameLen.count, 1)
  assert.equal(sameLen.skipped, 0)
  assert.equal(sameLen.firstIndex, 1)
  assert.equal(sameLen.tokens.length, 4)
  assert.deepEqual(
    sameLen.tokens.map((t) => [t.text, t.start, t.end, t.originalText]),
    [
      ['欢迎', 0, 1, undefined],
      ['林', 1, 2, undefined],
      ['霞。', 2, 3, '夏。'],
      ['到来', 3, 4, undefined],
    ],
  )
  validateArrangement(fromTrack(sameLen.tokens, 4), [4])
  assert.deepEqual(buildPlan(sameLen.tokens, 4), buildPlan(pair, 4))

  // 2. Different unit count: ['林', '夏'] -> '欧阳夏' (longer) and ['New', 'York', 'City'] -> 'NYC' (shorter)
  const longerSource = words('请', '林', '夏', '发言')
  const longer = planMatchReplacements(longerSource, '林夏', '欧阳夏')
  assert.equal(longer.count, 1)
  assert.equal(longer.skipped, 0)
  assert.equal(longer.firstIndex, 1)
  assert.deepEqual(
    longer.tokens.map((t) => [t.text, t.start, t.end, t.originalText]),
    [
      ['请', 0, 1, undefined],
      ['欧阳夏', 1, 3, '林夏'],
      ['发言', 3, 4, undefined],
    ],
  )
  validateArrangement(fromTrack(longer.tokens, 4), [4])
  assert.deepEqual(buildPlan(longer.tokens, 4), buildPlan(longerSource, 4))

  const shorterSource = words('Visit', 'New', 'York', 'City', 'soon')
  const shorter = planMatchReplacements(shorterSource, 'new york city', 'NYC')
  assert.equal(shorter.count, 1)
  assert.deepEqual(
    shorter.tokens.map((t) => [t.text, t.start, t.end, t.originalText]),
    [
      ['Visit', 0, 1, undefined],
      ['NYC', 1, 4, 'New York City'],
      ['soon', 4, 5, undefined],
    ],
  )
  validateArrangement(fromTrack(shorter.tokens, 5), [5])
  assert.deepEqual(buildPlan(shorter.tokens, 5), buildPlan(shorterSource, 5))
})

test('planMatchReplacements skips deleted, protected, mediaOnly, pause-spanning, and speaker-crossing matches', () => {
  const tokens = words('林夏', '林夏', '林夏', '林', '夏', '林', '夏', '林夏')
  tokens[0].deleted = true
  tokens[1].protected = true
  tokens[2].mediaOnly = true
  // Pause between tokens 3 and 4: insert a pause token or speaker change
  tokens[4].speaker = 'B' // speaker crossing on ['林', '夏'] at 3..4
  const withPause = [
    ...tokens.slice(0, 6),
    { kind: 'pause' as const, text: '', speaker: 'A', start: 6, end: 6.5, deleted: false },
    ...tokens.slice(6).map((t) => ({ ...t, start: t.start + 0.5, end: t.end + 0.5 })),
  ]

  const res = planMatchReplacements(withPause, '林夏', '林霞')
  // Only the final retained unlocked token (originally index 7, now index 8) should be replaced!
  // Skipped: deleted (0), protected (1), speaker-change (3..4), pause-spanning (5..7)
  assert.equal(res.count, 1)
  assert.equal(res.skipped, 4)
  assert.equal(res.firstIndex, 8)
  assert.equal(res.tokens[0].text, '林夏')
  assert.equal(res.tokens[1].text, '林夏')
  assert.equal(res.tokens[2].text, '林夏')
  assert.equal(res.tokens[8].text, '林霞')
  validateArrangement(fromTrack(res.tokens, 8.5), [8.5])

  // Explicit target on mediaOnly token is also skipped safely
  const mediaTarget = planMatchReplacements(withPause, '林夏', '林霞', { target: { anchor: 2, edge: 2 } })
  assert.equal(mediaTarget.count, 0)
  assert.equal(mediaTarget.skipped, 1)

  // includeDeleted: true allows replacing pure-deleted unlocked words while keeping deleted: true
  const incDel = planMatchReplacements(withPause, '林夏', '林霞', { includeDeleted: true })
  assert.equal(incDel.count, 2)
  assert.equal(incDel.tokens[0].text, '林霞')
  assert.equal(incDel.tokens[0].deleted, true)
})

test('quickStepIndex cycles and wraps across doubtful words, contiguous cut runs, and chapters', () => {
  const t = words('w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8')
  // Doubtful words: 1 (active), 3 (deleted -> excluded), 4 (protected -> excluded), 6 (already corrected -> excluded), 7 (active)
  t[1].unsure = true
  t[3].unsure = true
  t[3].deleted = true
  t[4].unsure = true
  t[4].protected = true
  t[6].unsure = true
  t[6].originalText = 'raw6'
  t[7].unsure = true

  assert.deepEqual(quickStepIndex(t, 'doubt', -1, 1), { index: 1, total: 2, ordinal: 1 })
  assert.deepEqual(quickStepIndex(t, 'doubt', 1, 1), { index: 7, total: 2, ordinal: 2 })
  assert.deepEqual(quickStepIndex(t, 'doubt', 7, 1), { index: 1, total: 2, ordinal: 1 })
  assert.deepEqual(quickStepIndex(t, 'doubt', 1, -1), { index: 7, total: 2, ordinal: 2 })
  assert.deepEqual(quickStepIndex(t, 'doubt', 7, -1), { index: 1, total: 2, ordinal: 1 })

  // Contiguous cut runs: make [2, 3] one cut run and [5, 6] a second cut run -> total: 2 targets (indices 2 and 5)
  t[2].deleted = true
  t[5].deleted = true
  t[6].deleted = true
  assert.deepEqual(quickStepIndex(t, 'cut', -1, 1), { index: 2, total: 2, ordinal: 1 })
  assert.deepEqual(quickStepIndex(t, 'cut', 2, 1), { index: 5, total: 2, ordinal: 2 })
  assert.deepEqual(quickStepIndex(t, 'cut', 3, 1), { index: 5, total: 2, ordinal: 2 })
  assert.deepEqual(quickStepIndex(t, 'cut', 5, 1), { index: 2, total: 2, ordinal: 1 })
  // Stepping backward from inside a multi-word cut run [2, 3] jumps to previous cut (wraps to 5), never stuck on 2
  assert.deepEqual(quickStepIndex(t, 'cut', 3, -1), { index: 5, total: 2, ordinal: 2 })
  assert.deepEqual(quickStepIndex(t, 'cut', 5, -1), { index: 2, total: 2, ordinal: 1 })

  // Chapters: 0 (retained), 2 (deleted), 8 (retained)
  t[0].chapter = 'Intro'
  t[2].chapter = 'Cut chapter'
  t[8].chapter = 'Outro'
  assert.deepEqual(quickStepIndex(t, 'chapter', -1, 1, false), { index: 0, total: 2, ordinal: 1 })
  assert.deepEqual(quickStepIndex(t, 'chapter', 0, 1, false), { index: 8, total: 2, ordinal: 2 })
  assert.deepEqual(quickStepIndex(t, 'chapter', 0, 1, true), { index: 2, total: 3, ordinal: 2 })
  assert.deepEqual(quickStepIndex(t, 'chapter', 0, -1, false), { index: 8, total: 2, ordinal: 2 })

  // Empty cases return null
  const clean = words('a', 'b')
  assert.equal(quickStepIndex(clean, 'doubt', 0, 1), null)
  assert.equal(quickStepIndex(clean, 'cut', 0, 1), null)
  assert.equal(quickStepIndex(clean, 'chapter', 0, 1), null)
})

test('collectCutMatchIndices collects only full-word retained unlocked matches and skips partial compound or protected hits', () => {
  const list = words('其实', '其实就是', '其实，', '其实', '其实', '其', '实', '结尾')
  list[3].protected = true
  list[4].deleted = true

  const res = collectCutMatchIndices(list, '其实')
  // Full matches: index 0 ('其实'), index 2 ('其实，'), and indices 5..6 (['其', '实']) -> 3 matches, 4 token indices
  // Skipped: index 1 ('其实就是' partial sub-word) and index 3 (protected); index 4 is already deleted
  assert.deepEqual(res, {
    indices: [0, 2, 5, 6],
    matches: 3,
    skipped: 2,
  })

  // Pause-spanning match has partial flag and is skipped rather than cutting across a gap
  const withGap = [
    list[5],
    { kind: 'pause' as const, text: '', speaker: 'A', start: 6, end: 6.5, deleted: false },
    { ...list[6], start: 6.5, end: 7.5 },
  ]
  assert.deepEqual(collectCutMatchIndices(withGap, '其实'), {
    indices: [],
    matches: 0,
    skipped: 1,
  })

  assert.deepEqual(collectCutMatchIndices(list, '   '), {
    indices: [],
    matches: 0,
    skipped: 0,
  })
})

for (const boundary of [{ speaker: 'B' }, { breakBefore: true }]) {
  test('bulk cut skips ' + JSON.stringify(boundary), () => {
    const tokens = words('我不', '同意', '书', '已经签了。')
    Object.assign(tokens[2], boundary)
    assert.deepEqual(collectCutMatchIndices(tokens, '同意书'), { indices: [], matches: 0, skipped: 1 })
  })
}
test('a deleted prefix cannot consume a retained replacement', () => {
  const tokens = words('人', '人', '人', '都有权利。')
  tokens[0].deleted = true
  const result = planMatchReplacements(tokens, '人人', '每人')
  assert.equal(result.count, 1)
  assert.equal(result.firstIndex, 1)
  assert.equal(result.tokens[0].deleted, true)
  tokens[2].breakBefore = true
  assert.equal(planMatchReplacements(tokens, '人人', '每人').count, 0)
})
