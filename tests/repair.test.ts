import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPlan, edit, initial, tokenize, transcript, type Token, type Word } from '../src/edl'
import { repairWindow, replaceWindow, previewPlan } from '../src/repair'
import type { AudioSource } from '../src/source'
import { fromTrack, validateArrangement } from '../src/sequence'
import { markers } from '../src/studio'
import { delivery } from '../src/delivery'
import { language, setLanguage } from '../src/i18n'
const voice = (text: string, start: number, end: number, speaker = 'Host'): Word => ({
  text,
  start,
  end,
  speaker,
})
const before = tokenize([voice('Keep', 0, 1), voice('wrong', 1, 3, 'Guest'), voice('end', 3, 4)], 4)
function source(): AudioSource {
  return {
    sampleRate: 1000,
    numberOfChannels: 1,
    length: 4000,
    duration: 4,
    peaks: new Float32Array(),
    async read(a, b) {
      return [Float32Array.from({ length: b - a }, (_, i) => i + a)]
    },
  }
}
test('a repair can read only the selected PCM, not neighboring words, and cancels on invalid requests', async () => {
  const win = repairWindow(source(), before, 1, 1)
  assert.equal(win.duration, 2)
  assert.equal(win.length, 2000)
  assert.deepEqual(Array.from((await win.read(0, 3))[0]), [1000, 1001, 1002])
  assert.deepEqual(Array.from((await win.read(1998, 2000))[0]), [2998, 2999])
  await assert.rejects(win.read(-1, 1))
  await assert.rejects(win.read(1999, 2001))
  assert.throws(() => repairWindow(source(), before, 2, 1))
})
test('replacement keeps speaker names, paragraph breaks, other cuts and source alignment, with undo', async () => {
  const t = before.slice()
  t[0] = { ...t[0], deleted: true }
  t[1] = { ...t[1], breakBefore: true }
  const out = await replaceWindow(source(), t, 1, 1, [voice('two', 0, 1), voice('words', 1, 2)])
  assert.equal(out[0], t[0])
  assert.equal(out[3], t[2])
  assert.deepEqual(
    out.slice(1, 3).map((t) => [t.start, t.end, t.speaker]),
    [
      [1, 2, 'Guest'],
      [2, 3, 'Guest'],
    ],
  )
  assert.ok(out[1].breakBefore)
  assert.deepEqual(buildPlan(out, 4), buildPlan(t, 4))
  const after = edit(initial(t), { type: 'compose', document: fromTrack(out, 4) })
  assert.deepEqual(edit(after, { type: 'undo' }).tokens, t)
  assert.match(transcript(after.tokens), /two words/)
})
test('retranscribing the same word keeps its chapter in the editor and delivery ZIP', async () => {
  const marked = edit(initial(before), { type: 'chapter', index: 1, label: 'Part Two' })
  const out = await replaceWindow(source(), marked.tokens, 1, 1, [voice('wrong', 0, 2)])
  const plan = buildPlan(out, 4)
  assert.deepEqual(markers(out, plan), [{ title: 'Part Two', index: 1, time: 1 }])
  const zip = Buffer.from(await (await delivery(out, plan)).arrayBuffer())
  assert.ok(zip.includes('chapters.txt'))
  assert.ok(zip.includes('00:01 Part Two'))
})
test('a repair starting in silence keeps chapter times across word splits, outside cuts and undo', async () => {
  const tokens = tokenize(
    [voice('Cut', 0, 0.5), voice('Old', 1, 2), voice('Other', 2, 3), voice('End', 3, 4)],
    4,
  )
  tokens[0].deleted = true
  tokens[2].chapter = 'One'
  tokens[3].chapter = 'Two'
  tokens[4].chapter = 'Outro'
  const out = await replaceWindow(source(), tokens, 1, 3, [
    voice('New', 0.5, 1),
    voice('words', 1, 1.5),
    voice('Changed', 1.5, 2.5),
  ])
  const doc = fromTrack(out, 4)
  validateArrangement(doc, [4])
  const after = edit(initial(tokens), { type: 'compose', document: doc })
  const plan = buildPlan(after.tokens, 4)
  assert.deepEqual(plan.cuts, [{ start: 0, end: 0.5 }])
  assert.deepEqual(markers(after.tokens, plan), [
    { title: 'One', index: 2, time: 0.5 },
    { title: 'Two', index: 4, time: 1.5 },
    { title: 'Outro', index: 5, time: 2.5 },
  ])
  assert.deepEqual(edit(after, { type: 'undo' }).tokens, tokens)
})
test('a moved, merged, silent or ambiguous chapter start blocks the repair with retry instructions', async (t) => {
  const previous = language()
  t.after(() => setLanguage(previous, false))
  const marked = edit(initial(before), { type: 'chapter', index: 1, label: 'Part Two' })
  const original = structuredClone(marked.tokens)
  for (const lang of ['zh', 'en'] as const) {
    setLanguage(lang, false)
    for (const words of [
      [voice('First', 0, 1), voice('Late', 1.001, 4)],
      [voice('Merged', 0, 4)],
      [voice('First', 0, 1), voice('After pause', 2, 4)],
      [voice('First', 0, 1), voice('A', 1, 2), voice('B', 1, 4)],
    ]) {
      await assert.rejects(
        replaceWindow(source(), marked.tokens, 0, 2, words),
        lang === 'zh' ? /避开章节标记/ : /without crossing a chapter/i,
      )
      assert.deepEqual(marked.tokens, original)
    }
  }
})
test('a flagged gap or media-only marker can be transcribed without moving the next word', async () => {
  const t = tokenize([voice('First', 0, 1), voice('Last', 3, 4)], 4)
  t[1].audible = true
  const out = await replaceWindow(source(), t, 1, 1, [voice('yes', 0.5, 1.5)])
  assert.equal(out[2].start, 1.5)
  assert.equal(out[2].end, 2.5)
  assert.equal(out[1].audible, true)
  assert.equal(out[4], t[2])
  validateArrangement(fromTrack(out, 4), [4])
  const raw = before.slice()
  raw[1] = { ...before[1], mediaOnly: true }
  const spoken = await replaceWindow(source(), raw, 1, 1, [voice('real', 0, 2)])
  assert.ok(!spoken[1].mediaOnly)
  assert.match(transcript(spoken), /real/)
})
test('repair never discards an existing cut or overlapping dialogue and fails closed on silence, cancellation and corrupt timings', async () => {
  for (const patch of [
    { deleted: true },
    { protected: true },
    { kind: 'pause', text: '', keep: 0.2 },
  ] as const) {
    const t = before.slice()
    t[1] = { ...t[1], ...patch } as Token
    assert.throws(() => repairWindow(source(), t, 0, 2))
  }
  await assert.rejects(replaceWindow(source(), before, 1, 1, []))
  await assert.rejects(replaceWindow(source(), before, 1, 1, [voice('bad', 0, 2.3)]))
  await assert.rejects(replaceWindow(source(), before, 1, 1, [voice('a', 0, 1)], AbortSignal.abort()))
  assert.equal(before[1].text, 'wrong')
})
test('preview windows crop edited time and preserve source offsets across edits', () => {
  const p = buildPlan(
    before.map((t, i) => ({ ...t, deleted: i === 1 })),
    4,
  )
  assert.deepEqual(previewPlan(p, 0.5, 1.5), {
    clips: [
      { start: 0.5, end: 1, offset: 0 },
      { start: 3, end: 3.5, offset: 0.5, noBorrow: true },
    ],
    cuts: [{ start: 1, end: 3 }],
    total: 1,
  })
  // Starting at or inside the post-cut clip has no preceding cut in the preview window, so omit noBorrow/soft
  assert.deepEqual(previewPlan(p, 1, 1.5).clips, [{ start: 3, end: 3.5, offset: 0 }])
  assert.deepEqual(previewPlan(p, 1.2, 1.8).clips, [{ start: 3.2, end: 3.8, offset: 0 }])
  const withSoft = {
    total: 2,
    cuts: [{ start: 1, end: 3 }],
    clips: [
      { start: 0, end: 1, offset: 0 },
      { start: 3, end: 4, offset: 1, soft: 0.08 },
    ],
  }
  assert.deepEqual(previewPlan(withSoft, 1.2, 1.8).clips, [{ start: 3.2, end: 3.8, offset: 0 }])
  assert.equal(previewPlan(p, -1, 20).total, 2)
  assert.equal(previewPlan(p, 1, 1).total, 0)
})
