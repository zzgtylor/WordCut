import assert from 'node:assert/strict'
import { test } from 'node:test'
import 'fake-indexeddb/auto'
import { doubtful, nextDoubt } from '../src/doubt'
import { edit, initial, tokenize, type Token } from '../src/edl'
import { loadDraft, saveDraft } from '../src/drafts'
import { alignedWords, mergeWindow, type Chunk } from '../src/localAsrAudio'
import { openDocument, projectData, type Track } from '../src/project'
import { recognizeWindow } from '../src/recognize'
import { applyTiming, fineTiming, replaceText } from '../src/textTiming'

const whole = { start: 0, end: 30, from: 0, to: 30 }
const words = [
  { text: '我们', start: 0, end: 0.5, speaker: 'A' },
  { text: '取', start: 0.5, end: 0.8, speaker: 'A', unsure: true },
  { text: '北京。', start: 0.8, end: 1.5, speaker: 'A' },
  { text: '好', start: 3, end: 3.5, speaker: 'A', unsure: true },
]
const track: Track = {
  title: 'Talk',
  hash: 'a'.repeat(64),
  duration: 4,
  name: 'talk.wav',
  file: new File(['recording'], 'talk.wav'),
  demo: false,
  buffer: {
    sampleRate: 16000,
    numberOfChannels: 1,
    length: 64000,
    duration: 4,
    read: async () => [],
    peaks: new Float32Array(),
  },
}
const marks = (tokens: readonly Token[]) => tokens.filter(doubtful).map((t) => t.text)

test('doubt survives a second reading, alignment and the seam between two windows', async () => {
  // The last seconds are silent, so the rest stands out as voice.
  const samples = Float32Array.from({ length: 20 * 16000 }, (_, i) =>
    i >= 16 * 16000 ? 0 : i % 2 ? 0.1 : -0.1,
  )
  const chunk = (text: string, a: number, b: number, unsure?: true): Chunk => ({
    text,
    timestamp: [a, b],
    ...(unsure ? { unsure } : {}),
  })
  const { chunks } = await recognizeWindow(samples, undefined, async (s) =>
    s.length === samples.length
      ? { text: '头尾', chunks: [chunk('头', 0, 2), chunk('尾', 12, 16)] }
      : { text: '中', chunks: [chunk('中', 1, 9, true)] },
  )
  assert.deepEqual(
    chunks.map((c) => [c.text, !!c.unsure]),
    [
      ['头', false],
      ['中', true],
      ['尾', false],
    ],
  )
  const out = alignedWords(
    [chunk('一', 1, 1.5), chunk('二', 19, 19.5, true), chunk('。', 19.5, 20)],
    whole,
    'A',
  )
  assert.deepEqual(
    out.map((w) => [w.text, w.unsure]),
    [
      ['一', undefined],
      ['二。', true],
    ],
  )
  // Two pieces on the same tick become one word. Either can be wrong.
  const joined = alignedWords([chunk('三', 5, 5, true), chunk('四', 5, 5.4)], whole, 'A')
  assert.deepEqual(
    joined.map((w) => [w.text, w.unsure]),
    [['三四', true]],
  )
  mergeWindow(out, [{ text: '三', start: 21, end: 21.5, speaker: 'A', unsure: true }], 20)
  assert.deepEqual(
    out.map((w) => !!w.unsure),
    [false, true, true],
  )
})

test('a correction settles the doubt and undo brings it back', () => {
  const h = initial(tokenize(words, 4))
  assert.deepEqual(marks(h.tokens), ['取', '好'])
  const fixed = edit(h, { type: 'correct', index: 1, to: '去' })
  assert.deepEqual(marks(fixed.tokens), ['好'])
  assert.deepEqual(marks(edit(fixed, { type: 'undo' }).tokens), ['取', '好'])
  assert.deepEqual(marks(edit(h, { type: 'toggle', indices: [1] }).tokens), ['好'])
})

test('words joined or timed by hand keep the doubt only while nobody checked the text', () => {
  const doc = { tokens: tokenize(words, 4), sequence: [{ asset: 0, start: 0, end: 4 }] }
  assert.deepEqual(marks(replaceText(doc, 0, 1, '我们去').tokens), ['好'])
  const parts = fineTiming(doc, 0, 1)
  assert.deepEqual(marks(applyTiming(doc, 0, 1, parts).tokens), ['取', '好'])
})

test('drafts and project files keep the doubt and refuse a broken mark', async () => {
  const h = edit(initial(tokenize(words, 4)), { type: 'correct', index: 1, to: '去' })
  await saveDraft('unsure', 0, track, h)
  const { history } = await loadDraft('unsure', undefined, undefined, async () => track)
  assert.deepEqual(history, h)
  assert.deepEqual(marks(edit(history, { type: 'undo' }).tokens), ['取', '好'])

  const file = JSON.parse(projectData(track, h.tokens))
  assert.deepEqual(openDocument(file, track).tokens, h.tokens)
  const joined = {
    ...track,
    assets: [track],
    sequence: [{ asset: 0, start: 0, end: 4 }],
  }
  const v5 = JSON.parse(projectData(joined, h.tokens))
  assert.deepEqual(openDocument(v5, track).tokens, h.tokens)
  v5.tokens[1].unsure = 'yes'
  assert.throws(() => openDocument(v5, track))
})

test('checking goes to the next doubtful word and starts over after the last', () => {
  const tokens = tokenize(words, 4)
  assert.deepEqual(nextDoubt(tokens, -1), { index: 1, count: 2 })
  assert.deepEqual(nextDoubt(tokens, 1), { index: 4, count: 2 })
  assert.deepEqual(nextDoubt(tokens, 4), { index: 1, count: 2 })
  assert.equal(nextDoubt(tokenize([words[0]], 4), -1), undefined)
})

test('a corrected word stays settled when its timing is refined', () => {
  for (const [from, to] of [
    ['三四', '三是'],
    ['ship it', 'shipped it'],
  ]) {
    const h = initial(tokenize([{ text: from, start: 0, end: 2, speaker: 'A', unsure: true }], 4))
    const doc = { tokens: h.tokens, sequence: [{ start: 0, end: 4, asset: 0 }] }
    const fixed = replaceText(doc, 0, 0, to)
    assert.deepEqual(marks(fixed.tokens), [])
    assert.deepEqual(marks(applyTiming(fixed, 0, 0, fineTiming(fixed, 0, 0)).tokens), [])
  }
})

test('saving a doubtful word unchanged confirms it, and undo brings the mark back', () => {
  const h = initial(tokenize(words, 4))
  const doc = { tokens: h.tokens, sequence: [{ start: 0, end: 4, asset: 0 }] }
  const at = h.tokens.findIndex((t) => t.text === '取')
  const checked = replaceText(doc, at, at, '取')
  assert.deepEqual(marks(checked.tokens), ['好'])
  assert.deepEqual({ ...h.tokens[at], unsure: undefined }, { ...checked.tokens[at], unsure: undefined })
  const done = edit(h, { type: 'compose', document: checked, focus: at })
  assert.deepEqual(marks(done.tokens), ['好'])
  assert.deepEqual(marks(edit(done, { type: 'undo' }).tokens), ['取', '好'])
  // Nothing to confirm, nothing to undo.
  assert.equal(replaceText(checked, at, at, '取'), checked)
})

test('a word whose audio is locked can be confirmed too, also from a saved draft', async () => {
  const h = initial(tokenize(words, 4).map((t) => ({ ...t, protected: true })))
  const done = edit(h, { type: 'correct', index: 1, to: '取' })
  assert.deepEqual(marks(done.tokens), ['好'])
  await saveDraft('confirmed', 0, track, done)
  const { history } = await loadDraft('confirmed', undefined, undefined, async () => track)
  const back = edit(history, { type: 'undo' })
  assert.deepEqual(back.tokens, h.tokens)
  assert.deepEqual(edit(back, { type: 'redo' }).tokens, done.tokens)
  assert.equal(edit(done, { type: 'correct', index: 1, to: '取' }), done)
})

test('correcting one word of a passage settles the whole passage', () => {
  const tokens = tokenize(
    ['我', '取', '被', '京'].map((text, i) => ({
      text,
      start: i,
      end: i + 1,
      speaker: 'A',
      unsure: i === 1 || i === 2,
    })),
    4,
  )
  const doc = { tokens, sequence: [{ start: 0, end: 4, asset: 0 }] }
  for (const text of ['我取被京', '我去被京', '我去了北京'])
    assert.deepEqual(marks(replaceText(doc, 0, 3, text).tokens), [], text)
})

test('an already saved draft keeps a confirmation, and also its undo', async () => {
  const reopen = async () => (await loadDraft('again', undefined, undefined, async () => track)).history
  const h = initial(tokenize(words, 4))
  await saveDraft('again', 0, track, h)
  const done = edit(h, { type: 'correct', index: 1, to: '取' })
  await saveDraft('again', 1, track, done)
  assert.deepEqual(await reopen(), done)
  // The same the other way round, from a script that was stored without the mark.
  await saveDraft('fresh', 0, track, done)
  const back = edit(done, { type: 'undo' })
  await saveDraft('fresh', 1, track, back)
  assert.deepEqual((await loadDraft('fresh', undefined, undefined, async () => track)).history, back)
})
