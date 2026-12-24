import assert from 'node:assert/strict'
import { test } from 'node:test'
import 'fake-indexeddb/auto'
import { buildPlan, edit, initial, tokenize } from '../src/edl'
import { draftRevision, loadDraft, saveDraft } from '../src/drafts'
import { completeHistory, partialTokens } from '../src/partial'
import { openDocument, projectData, type Track } from '../src/project'

const words = [
  { text: 'Um,', start: 0, end: 0.3, speaker: 'A' },
  { text: 'hello.', start: 1, end: 60, speaker: 'A' },
]
const next = [
  { text: 'Welcome', start: 61, end: 62, speaker: 'Speaker 1' },
  { text: 'back.', start: 62.1, end: 63, speaker: 'Speaker 1' },
]
const partial = { seconds: 60, language: 'zh' } as const
function preview(duration = 64) {
  return initial(partialTokens(words, duration, partial.seconds))
}
const file = new File(['recording'], 'recording.mp4')
function track(duration = 64): Track {
  return {
    title: 'Interview',
    hash: 'media-sha',
    duration,
    name: file.name,
    file,
    demo: false,
    buffer: {
      sampleRate: 16000,
      numberOfChannels: 1,
      length: duration * 16000,
      duration,
      read: async () => [],
      peaks: new Float32Array(),
    },
  }
}

test('preview protects every unprocessed frame across short and long trailing gaps', () => {
  for (const duration of [60.001, 60.4, 60.6, 61, 150, 28800]) {
    const h = preview(duration)
    const tail = h.tokens.at(-1)!
    assert.equal(tail.protected, true)
    assert.equal(tail.end, duration)
    assert.equal(tail.start, 60)
    const shortened = edit(h, { type: 'shorten', indices: [3], keep: 0.3 })
    assert.equal(shortened, h)
    const cut = edit(h, { type: 'toggle', indices: [0, 1, 2, 3] })
    assert.deepEqual(buildPlan(cut.tokens, duration).clips, [{ start: 60, end: duration, offset: 0 }])
  }
  assert.deepEqual(preview(60).tokens, tokenize(words, 60))
  const early = partialTokens(words.slice(0, 1), 64, 60)
  assert.equal(early.length, 2)
  assert.equal(early[1].start, 0.3)
  assert.equal(early[1].protected, true)
})

test('continuation preserves edits, single-speaker renames and undo/redo across new words and pauses', () => {
  const named = edit(preview(), { type: 'rename', from: 'A', to: 'Host' })
  const cut = edit(named, { type: 'rough', indices: [0], gaps: [1], keep: 0.3 })
  const redone = edit(cut, { type: 'rename', from: 'Host', to: 'Sam' })
  const pending = edit(redone, { type: 'undo' })
  const h = edit(pending, { type: 'complete', history: completeHistory(pending, next, 64, 60) })
  assert.deepEqual(h.tokens.slice(0, 3), cut.tokens.slice(0, 3))
  assert.ok(h.tokens.every((t) => t.speaker === 'Host'))
  assert.equal(h.tokens[3].kind, 'pause')
  assert.equal(h.tokens[3].protected, undefined)
  assert.ok(edit(h, { type: 'redo' }).tokens.every((t) => t.speaker === 'Sam'))
  const uncut = edit(h, { type: 'undo' })
  assert.equal(uncut.tokens[0].deleted, false)
  assert.equal(uncut.tokens[1].keep, undefined)
  const original = edit(uncut, { type: 'undo' })
  assert.deepEqual(original.tokens, tokenize([...words, ...next.map((w) => ({ ...w, speaker: 'A' }))], 64))
  assert.deepEqual(edit(edit(original, { type: 'redo' }), { type: 'redo' }), h)
  assert.deepEqual(pending.tokens, cut.tokens)
})

test('empty, stale or malformed continuation leaves the original preview intact', () => {
  const before = preview()
  for (const more of [[], words, [{ ...next[0], text: ' ' }]]) {
    assert.throws(() => completeHistory(before, more, 64, 60))
  }
  assert.throws(() => completeHistory(before, next, 70, 60))
  assert.throws(() => completeHistory(before, next, 64, 50))
  assert.deepEqual(before, preview())
  const extended = completeHistory(preview(400), next, 400, 60)
  assert.ok(extended.tokens.at(-1)?.protected)
})

test('preview JSON requires a valid boundary and always rebuilds the tail guard', () => {
  const t = track(60.1)
  const h = edit(preview(60.1), { type: 'shorten', indices: [1], keep: 0.3 })
  const doc = JSON.parse(projectData({ ...t, partial }, h.tokens))
  assert.equal(doc.version, 3)
  const tail = doc.tokens.at(-1)
  tail.protected = false
  tail.deleted = true
  tail.keep = 0.03
  const reopened = openDocument(doc, t)
  assert.deepEqual(reopened.tokens, h.tokens)
  assert.deepEqual(reopened.partial, partial)
  assert.throws(() => openDocument({ ...doc, partial: undefined }, t))
  assert.throws(() => openDocument({ ...doc, version: 2 }, t))
  for (const marker of [
    null,
    { ...partial, language: 'fake' },
    { ...partial, seconds: 59 },
    { ...partial, seconds: 61 },
  ])
    assert.throws(() => openDocument({ ...doc, partial: marker }, t))
  const complete = completeHistory(h, [{ ...next[0], start: 60, end: 60.1 }], 60.1, 60)
  const full = JSON.parse(projectData(t, complete.tokens))
  assert.equal(full.version, 2)
  assert.deepEqual(openDocument(full, t).tokens, complete.tokens)
})

test('IndexedDB preview completion replaces geometry atomically, even for unchanged token count', async () => {
  for (const duration of [60.1, 64]) {
    const t = track(duration)
    const id = 'preview-' + duration
    const h = edit(preview(duration), { type: 'rename', from: 'A', to: 'Host' })
    const decode = async () => t
    const open = () => loadDraft(id, undefined, undefined, decode)
    await saveDraft(id, 0, { ...t, partial }, h)
    const restored = await open()
    assert.deepEqual(restored.track.partial, partial)
    assert.deepEqual(restored.history, h)
    await assert.rejects(saveDraft(id, 1, t, restored.history))
    assert.equal(draftRevision((await open()).history), 1)
    const more = duration === 64 ? next : [{ ...next[0], start: 60, end: duration }]
    const full = completeHistory(restored.history, more, duration, 60)
    if (duration !== 64) assert.equal(full.tokens.length, h.tokens.length)
    await saveDraft(id, 1, t, full)
    await assert.rejects(saveDraft(id, 1, { ...t, partial }, h))
    const latest = await open()
    assert.equal(latest.track.partial, undefined)
    assert.equal(draftRevision(latest.history), 2)
    assert.deepEqual(latest.history, full)
    assert.ok(edit(latest.history, { type: 'undo' }).tokens.every((x) => x.speaker === 'A'))
  }
})

test('unreadable voice at the end of a preview stays marked after the rest is transcribed', () => {
  const heard = [{ text: 'one', start: 1, end: 2, speaker: 'A', reviewAfter: true }]
  const tokens = partialTokens(heard, 90, 60)
  assert.equal(tokens.at(-1)!.protected, true)
  const rest = [{ text: 'two', start: 63, end: 64, speaker: 'A' }]
  const joined = (list: typeof tokens) =>
    completeHistory({ tokens: list, undo: [], redo: [] }, rest, 90, 60).tokens.find(
      (t) => t.kind === 'pause' && t.start === 2,
    )
  assert.equal(joined(tokens)?.reviewBefore, true)
  const quiet = partialTokens([{ ...heard[0], reviewAfter: undefined }], 90, 60)
  assert.equal(joined(quiet)?.reviewBefore, undefined)
})

test('a preview draft from the withdrawn Small model opens and can be saved again', async () => {
  const id = 'preview-small'
  await saveDraft(id, 0, { ...track(), partial: { ...partial, model: 'base' } }, preview())
  const request = indexedDB.open('wordcut-drafts')
  const db = await new Promise<IDBDatabase>((resolve) => {
    request.onsuccess = () => resolve(request.result)
  })
  await new Promise((resolve) => {
    const drafts = db.transaction('drafts', 'readwrite').objectStore('drafts')
    const get = drafts.get(id)
    get.onsuccess = () => {
      const row = get.result
      assert.equal(row.partial.model, 'base')
      drafts.put({ ...row, partial: { ...row.partial, model: 'small' } }).onsuccess = resolve
    }
  })
  db.close()
  const open = () => loadDraft(id, undefined, undefined, async () => track())
  const { history, track: restored } = await open()
  assert.equal(restored.partial?.model, 'base')
  const next = edit(history, { type: 'toggle', indices: [0] })
  await saveDraft(id, 1, restored, next)
  assert.deepEqual((await open()).history, next)
})
