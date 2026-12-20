import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlan, edit, initial, tokenize } from '../src/edl'
import { fromTrack, validateArrangement } from '../src/sequence'
import { cutDetails, tuneCut } from '../src/trim'
import { applyReview, scanEdges, reviewClip } from '../src/cutReview'
import type { AudioSource } from '../src/source'

function session() {
  const tokens = tokenize(
    ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((text, i) => ({ text, start: i, end: i + 1, speaker: 'Host' })),
    7,
  )
  for (const i of [1, 2, 4, 6]) tokens[i].deleted = true
  return fromTrack(tokens, 7)
}

test('a restored group affects only its own cuts, works at EOF and undoes as a single decision', () => {
  const doc = session()
  doc.tokens = tuneCut(doc.tokens, 7, 0, 21, -33)
  doc.tokens = tuneCut(doc.tokens, 7, 1, 42, -65)
  const cuts = cutDetails(doc.tokens, 7)
  assert.equal(cuts.length, 3)
  assert.equal(applyReview(doc, new Map()), doc)
  assert.equal(
    applyReview(
      doc,
      new Map([
        [0, 'accept'],
        [2, 'accept'],
      ]),
    ),
    doc,
  )
  const next = applyReview(
    doc,
    new Map([
      [0, 'restore'],
      [1, 'accept'],
      [2, 'restore'],
    ]),
  )
  validateArrangement(next, [7])
  assert.deepEqual(
    next.tokens.filter((t) => t.deleted).map((t) => t.text),
    ['E'],
  )
  assert.deepEqual(buildPlan(next.tokens, 7).cuts, [{ start: 4.042, end: 4.935 }])
  assert.equal(next.tokens[1].trim, undefined)
  assert.equal(next.tokens[2].trim, undefined)
  assert.equal(doc.tokens[2].deleted, true)
  const h = edit(initial(doc.tokens), { type: 'compose', document: next })
  const undone = edit(h, { type: 'undo' })
  assert.deepEqual(undone.tokens, doc.tokens)
  assert.deepEqual(edit(undone, { type: 'redo' }).tokens, next.tokens)
  assert.throws(() => applyReview(doc, new Map([[3, 'restore']])))
})
test('shortened room tone and wave-only cuts restore without modifying neighbouring speech', () => {
  const t = tokenize(
    [
      { text: 'A', speaker: 'A', start: 0, end: 1 },
      { text: 'B', speaker: 'A', start: 2, end: 3 },
      { text: 'C', speaker: 'A', start: 4, end: 5 },
    ],
    5,
  )
  t[1].keep = 0.25
  t[3].waveCut = true
  t[3].deleted = true
  const doc = fromTrack(t, 5)
  const next = applyReview(
    doc,
    new Map([
      [0, 'restore'],
      [1, 'restore'],
    ]),
  )
  assert.equal(buildPlan(next.tokens, 5).total, 5)
  assert.equal(next.tokens[1].keep, undefined)
  assert.equal(next.tokens[3].waveCut, true)
  assert.equal(next.tokens[3].deleted, false)
  assert.equal(next.tokens[2], doc.tokens[2])
  validateArrangement(next, [5])
})
test('seam previews use only neighbouring retained material and can audition the original when every word was cut', () => {
  const doc = session()
  for (const index of [0, 1, 2]) {
    const before = reviewClip(doc, index, true)
    const after = reviewClip(doc, index, false)
    assert.ok(before.total > after.total)
    assert.ok(after.total > 0 && after.total <= 2.4 + 1e-7)
    assert.ok(
      after.clips.every(
        (p) => !buildPlan(doc.tokens, 7).cuts.some((c) => p.end > c.start && p.start < c.end),
      ),
    )
  }
  doc.tokens.forEach((t) => (t.deleted = true))
  assert.equal(reviewClip(doc, 0, false).total, 0)
  assert.equal(reviewClip(doc, 0, true).total, 7)
  assert.equal(buildPlan(applyReview(doc, new Map([[0, 'restore']])).tokens, 7).total, 7)
})
test('batch scan changes only approved proposals, skips tuned groups, and stops on cancellation', async () => {
  const doc = session()
  doc.tokens = tuneCut(doc.tokens, 7, 1, 23, -41)
  const rate = 8000
  const source: AudioSource = {
    numberOfChannels: 1,
    sampleRate: rate,
    peaks: new Float32Array(),
    duration: 7,
    length: rate * 7,
    read: async (a, b) => [
      Float32Array.from({ length: b - a }, (_, j) => {
        const t = (a + j) / rate
        return (t >= 1.03 && t < 1.16) || (t >= 2.84 && t < 2.96) ? 0 : 0.15
      }),
    ],
  }
  const controller = new AbortController()
  let done = 0
  const found = await scanEdges(doc, source, controller.signal, (n: number) => (done = n))
  assert.equal(done, 3)
  assert.deepEqual([...found.keys()], [0])
  assert.equal(applyReview(doc, new Map(), found), doc)
  const next = applyReview(doc, new Map([[0, 'accept']]), found)
  assert.deepEqual(next.tokens[4], doc.tokens[4])
  assert.equal(doc.tokens[1].trim, undefined)
  const cuts = buildPlan(next.tokens, 7).cuts
  assert.ok(cuts[0].start > 1 && cuts[0].end < 3)
  assert.deepEqual(
    buildPlan(applyReview(doc, new Map([[0, 'restore']]), found).tokens, 7).cuts,
    cuts.slice(1),
  )
  await assert.rejects(
    scanEdges(doc, source, controller.signal, () => controller.abort()),
    { name: 'AbortError' },
  )
})
