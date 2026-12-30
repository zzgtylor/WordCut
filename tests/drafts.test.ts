import { strict as assert } from 'node:assert'
import { test, beforeEach, type TestContext } from 'node:test'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { edit, initial, tokenize } from '../src/edl'
import {
  checkDraftRevision,
  deleteDraft,
  draftMessage,
  draftRevision,
  editsOnly,
  latestDraft,
  listDrafts,
  loadDraft,
  NeedsOriginal,
  saveDraft,
} from '../src/drafts'
import { fromTrack } from '../src/sequence'
import { textOf } from '../src/terms'
import { fineTiming, applyTiming, replaceText } from '../src/textTiming'
import { draftWriter } from '../src/useDrafts'
import { fingerprint, openDocument, projectData, type Track } from '../src/project'
import { setLanguage } from '../src/i18n'

const file = new File(['voice data'], 'interview.mov', { type: 'video/quicktime', lastModified: 123456 })
function track(): Track {
  return {
    file,
    name: file.name,
    title: 'Interview',
    hash: 'fake-hash',
    duration: 5,
    demo: false,
    buffer: {
      sampleRate: 24000,
      numberOfChannels: 1,
      length: 120000,
      duration: 5,
      read: async () => [],
      peaks: new Float32Array(),
    },
  }
}
function history() {
  const tokens = tokenize(
    [
      { start: 0, end: 1, text: 'a', speaker: 'A' },
      { start: 2, end: 5, text: 'b', speaker: 'B' },
    ],
    5,
  )
  return initial(tokens)
}
async function decode(
  source: File,
  demo: boolean,
  _signal?: AbortSignal,
  _onStatus?: (s: string) => void,
  cachedHash?: string,
) {
  assert.equal(cachedHash, track().hash)
  assert.equal(source.name, file.name)
  assert.equal(source.type, file.type)
  assert.equal(source.lastModified, file.lastModified)
  assert.equal(await source.text(), 'voice data')
  return { ...track(), file: source, demo }
}
function open(id: string) {
  return loadDraft(id, undefined, undefined, decode)
}

test('timed mixed-script words and corrected units retain separators and spelling after autosave', async () => {
  const asset = track()
  for (const [i, label] of ['打开 WordCut 试一试。', 'Hello,world!', 'Привет мир', '新名字'].entries()) {
    const raw = i === 3 ? 'test' : label
    const tokens = tokenize([{ speaker: 'A', start: 0, end: 5, text: raw }], 5)
    const base = fromTrack(tokens, 5)
    const doc = raw === label ? base : replaceText(base, 0, 0, label)
    const next = applyTiming(doc, 0, 0, fineTiming(doc, 0, 0))
    const h = edit(initial(tokens), { type: 'compose', document: next })
    const id = 'timing' + i
    await saveDraft(id, 0, asset, h)
    const opened = await open(id)
    const got = opened.history!
    assert.equal(textOf(got.tokens, 0, got.tokens.length - 1), label)
    assert.equal(textOf(got.tokens, 0, got.tokens.length - 1, true), raw)
    assert.equal(edit(got, { type: 'undo' }).tokens[0].text, raw)
  }
})

async function rawStore(name: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('wordcut-drafts', 1)
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const db = req.result
      const data = db.transaction([name], 'readonly').objectStore(name).getAll()
      data.onsuccess = () => resolve(data.result)
      data.onerror = () => reject(data.error)
      db.close()
    }
  })
}

beforeEach(async () => {
  setLanguage('zh')
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('wordcut-drafts')
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Open IndexedDB connection leaked.'))
  })
})

test('empty draft library does not fabricate a project', async () => {
  assert.equal(await latestDraft(), null)
})

test('restores File, speaker names, shortened pauses, mixed edits, and both stacks', async () => {
  const first = edit(history(), { type: 'rename', from: 'A', to: 'Sam' })
  const second = edit(first, { type: 'shorten', indices: [1], keep: 0.27 })
  const third = edit(second, { type: 'toggle', indices: [2] })
  const fourth = edit(third, { type: 'undo' })
  const t = { ...track(), demo: true, demoLang: 'en' as const }
  assert.equal(await saveDraft('one', 0, t, first), 1)
  assert.equal(await saveDraft('one', 1, { ...t, title: 'Renamed' }, fourth), 2)
  const recovered = await latestDraft(undefined, undefined, decode)
  assert.ok(recovered)
  assert.equal(recovered.draftId, 'one')
  assert.equal(recovered.track.title, 'Renamed')
  assert.equal(recovered.track.demoLang, 'en')
  assert.deepEqual(recovered.history, fourth)
  assert.equal(draftRevision(recovered.history), 2)
  assert.deepEqual(edit(recovered.history, { type: 'redo' }), third)
  const undid = edit(recovered.history, { type: 'undo' })
  assert.deepEqual(undid.tokens, first.tokens)
  assert.deepEqual(edit(undid, { type: 'undo' }).tokens, history().tokens)
})

test('media deduplicates across drafts, remains until last reference, and is excluded from listing', async () => {
  await saveDraft('A', 0, track(), history())
  await saveDraft('B', 0, track(), history())
  const rows = await listDrafts()
  assert.equal(rows.length, 2)
  assert.ok(rows.every((row) => !('file' in row) && !('tokens' in row) && !('undo' in row)))
  assert.equal((await rawStore('media')).length, 1)
  await deleteDraft('A', 1)
  assert.equal((await rawStore('media')).length, 1)
  assert.equal((await open('B')).track.name, file.name)
  await deleteDraft('B', 1)
  for (const key of ['drafts', 'media', 'scripts', 'edits']) assert.deepEqual(await rawStore(key), [])
})

test('never stores the whole Track, keys, decoded PCM or other unrelated state', async () => {
  const t = { ...track(), apiKey: 'not-for-storage' }
  const h = { ...history(), key: 'not-for-storage' }
  await saveDraft('clean', 0, t, h)
  for (const key of ['drafts', 'scripts', 'edits'])
    assert.doesNotMatch(JSON.stringify(await rawStore(key)), /not-for-storage|peaks|buffer/)
})

test('optimistic writes prevent stale saves, stale deletes, and resurrection after deletion', async () => {
  await saveDraft('same', 0, track(), history())
  await saveDraft('same', 1, { ...track(), title: 'Newer' }, history())
  await assert.rejects(saveDraft('same', 1, track(), history()), /另一标签页/)
  await assert.rejects(deleteDraft('same', 1), /另一标签页/)
  assert.equal((await open('same')).track.title, 'Newer')
  await deleteDraft('same', 2)
  await assert.rejects(saveDraft('same', 2, track(), history()), /另一标签页/)
  assert.equal(await latestDraft(), null)
})

test('in-flight decode cannot replace a newer project and releases the reader', async () => {
  await saveDraft('edit', 0, track(), history())
  let disposed = false
  await assert.rejects(
    loadDraft('edit', undefined, undefined, async () => {
      await saveDraft('edit', 1, { ...track(), title: 'Updated' }, history())
      const t = track()
      t.buffer.dispose = () => {
        disposed = true
      }
      return t
    }),
    /另一标签页/,
  )
  assert.equal(disposed, true)
  assert.equal((await open('edit')).track.title, 'Updated')
})

test('writer coalesces edits during first save, never commits an older title over the latest', async () => {
  const final = edit(history(), { type: 'shorten', indices: [1], keep: 0.3 })
  await new Promise<void>((resolve, reject) => {
    const write = draftWriter('rush', 0, (value) => {
      if (value.status === 'saved') resolve()
      else if (value.status === 'error') reject(new Error(value.error))
    })
    write(track(), history())
    write({ ...track(), title: 'Second' }, history())
    write({ ...track(), title: 'Last' }, final)
  })
  const project = await open('rush')
  assert.equal(project.track.title, 'Last')
  assert.deepEqual(project.history, final)
  assert.equal(draftRevision(project.history), 2)
})

function freshDatabase(t: TestContext) {
  const prior = indexedDB
  Object.defineProperty(globalThis, 'indexedDB', {
    value: new IDBFactory(),
    writable: true,
    configurable: true,
  })
  t.after(() =>
    Object.defineProperty(globalThis, 'indexedDB', { value: prior, writable: true, configurable: true }),
  )
}

test('a successful Blob probe rolls back before the first recording is committed', async (t) => {
  freshDatabase(t)
  const events: string[] = []
  const put = IDBObjectStore.prototype.put
  t.mock.method(
    IDBObjectStore.prototype,
    'put',
    function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name === 'media' && args[0] instanceof Blob) {
        for (const name of ['abort', 'complete'])
          this.transaction.addEventListener(name, () => events.push(name))
      }
      return put.apply(this, args)
    },
  )
  await saveDraft('first', 0, track(), history())
  assert.deepEqual(events, ['abort'])
  assert.equal((await rawStore('media')).length, 1)
  assert.deepEqual((await open('first')).history, history())
})

function rejectBlobs(t: TestContext) {
  freshDatabase(t)
  let attempts = 0
  for (const key of ['add', 'put'] as const) {
    const write = IDBObjectStore.prototype[key]
    t.mock.method(
      IDBObjectStore.prototype,
      key,
      function (this: IDBObjectStore, ...args: Parameters<typeof write>) {
        if (this.name === 'media' && args[0] instanceof Blob) {
          attempts++
          throw new DOMException(
            'Error preparing Blob/File data to be stored in object store',
            'UnknownError',
          )
        }
        return write.apply(this, args)
      },
    )
  }
  return () => attempts
}
test('a store rejecting blobs keeps bounded bytes, reopens a multi-source draft and defers large originals', async (t) => {
  const probes = rejectBlobs(t)
  const first = track()
  const second = {
    ...track(),
    hash: 'second-source',
    file: new File(['second audio'], 'extra.wav', { type: 'audio/wav' }),
    name: 'extra.wav',
  }
  const assets = [first, second]
  const original = history()
  const h = { ...original, sequence: fromTrack(original.tokens, 5).sequence }
  await saveDraft('bounded', 0, { ...first, assets }, h)
  const next = edit(h, { type: 'toggle', indices: [2] })
  await saveDraft('bounded', 1, { ...first, assets }, next)
  const restored = await loadDraft(
    'bounded',
    undefined,
    undefined,
    async (file, demo, signal, status, hash) => {
      const source = assets.find((a) => a.hash === hash)!
      assert.equal(await file.text(), await source.file.text())
      assert.equal(file.type, source.file.type)
      return { ...source, file }
    },
  )
  assert.equal(restored.extras?.length, 1)
  assert.deepEqual(edit(restored.history, { type: 'undo' }).tokens, original.tokens)
  assert.equal(probes(), 1)
  assert.equal((await rawStore('media')).length, 2)
  const large = new File(['huge'], 'huge.wav')
  Object.defineProperty(large, 'size', { value: 17 * 1024 * 1024 })
  const read = t.mock.method(large, 'arrayBuffer', () => {
    throw Error('do not read')
  })
  await saveDraft('large', 0, { ...first, file: large, hash: 'large' }, original)
  assert.deepEqual((await listDrafts()).find((row) => row.id === 'large')?.external, [0])
  assert.equal(read.mock.callCount(), 0)
  assert.equal((await rawStore('media')).length, 2)
})
test('concurrent imports share the Blob probe, bound total cached bytes and preserve the winning revision', async (t) => {
  const probes = rejectBlobs(t)
  const a = { ...track(), file: new File([new Uint8Array(9 * 1024 * 1024)], 'a.wav') }
  const b = { ...track(), hash: 'second', file: new File(['b'], 'b.wav') }
  Object.defineProperty(b.file, 'size', { value: 9 * 1024 * 1024 })
  const read = t.mock.method(b.file, 'arrayBuffer', () => {
    throw Error('over budget')
  })
  const source = { ...a, assets: [a, b] }
  const h = history()
  const writes = await Promise.allSettled(
    ['first', 'second'].map((title) => saveDraft('race', 0, { ...source, title }, h)),
  )
  assert.equal(writes.filter((w) => w.status === 'fulfilled').length, 1)
  assert.match(String(writes.find((w) => w.status === 'rejected')?.reason), /标签页|another tab/i)
  assert.equal(read.mock.callCount(), 0)
  assert.equal(probes(), 1)
  assert.deepEqual((await listDrafts())[0].external, [1])
  assert.equal((await rawStore('media')).length, 1)
})
test('a stalled fallback file read can save edits and cannot later overwrite the next revision', async (t) => {
  rejectBlobs(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const a = { ...track(), file: new File(['hello'], 'a.wav') }
  let started!: () => void, late!: (bytes: ArrayBuffer) => void
  const reading = new Promise<void>((resolve) => {
    started = resolve
  })
  t.mock.method(
    a.file,
    'arrayBuffer',
    () =>
      new Promise<ArrayBuffer>((resolve) => {
        late = resolve
        started()
      }),
  )
  const h = history()
  const pending = saveDraft('slow', 0, a, h)
  await reading
  t.mock.timers.tick(16000)
  await pending
  assert.deepEqual((await listDrafts())[0]?.external, [0])
  await saveDraft('slow', 1, { ...a, title: 'new' }, h)
  late(new ArrayBuffer(5))
  assert.equal((await listDrafts())[0].title, 'new')
  assert.equal((await rawStore('media')).length, 0)
})
test('a failed media write aborts all stores and offers a localized backup message', async () => {
  const t = track()
  const quota = new DOMException('raw provider details', 'QuotaExceededError')
  t.file = new File(['mock'], 'mock.mov')
  t.file.slice = () => {
    throw quota
  }
  await assert.rejects(saveDraft('broken', 0, t, history()), { name: 'QuotaExceededError' })
  assert.equal(await latestDraft(), null)
  assert.deepEqual(await rawStore('scripts'), [])
  assert.deepEqual(await rawStore('edits'), [])
  assert.match(draftMessage(quota), /空间不足/)
  setLanguage('en')
  assert.match(draftMessage(quota), /space/)
  assert.doesNotMatch(draftMessage(new Error('raw provider details')), /provider details/)
})

test('untranscribed protected tail stays intact after restoring edits', async () => {
  const h = initial(tokenize([{ start: 0, end: 1, text: 'a', speaker: 'host' }], 200))
  const edited = edit(h, { type: 'toggle', indices: [0, 1] })
  const t = { ...track(), duration: 200 }
  await saveDraft('tail', 0, t, edited)
  const restored = await loadDraft('tail', undefined, undefined, async () => t)
  assert.deepEqual(restored.history, edited)
  assert.equal(restored.tokens.at(-1)?.protected, true)
  assert.equal(restored.tokens.at(-1)?.deleted, false)
})

test('reopens real WAV bytes from IndexedDB without re-transcription or a second full hash', async () => {
  const { encodeWav } = await import('../src/wav')
  const { makeTrack } = await import('../src/media')
  const base = track().buffer
  base.read = async (from, to) => [new Float32Array(to - from).fill(0.3)]
  const wav = await encodeWav(base, [{ start: 0, end: 5 }])
  const t = await makeTrack(new File([wav], 'demo.wav', { type: 'audio/wav' }))
  const original = await t.buffer.read(0, 128)
  await saveDraft('wav', 0, t, history())
  t.buffer.dispose?.()
  const reopened = await latestDraft()
  assert.ok(reopened)
  try {
    assert.equal(reopened.track.file.size, wav.size)
    assert.equal(reopened.track.hash, t.hash)
    assert.equal(reopened.track.duration, t.duration)
    assert.deepEqual(await reopened.track.buffer.read(0, 128), original)
  } finally {
    reopened.track.buffer.dispose?.()
  }
})

test('quota failure while updating recents still permits manual read-only recovery', async (t) => {
  await saveDraft('older', 0, track(), history())
  await saveDraft('newer', 0, track(), history())
  const rows = await listDrafts()
  const put = t.mock.method(IDBObjectStore.prototype, 'put', () => {
    throw new DOMException('disk full', 'QuotaExceededError')
  })
  assert.deepEqual((await open('older')).history, history())
  assert.equal(put.mock.callCount(), 1)
  assert.deepEqual(await listDrafts(), rows)
})

test('review-required gaps survive IndexedDB and JSON without marking adjacent words', async () => {
  const h = history()
  h.tokens[1].reviewBefore = true
  await saveDraft('review', 0, track(), h)
  const reopened = await open('review')
  assert.deepEqual(reopened.history, h)
  const doc = JSON.parse(projectData(track(), reopened.tokens))
  doc.tokens[0].reviewBefore = true
  assert.deepEqual(openDocument(doc, track()).tokens, h.tokens)
})

const movie = { ...track(), hash: await fingerprint(file) }
function decodeAt(id: string, duration: number) {
  return loadDraft(id, undefined, undefined, async (source) => ({ ...movie, file: source, duration }))
}

test('non-MP3 decoder drift keeps draft, undo and JSON consistent across saves', async () => {
  for (const lastWord of [3, 5]) {
    const h =
      lastWord === 5 ? history() : initial(tokenize([{ start: 0, end: 3, text: 'a', speaker: 'A' }], 5))
    const id = 'movie-' + lastWord
    const named = edit(h, { type: 'rename', from: h.tokens.at(-1)!.speaker, to: 'Host' })
    await saveDraft(id, 0, movie, named)
    const shorter = await decodeAt(id, 4.94)
    assert.equal(shorter.tokens.at(-1)?.end, 4.94)
    assert.deepEqual(
      openDocument(JSON.parse(projectData(movie, named.tokens)), shorter.track).tokens,
      shorter.tokens,
    )
    const changed = edit(shorter.history, { type: 'toggle', indices: [0] })
    await saveDraft(id, 1, shorter.track, changed)
    assert.deepEqual((await decodeAt(id, 4.94)).history, changed)
    const doc = JSON.parse(projectData(shorter.track, changed.tokens))
    assert.deepEqual(openDocument(doc, shorter.track).tokens, changed.tokens)
    const longer = await decodeAt(id, 5)
    assert.equal(longer.tokens.at(-1)?.protected, true)
    assert.deepEqual(openDocument(doc, movie).tokens, longer.tokens)
    const guarded = JSON.parse(projectData(movie, longer.tokens))
    assert.deepEqual(openDocument(guarded, movie).tokens, longer.tokens)
    assert.deepEqual(openDocument(guarded, shorter.track).tokens, changed.tokens)
    await saveDraft(id, 2, movie, longer.history)
    const again = await decodeAt(id, 4.94)
    assert.deepEqual(again.history, changed)
    await saveDraft(id, 3, shorter.track, again.history)
    assert.deepEqual((await decodeAt(id, 4.94)).history, changed)
  }
})

test('repairs v0.4.1 draft and JSON with new metadata but old EOF on the next edit', async () => {
  const h = history()
  await saveDraft('legacy', 0, movie, h)
  const [row] = await listDrafts()
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('wordcut-drafts', 1)
    req.onsuccess = () => {
      const tx = req.result.transaction('drafts', 'readwrite')
      tx.objectStore('drafts').put({ ...row, duration: 4.94, scriptEnd: undefined })
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      req.result.close()
    }
  })
  const repaired = await decodeAt('legacy', 4.94)
  const doc = JSON.parse(projectData(repaired.track, h.tokens))
  assert.deepEqual(openDocument(doc, repaired.track).tokens, repaired.tokens)
  assert.equal(repaired.tokens.at(-1)?.end, 4.94)
  assert.equal((await listDrafts())[0].revision, 1)
  await saveDraft('legacy', 1, repaired.track, repaired.history)
  const [stored] = (await rawStore('scripts')) as { end: number }[][]
  assert.equal(stored.at(-1)?.end, 4.94)
})

test('unsafe non-MP3 drift cannot overwrite the original or erase a word', async () => {
  const h = history()
  h.tokens.at(-1)!.start = 4.96
  h.tokens[1].end = 4.96
  await saveDraft('unsafe', 0, movie, h)
  const doc = JSON.parse(projectData(movie, h.tokens))
  for (const duration of [4.94, 4.8, 5.101]) {
    await assert.rejects(decodeAt('unsafe', duration), /原项目未改动/)
    assert.throws(() => openDocument(doc, { ...movie, duration }), /原项目未改动/)
  }
  await assert.rejects(saveDraft('unsafe', 1, { ...movie, duration: 5.2 }, h), /原项目未改动/)
  assert.equal((await listDrafts())[0].revision, 1)
  assert.deepEqual((await decodeAt('unsafe', 5)).history, h)
})

test('overlapping words keep their own time ranges and never become a recovered tail', async () => {
  const first = {
    kind: 'word',
    text: 'Speaking',
    start: 0,
    end: 5,
    speaker: 'A',
    protected: true,
    deleted: false,
  } as const
  const second = { ...first, text: 'Yes', start: 1, end: 2, speaker: 'B' }
  const h = initial([first, second])
  await saveDraft('overlap', 0, movie, h)
  assert.deepEqual((await decodeAt('overlap', 5)).history, h)
  assert.equal((await listDrafts())[0].protectedFrom, undefined)
  const longer = await decodeAt('overlap', 5.06)
  assert.deepEqual(longer.tokens.slice(0, 2), h.tokens)
  assert.equal(longer.tokens[2].kind, 'pause')
  assert.equal(longer.tokens[2].start, 5)
  await assert.rejects(decodeAt('overlap', 4.94), /原项目未改动/)
  await saveDraft(
    'invalid',
    0,
    movie,
    initial([first, second, { ...second, start: 3, end: 4, protected: false }]),
  )
  await assert.rejects(decodeAt('invalid', 5), /草稿数据不完整/)
})

test('corrections remain sparse across saves, undo, redo and JSON import', async () => {
  const h = history()
  const first = edit(h, { type: 'correct', index: 0, to: 'Hello' })
  await saveDraft('words', 0, track(), first)
  assert.deepEqual((await open('words')).history, first)
  const second = edit(first, { type: 'correct', index: 0, to: 'Hi' })
  await saveDraft('words', 1, track(), second)
  const reopened = await open('words')
  assert.deepEqual(reopened.history, second)
  const [script] = (await rawStore('scripts')) as { text: string }[][]
  assert.equal(script[0].text, 'a')
  const [state] = (await rawStore('edits')) as { corrections: unknown[] }[]
  assert.deepEqual(state.corrections, [[0, 'Hi']])
  const doc = JSON.parse(projectData(track(), reopened.tokens))
  assert.deepEqual(openDocument(doc, track()).tokens, second.tokens)
  const undo = edit(edit(reopened.history, { type: 'undo' }), { type: 'undo' })
  await saveDraft('words', 2, track(), undo)
  const restored = await open('words')
  assert.deepEqual(restored.tokens, h.tokens)
  assert.deepEqual(edit(edit(restored.history, { type: 'redo' }), { type: 'redo' }), second)
})

test('protected words allow text correction, but correction history cannot target a pause', async () => {
  const h = history()
  h.tokens[0].protected = true
  const changed = edit(h, { type: 'correct', index: 0, to: 'Hello' })
  assert.equal(changed.tokens[0].text, 'Hello')
  await saveDraft('words', 0, track(), changed)
  const restored = await open('words')
  assert.deepEqual(restored.history, changed)
  assert.deepEqual(edit(restored.history, { type: 'undo' }).tokens, h.tokens)
  changed.undo[0].indices = [1]
  await saveDraft('broken', 0, track(), changed)
  await assert.rejects(open('broken'), /草稿数据不完整/)
})

test('reopen a full caption longer than 120 characters after a structured batch correction', async () => {
  const original = 'Long text '.repeat(16) + 'John'
  const t = tokenize([{ speaker: 'Name', start: 0, end: 5, text: original }], 5)
  const corrected = { ...t[0], text: original.replace('John', 'Joan'), originalText: original }
  const h = edit(initial(t), {
    type: 'compose',
    document: { sequence: [{ asset: 0, start: 0, end: 5 }], tokens: [corrected] },
  })
  await saveDraft('long-cue', 0, track(), h)
  const restored = await open('long-cue')
  assert.equal(restored.history.tokens[0].text, corrected.text)
  assert.deepEqual(edit(restored.history, { type: 'undo' }).tokens, t)
})

test('a waveform cut stops exactly at the next word after draft reload and redo', async () => {
  const { cutWave } = await import('../src/wave')
  const { buildPlan } = await import('../src/edl')
  const { fromTrack } = await import('../src/sequence')
  const before = history()
  const { document } = cutWave(fromTrack(before.tokens, 5), 1, 2)
  const h = edit(before, { type: 'compose', document })
  await saveDraft('wave', 0, movie, h)
  const current = (await decodeAt('wave', 5)).history!
  assert.equal(buildPlan(current.tokens, 5).total, 4)
  assert.equal(current.tokens[1].waveCut, true)
  const back = edit(current, { type: 'undo' })
  assert.equal(buildPlan(back.tokens, 5).total, 5)
  assert.deepEqual(edit(back, { type: 'redo' }).tokens, h.tokens)
})

test('media quota keeps edits only, verifies contents before decoding, and never re-adds the source', async (t) => {
  const real = { ...track(), hash: await fingerprint(file) }
  const after = edit(history(), { type: 'toggle', indices: [0] })
  let n = 0
  const add = IDBObjectStore.prototype.add
  t.mock.method(
    IDBObjectStore.prototype,
    'add',
    function (this: IDBObjectStore, ...args: Parameters<typeof add>) {
      if (this.name === 'media') {
        n++
        throw new DOMException('disk full', 'QuotaExceededError')
      }
      return add.apply(this, args)
    },
  )
  const saved = await new Promise<{ editsOnly?: boolean }>((resolve, reject) => {
    const write = draftWriter('small', 0, (value) => {
      if (value.status === 'saved') resolve(value)
      if (value.status === 'error') reject(new Error(value.error))
    })
    write(real, history())
    write(real, after)
  })
  assert.equal(saved.editsOnly, true)
  assert.equal(n, 1)
  assert.equal((await listDrafts())[0].revision, 2)
  assert.deepEqual((await listDrafts())[0].external, [0])
  assert.deepEqual(await rawStore('media'), [])
  await assert.rejects(latestDraft(), /原片/)
  let decoded = 0
  const load = (files: File[], signal?: AbortSignal) =>
    loadDraft(
      'small',
      signal,
      undefined,
      async (f) => {
        decoded++
        assert.equal(f.name, file.name)
        assert.equal(await f.text(), 'voice data')
        return { ...real, file: f }
      },
      true,
      files,
    )
  await assert.rejects(load([new File(['other data'], file.name)]), /不匹配/)
  await assert.rejects(load([new File(['voice'], file.name)]), /不匹配/)
  await assert.rejects(load([file], AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(decoded, 0)
  const restored = await load([new File([file], 'renamed.mp4')])
  assert.equal(decoded, 1)
  assert.deepEqual(restored.history, after)
  assert.deepEqual(edit(restored.history, { type: 'undo' }).tokens, history().tokens)
  await assert.rejects(saveDraft('small', 1, real, history()), /另一标签页/)
  assert.equal(await saveDraft('small', 2, real, history()), 3)
  await deleteDraft('small', 3)
  assert.deepEqual(await listDrafts(), [])
  assert.deepEqual(await rawStore('edits'), [])
  assert.equal(n, 1)
})
test('an unavailable draft DB times out and a late connection is closed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let closed = false
  const open = {
    result: {
      close: () => {
        closed = true
      },
    },
    onsuccess: () => {},
  }
  t.mock.method(indexedDB, 'open', () => open)
  const pending = assert.rejects(listDrafts(), /超时/)
  t.mock.timers.tick(16000)
  open.onsuccess()
  await pending
  assert.ok(closed)
})
test('a stalled write aborts, exits saving state and ignores late completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let aborted = false,
    closed = false
  const transaction = {
    abort() {
      aborted = true
    },
    objectStore() {
      return { get: () => ({}) }
    },
    oncomplete() {},
  }
  const open = {
    result: {
      transaction: () => transaction,
      close() {
        closed = true
      },
    },
    onsuccess: () => {},
  }
  t.mock.method(indexedDB, 'open', () => open)
  const states: string[] = []
  // This is a stalled update, independent of the first media capability probe.
  draftWriter('timeout', 1, (v) => states.push(v.status))(track(), history())
  await new Promise((resolve) => setImmediate(resolve))
  open.onsuccess()
  await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(31000)
  assert.deepEqual(states, ['saving'])
  t.mock.timers.tick(61000)
  transaction.oncomplete()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(states, ['saving', 'error'])
  assert.ok(aborted && closed)
})

test('queued edits cannot overwrite a committed save whose completion arrives after timeout', async (t) => {
  const id = 'late-commit'
  const first = history()
  await saveDraft(id, 0, track(), first)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // Let IndexedDB commit revision 2, but withhold its notification from the writer.
  const transaction = IDBDatabase.prototype.transaction
  const committed = new Promise<() => void>((resolve) => {
    t.mock.method(
      IDBDatabase.prototype,
      'transaction',
      function (this: IDBDatabase, ...args: Parameters<typeof transaction>) {
        const tx = transaction.apply(this, args)
        tx.addEventListener('complete', (event) => {
          event.stopImmediatePropagation()
          resolve(() => tx.oncomplete!.call(tx, event))
        })
        return tx
      },
      { times: 1 },
    )
  })
  const states: string[] = []
  let finish!: () => void
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  const write = draftWriter(id, 1, (state) => {
    states.push(`${state.status}:${state.revision}:${state.stale ?? false}`)
    if (state.status !== 'saving') finish()
  })
  const saved = edit(first, { type: 'toggle', indices: [2] })
  write({ ...track(), title: 'Committed' }, saved)
  const deliver = await committed
  write({ ...track(), title: 'Queued' }, edit(saved, { type: 'undo' }))
  t.mock.timers.tick(91000)
  await done
  deliver()
  const restored = await open(id)
  assert.deepEqual(states, ['saving:1:false', 'saving:1:false', 'error:1:true'])
  assert.equal(draftRevision(restored.history), 2)
  assert.equal(restored.track.title, 'Committed')
  assert.deepEqual(restored.history, saved)
})

test('an edits-only reference never pins another draft’s media after deletion', async (t) => {
  const source = { ...track(), hash: await fingerprint(file) }
  const add = IDBObjectStore.prototype.add
  const mock = t.mock.method(
    IDBObjectStore.prototype,
    'add',
    function (this: IDBObjectStore, ...args: Parameters<typeof add>) {
      if (this.name === 'media') throw new DOMException('full', 'QuotaExceededError')
      return add.apply(this, args)
    },
  )
  await saveDraft('compact', 0, source, history())
  mock.mock.restore()
  await saveDraft('one', 0, source, history())
  await saveDraft('two', 0, source, history())
  await deleteDraft('one', 1)
  assert.equal((await rawStore('media')).length, 1)
  await deleteDraft('two', 1)
  assert.equal((await rawStore('media')).length, 0)
  assert.deepEqual((await listDrafts())[0].external, [0])
  const restored = await loadDraft(
    'compact',
    undefined,
    undefined,
    async (f) => ({ ...source, file: f }),
    false,
    [file],
  )
  assert.deepEqual(restored.history.tokens, history().tokens)
  await deleteDraft('compact', 1)
})

test('the writer keeps the last confirmed revision across a stale save', async () => {
  const write = draftWriter('stale', 0, (state) => {
    if (state.status !== 'saving') finish(state)
  })
  let finish!: (value: { status: string; revision?: number }) => void
  const run = () =>
    new Promise<{ status: string; revision?: number }>((resolve) => {
      finish = resolve
      write(track(), history())
    })
  const saved = await run()
  assert.equal(saved.status, 'saved')
  assert.equal(saved.revision, 1)
  await checkDraftRevision('stale', 1)
  await saveDraft('stale', 1, { ...track(), title: 'Other tab' }, history())
  const failed = await run()
  assert.equal(failed.status, 'error')
  assert.equal(failed.revision, 1)
  const [latest] = await listDrafts()
  assert.equal(latest.revision, 2)
  assert.equal(latest.title, 'Other tab')
  await assert.rejects(checkDraftRevision('stale', 1), /另一标签页/)
  await checkDraftRevision('stale', 2)
  await deleteDraft('stale', 2)
  await assert.rejects(checkDraftRevision('stale', 2), /另一标签页/)
})

// Browsers can evict or lose the cached file while keeping the small records.
async function changeMedia(key: IDBValidKey, value?: Blob) {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('wordcut-drafts', 1)
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction(['media'], 'readwrite')
      if (value) tx.objectStore('media').put(value, key)
      else tx.objectStore('media').delete(key)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => reject(tx.error)
    }
  })
}
for (const [cause, replacement] of [
  ['evicted', undefined],
  ['truncated', new Blob(['voice'])],
] as const) {
  test('edits survive ' + cause + ' cached media by asking for the original again', async () => {
    const source = { ...track(), hash: await fingerprint(file) }
    const after = edit(history(), { type: 'toggle', indices: [0] })
    await saveDraft('lost', 0, source, history())
    await saveDraft('lost', 1, source, after)
    await changeMedia(source.hash, replacement)

    await assert.rejects(open('lost'), (error) => error instanceof NeedsOriginal)
    // The library must now offer the relink action instead of a dead end.
    const [row] = await listDrafts()
    assert.deepEqual(row.external, [0])
    assert.equal(row.revision, 2)
    assert.deepEqual(await rawStore('media'), [])
    const restored = await loadDraft(
      'lost',
      undefined,
      undefined,
      async (f) => ({ ...source, file: f }),
      true,
      [file],
    )
    assert.deepEqual(restored.history, after)
    assert.deepEqual(edit(restored.history, { type: 'undo' }).tokens, history().tokens)
    assert.equal(await saveDraft('lost', 2, source, history()), 3)
  })
}

test('one unreadable source in a multi-source draft is requested without discarding the others', async (t) => {
  const first = { ...track(), hash: await fingerprint(file) }
  const extra = new File(['second audio'], 'extra.wav', { type: 'audio/wav' })
  const second = { ...track(), file: extra, name: extra.name, hash: await fingerprint(extra) }
  const h = { ...history(), sequence: fromTrack(history().tokens, 5).sequence }
  await saveDraft('pair', 0, { ...first, assets: [first, second] }, h)
  // Metadata and size survive, but the file behind the Blob is gone.
  const read = Blob.prototype.arrayBuffer
  const broken = t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    const bytes = await read.call(this)
    if (new Uint8Array(bytes).at(-1) === 'o'.charCodeAt(0))
      throw new DOMException('gone', 'NotReadableError')
    return bytes
  })
  const decodeAny = async (f: File) => {
    const source = f.name === extra.name ? second : first
    return { ...source, file: f }
  }
  const loadPair = (originals?: File[]) =>
    loadDraft('pair', undefined, undefined, decodeAny, true, originals)
  await assert.rejects(
    loadPair(),
    (error) => error instanceof NeedsOriginal && error.missing.join() === '1',
  )
  assert.equal((await loadPair([extra])).extras?.length, 1)
  broken.mock.restore()
  // The failure may be temporary, so the cached copy must stay usable.
  assert.equal((await listDrafts())[0].external, undefined)
  const restored = await loadPair()
  assert.equal(restored.extras?.length, 1)
  assert.deepEqual(restored.history.tokens, h.tokens)
})

test('another tab restoring the same original is not undone by an earlier failed read', async (t) => {
  const first = { ...track(), hash: await fingerprint(file) }
  const extra = new File(['second audio'], 'extra.wav', { type: 'audio/wav' })
  const second = { ...track(), file: extra, name: extra.name, hash: await fingerprint(extra) }
  const h = { ...history(), sequence: fromTrack(history().tokens, 5).sequence }
  await saveDraft('pair', 0, { ...first, assets: [first, second] }, h)
  await changeMedia(first.hash, undefined)
  // While this tab checks the second source, another tab saves the first one again.
  const read = Blob.prototype.arrayBuffer
  let raced = false
  t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    if (!raced) {
      raced = true
      await saveDraft('other', 0, first, history())
    }
    return read.call(this)
  })
  const decodeAny = async (f: File) => ({ ...(f.name === extra.name ? second : first), file: f })
  const loadAny = (id: string) => loadDraft(id, undefined, undefined, decodeAny, true)
  await assert.rejects(loadAny('pair'), (error) => error instanceof NeedsOriginal)
  assert.ok(raced)
  assert.deepEqual((await loadAny('other')).history.tokens, history().tokens)
  assert.deepEqual((await loadAny('pair')).history.tokens, h.tokens)
  assert.ok((await listDrafts()).every((row) => !row.external))
})

test('a second lost original is listed together with one already known to be missing', async () => {
  const first = { ...track(), hash: await fingerprint(file) }
  const extra = new File(['second audio'], 'extra.wav', { type: 'audio/wav' })
  const second = { ...track(), file: extra, name: extra.name, hash: await fingerprint(extra) }
  const h = { ...history(), sequence: fromTrack(history().tokens, 5).sequence }
  await saveDraft('pair', 0, { ...first, assets: [first, second] }, h)
  const lists = (missing: string) => (error: unknown) =>
    error instanceof NeedsOriginal && error.missing.join() === missing
  await changeMedia(['pair', 1], undefined)
  await assert.rejects(open('pair'), lists('1'))
  await changeMedia(first.hash, undefined)
  await assert.rejects(open('pair'), lists('0,1'))
})

async function pairDraft() {
  const first = { ...track(), hash: await fingerprint(file) }
  const extra = new File(['second audio'], 'extra.wav', { type: 'audio/wav' })
  const second = { ...track(), file: extra, name: extra.name, hash: await fingerprint(extra) }
  const h = { ...history(), sequence: fromTrack(history().tokens, 5).sequence }
  await saveDraft('pair', 0, { ...first, assets: [first, second] }, h)
  const load = (originals?: File[], signal?: AbortSignal) =>
    loadDraft(
      'pair',
      signal,
      undefined,
      async (f) => ({ ...(f.name === extra.name ? second : first), file: f }),
      true,
      originals,
    )
  return { extra, load, h }
}
function room(t: TestContext, free: number) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { storage: { estimate: async () => ({ usage: 0, quota: free }) } },
  })
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'navigator', before)
    else Reflect.deleteProperty(globalThis, 'navigator')
  })
}

test('a short read despite intact Blob metadata asks for the original before decoding', async (t) => {
  const source = { ...track(), hash: await fingerprint(file) }
  const after = edit(history(), { type: 'toggle', indices: [0] })
  await saveDraft('short', 0, source, history())
  await saveDraft('short', 1, source, after)
  await changeMedia(source.hash, new Blob(['x'.repeat(file.size)]))
  const read = Blob.prototype.arrayBuffer
  t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    const bytes = await read.call(this)
    // On a cold WebKit launch every slice can return just the one-byte probe.
    return new Uint8Array(bytes).at(-1) === 120 ? Uint8Array.of(46).buffer : bytes
  })
  let decodes = 0
  const decodeOriginal = async (f: File) => {
    decodes++
    assert.equal(await f.text(), 'voice data')
    return { ...source, file: f }
  }
  const needsOriginal = (e: unknown) =>
    e instanceof NeedsOriginal &&
    e.missing.join() === '0' &&
    e.draft.id === 'short' &&
    e.draft.revision === 2
  await assert.rejects(latestDraft(undefined, undefined, decodeOriginal), needsOriginal)
  assert.equal((await listDrafts())[0].external, undefined)
  assert.equal((await rawStore('media')).length, 1)
  const load = (f?: File) => loadDraft('short', undefined, undefined, decodeOriginal, true, f ? [f] : [])
  await assert.rejects(load(new File(['other data'], file.name)), needsOriginal)
  assert.equal(decodes, 0)
  const fixed = await load(new File([file], 'renamed.mov'))
  assert.deepEqual(fixed.history, after)
  assert.deepEqual(edit(fixed.history, { type: 'undo' }).tokens, history().tokens)
  assert.deepEqual((await load()).history, after)
  assert.equal(decodes, 2)
})

test('a stalled cache check times out without losing edits or deleting the shared recording', async (t) => {
  await saveDraft('slow', 0, track(), history())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let blocked!: () => void
  const started = new Promise<void>((ok) => (blocked = ok))
  const pending = t.mock.method(Blob.prototype, 'arrayBuffer', () => {
    blocked()
    return new Promise<ArrayBuffer>(() => {})
  })
  const first = open('slow')
  await started
  t.mock.timers.tick(16000)
  await assert.rejects(first, (e) => e instanceof NeedsOriginal && e.missing.join() === '0')
  pending.mock.restore()
  assert.deepEqual((await open('slow')).history, history())
})

test('a copy that can never be read is replaced once by the verified original', async (t) => {
  const { extra, load, h } = await pairDraft()
  await changeMedia(['pair', 1], new Blob(['x'.repeat(extra.size)]))
  const read = Blob.prototype.arrayBuffer
  t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    const bytes = await read.call(this)
    if (new Uint8Array(bytes).at(-1) === 'x'.charCodeAt(0))
      throw new DOMException('gone', 'NotReadableError')
    return bytes
  })
  await assert.rejects(load(), (error) => error instanceof NeedsOriginal)
  const relinked = await load([extra])
  assert.equal(editsOnly(relinked.history), false)
  // The next visit no longer asks.
  const again = await load()
  assert.equal(again.extras?.length, 1)
  assert.deepEqual(again.history.tokens, h.tokens)
  assert.equal((await listDrafts())[0].revision, 1)
})

test('an evicted original is kept again when the browser reports enough room', async (t) => {
  const { extra, load } = await pairDraft()
  await changeMedia(['pair', 1], undefined)
  await assert.rejects(load(), (error) => error instanceof NeedsOriginal)
  room(t, extra.size)
  assert.equal(editsOnly((await load([extra])).history), true)
  await assert.rejects(load(), (error) => error instanceof NeedsOriginal)
  room(t, extra.size * 2)
  assert.equal(editsOnly((await load([extra])).history), false)
  assert.equal((await listDrafts())[0].external, undefined)
  assert.equal((await load()).extras?.length, 1)
})

test('a full store cannot block opening a relinked draft', async (t) => {
  const { extra, load, h } = await pairDraft()
  await changeMedia(['pair', 1], undefined)
  await assert.rejects(load(), (error) => error instanceof NeedsOriginal)
  room(t, 1e9)
  const put = IDBObjectStore.prototype.put
  t.mock.method(
    IDBObjectStore.prototype,
    'put',
    function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name === 'media' && args[1] !== undefined && !String(args[1]).startsWith('blob'))
        throw new DOMException('disk full', 'QuotaExceededError')
      return put.apply(this, args)
    },
  )
  const opened = await load([extra])
  assert.deepEqual(opened.history.tokens, h.tokens)
  assert.equal(editsOnly(opened.history), true)
  assert.deepEqual((await listDrafts())[0].external, [1])
})

test('a copy found lost in the same call also needs room, and canceling stops the copy', async (t) => {
  const { extra, load } = await pairDraft()
  await changeMedia(['pair', 1], undefined)
  room(t, extra.size)
  // The dialog can pass originals before the loss was ever recorded.
  assert.equal(editsOnly((await load([extra])).history), true)
  assert.deepEqual((await listDrafts())[0].external, [1])

  room(t, 1e9)
  const stop = new AbortController()
  const put = IDBObjectStore.prototype.put
  t.mock.method(
    IDBObjectStore.prototype,
    'put',
    function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name === 'media' && String(args[1]) === 'pair,1') stop.abort()
      return put.apply(this, args)
    },
  )
  await assert.rejects(load([extra], stop.signal), { name: 'AbortError' })
  assert.deepEqual((await listDrafts())[0].external, [1])
})

test('a saved edit is on the disk, not only in a cache that a power cut would clear', async (t) => {
  const kinds: unknown[] = []
  const open = IDBDatabase.prototype.transaction
  IDBDatabase.prototype.transaction = function (stores, mode, options) {
    if (mode === 'readwrite') kinds.push(options?.durability)
    return open.call(this, stores, mode, options)
  }
  t.after(() => {
    IDBDatabase.prototype.transaction = open
  })
  await saveDraft('durable', 0, track(), history())
  assert.ok(kinds.length > 0)
  assert.ok(
    kinds.every((kind) => kind === 'strict'),
    String(kinds),
  )
})

test('sub-sample rounding never creates a protected suffix, but an extra sample still does', async () => {
  const end = 1376.1,
    actual = 9.9 * 139
  assert.ok(actual > end)
  const src = { ...movie, duration: end }
  const h = initial(tokenize([{ start: 0, end: end - 1, text: 'Done.', speaker: 'S' }], end))
  const cut = edit(h, { type: 'toggle', indices: [1] })
  const named = edit(cut, { type: 'rename', from: 'S', to: 'Narrator' })
  const raw = JSON.parse(projectData(src, named.tokens))
  const aligned = openDocument(raw, { ...src, duration: actual })
  assert.equal(aligned.tokens.length, named.tokens.length)
  const last = aligned.tokens.at(-1)!
  assert.equal(last.deleted, true)
  assert.equal(last.end, actual)
  assert.ok(!last.protected)
  const resaved = JSON.parse(projectData({ ...src, duration: actual }, aligned.tokens))
  assert.equal(resaved.version, 2)
  assert.deepEqual(openDocument(resaved, src).tokens, named.tokens)
  await saveDraft('subsample', 0, src, named)
  const reopened = await decodeAt('subsample', actual)
  assert.deepEqual(reopened.tokens, aligned.tokens)
  assert.deepEqual(reopened.history.undo, named.undo)
  const undone = edit(reopened.history, { type: 'undo' })
  assert.equal(undone.tokens.at(-1)?.speaker, 'S')
  assert.deepEqual(edit(undone, { type: 'redo' }).tokens, aligned.tokens)
  const real = openDocument(raw, { ...src, duration: end + 1 / 384000 })
  assert.equal(real.tokens.length, named.tokens.length + 1)
  assert.equal(real.tokens.at(-1)?.protected, true)
  assert.equal(real.tokens.at(-1)?.deleted, false)
})

test('rounding at a classification threshold cannot change a saved edit on the next reopen', () => {
  for (const gap of [0.4, 120]) {
    const end = 1 + gap + 0.000000075
    const actual = end + 0.00000005
    const first = { ...movie, duration: end },
      second = { ...movie, duration: actual }
    let h = initial(tokenize([{ start: 0, end: 1, text: 'Done.', speaker: 'S' }], end))
    if (h.tokens.length === 2) h = edit(h, { type: 'toggle', indices: [1] })
    const old = JSON.parse(projectData(first, h.tokens))
    const once = openDocument(old, second)
    const twice = openDocument(JSON.parse(projectData(second, once.tokens)), second)
    assert.deepEqual(twice.tokens, once.tokens)
    assert.deepEqual(twice.tokens.slice(0, h.tokens.length), h.tokens)
    assert.equal(twice.tokens.at(-1)?.protected, true)
  }
})

test('emergencyBackupData captures unverified edits when pendingHash is incomplete or failed, openDocument rejects it, and relinkEmergencyBackup verifies SHA-256, byte size and duration', async () => {
  const { encodeWav } = await import('../src/wav')
  const { emergencyBackupData, relinkEmergencyBackup } = await import('../src/project')

  const makePcmSource = (duration: number, channels: number, sampleRate = 24000) => ({
    sampleRate,
    numberOfChannels: channels,
    length: Math.round(duration * sampleRate),
    duration,
    peaks: new Float32Array(),
    read: async (from: number, to: number) =>
      Array.from({ length: channels }, () => new Float32Array(to - from).fill(0.15)),
  })

  const wavBlob = await encodeWav(makePcmSource(5, 1, 24000), [{ start: 0, end: 5 }])
  const originalFile = new File([wavBlob], 'field-recording.wav', { type: 'audio/wav' })
  const failedPending = Promise.reject(new Error('digest worker crashed'))
  void failedPending.catch(() => {})

  const unverifiedTrack: Track = {
    file: originalFile,
    name: originalFile.name,
    title: 'Emergency Interview',
    hash: '',
    pendingHash: failedPending,
    duration: 5,
    demo: false,
    buffer: makePcmSource(5, 1, 24000),
  }

  const edited = edit(
    edit(
      edit(history(), { type: 'rename', from: 'A', to: 'Reporter' }),
      { type: 'correct', index: 0, to: 'Confirmed' },
    ),
    { type: 'toggle', indices: [2] },
  )

  // Normal hash-bound backup cannot run without a verified hash.
  assert.throws(() => projectData(unverifiedTrack, edited.tokens), /校验|verification/i)

  const backupJson = emergencyBackupData(unverifiedTrack, edited)
  const parsed = JSON.parse(backupJson)
  assert.equal(parsed.format, 'wordcut-emergency-backup')
  assert.equal(parsed.unverified, true)
  assert.equal(parsed.title, 'Emergency Interview')
  assert.deepEqual(parsed.media, {
    name: 'field-recording.wav',
    size: originalFile.size,
    duration: 5,
  })

  const realHash = await fingerprint(originalFile)
  // openDocument must NEVER accept an unverified emergency backup as a normal EDL project.
  assert.throws(
    () => openDocument(parsed, { ...unverifiedTrack, hash: realHash, pendingHash: undefined }),
    /紧急备份|emergency backup/i,
  )

  // relinkEmergencyBackup requires user-selected media and verifies byte size, decodability, duration (<= 0.05s) and arrangement.
  await assert.rejects(relinkEmergencyBackup(backupJson, []), /原始|original/i)
  const wrongSize = new File([wavBlob, 'extra'], originalFile.name, { type: 'audio/wav' })
  await assert.rejects(relinkEmergencyBackup(backupJson, [wrongSize]), /大小|size/i)
  const sameSizeGarbage = new File([new Uint8Array(originalFile.size)], originalFile.name, {
    type: 'audio/wav',
  })
  await assert.rejects(relinkEmergencyBackup(backupJson, [sameSizeGarbage]))

  // Same byte size (2.5s stereo 24kHz 16-bit == 5.0s mono 24kHz 16-bit), valid WAV, but wrong duration!
  const sameSizeHalfDurationBlob = await encodeWav(makePcmSource(2.5, 2, 24000), [{ start: 0, end: 2.5 }])
  const sameSizeWrongDuration = new File([sameSizeHalfDurationBlob], originalFile.name, {
    type: 'audio/wav',
  })
  assert.equal(sameSizeWrongDuration.size, originalFile.size)
  await assert.rejects(
    relinkEmergencyBackup(backupJson, [sameSizeWrongDuration]),
    /时长|duration|0\.05/i,
  )

  // Tampered token timestamps outside media bounds are rejected by validateArrangement.
  const tampered = structuredClone(parsed)
  tampered.tokens[0].end = 99
  await assert.rejects(relinkEmergencyBackup(tampered, [originalFile]))

  const other = makePcmSource(5, 1)
  other.read = async (from, to) => [new Float32Array(to - from).fill(-0.15)]
  const different = new File([await encodeWav(other, [{ start: 0, end: 5 }])], originalFile.name)
  assert.equal(different.size, originalFile.size)
  assert.notEqual(await fingerprint(different), realHash)
  await assert.rejects(relinkEmergencyBackup(parsed, [different]), /指纹|fingerprint/i)
  await assert.rejects(relinkEmergencyBackup(parsed, [originalFile]), /指纹|fingerprint/i)

  const { fingerprintEmergencyBackup } = await import('../src/project')
  const verified = JSON.parse(await fingerprintEmergencyBackup(unverifiedTrack, edited))
  assert.equal(verified.media.sha256, realHash)
  assert.equal(verified.assets[0].sha256, realHash)
  const conflict = structuredClone(verified)
  conflict.media.sha256 = await fingerprint(different)
  await assert.rejects(relinkEmergencyBackup(conflict, [originalFile]))
  await assert.rejects(relinkEmergencyBackup(verified, [different]))
  const renamed = new File([originalFile], 'renamed.wav', { type: 'audio/wav' })
  const relinked = await relinkEmergencyBackup(verified, [renamed])
  try {
    assert.equal(relinked.track.hash, realHash)
    assert.equal(relinked.track.pendingHash, undefined)
    assert.equal(relinked.track.title, 'Emergency Interview')
    assert.deepEqual(relinked.tokens, edited.tokens)
    assert.deepEqual(relinked.history?.tokens, edited.tokens)
    const promoted = JSON.parse(projectData(relinked.track, relinked.tokens))
    assert.equal(promoted.format, 'wordcut-edl')
    assert.deepEqual(openDocument(promoted, relinked.track).tokens, edited.tokens)
  } finally {
    relinked.track.buffer.dispose?.()
  }
})

async function mutateScript(id: string, update: (tokens: Record<string, unknown>[]) => void) {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('wordcut-drafts', 1)
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction(['scripts'], 'readwrite')
      const store = tx.objectStore('scripts')
      const get = store.get(id)
      get.onsuccess = () => {
        const tokens = get.result as Record<string, unknown>[]
        update(tokens)
        store.put(tokens, id)
      }
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    }
  })
}

test('tail reviewAfter survives v2 and v5 draft save, reopen, resave, and JSON backup', async () => {
  const words = [
    { start: 0, end: 1, text: 'a', speaker: 'A' },
    { start: 4.1, end: 4.75, text: 'b', speaker: 'A', reviewAfter: true },
  ]
  const h = initial(tokenize(words, 5))
  assert.equal(h.tokens.at(-2)?.reviewAfter, true)
  assert.equal(h.tokens.at(-1)?.kind, 'pause')
  assert.equal(h.tokens.at(-1)?.reviewBefore, true)

  await saveDraft('tail-v2', 0, movie, h)
  const reopenedV2 = await decodeAt('tail-v2', 5)
  assert.deepEqual(reopenedV2.history, h)
  assert.equal(reopenedV2.tokens.at(-2)?.reviewAfter, true)
  const editedV2 = edit(reopenedV2.history, { type: 'rename', from: 'A', to: 'Host' })
  await saveDraft('tail-v2', 1, movie, editedV2)
  const resavedV2 = await decodeAt('tail-v2', 5)
  assert.deepEqual(resavedV2.history, editedV2)
  const backupV2 = JSON.parse(projectData(movie, resavedV2.tokens))
  assert.equal(backupV2.version, 2)
  assert.deepEqual(openDocument(backupV2, movie).tokens, resavedV2.tokens)

  const doc = fromTrack(h.tokens, 5)
  const structured = { ...h, sequence: doc.sequence }
  const trackV5 = { ...movie, assets: [movie], sequence: doc.sequence }
  await saveDraft('tail-v5', 0, trackV5, structured)
  const reopenedV5 = await decodeAt('tail-v5', 5)
  assert.deepEqual(reopenedV5.history, structured)
  assert.equal(reopenedV5.tokens.at(-2)?.reviewAfter, true)
  const editedV5 = edit(reopenedV5.history, { type: 'toggle', indices: [0] })
  await saveDraft('tail-v5', 1, trackV5, editedV5)
  const resavedV5 = await decodeAt('tail-v5', 5)
  assert.deepEqual(resavedV5.history, editedV5)
  const backupV5 = JSON.parse(projectData({ ...trackV5, sequence: resavedV5.history.sequence }, resavedV5.tokens))
  assert.equal(backupV5.version, 5)
  assert.deepEqual(openDocument(backupV5, movie).tokens, resavedV5.tokens)
  assert.equal(openDocument(backupV5, movie).tokens.at(-2)?.reviewAfter, true)
})

test('deleting a word before a reviewAfter tail keeps silence unshortened after draft reload', async () => {
  const { planPauseEdit } = await import('../src/autoPause')
  const silent = {
    ...movie.buffer,
    read: async (from: number, to: number) => [new Float32Array(to - from)],
  }
  const tokens = tokenize(
    [
      { start: 0, end: 1, text: 'Today', speaker: 'A' },
      { start: 2.6, end: 2.9, text: 'um', speaker: 'A' },
      { start: 2.9, end: 4.75, text: 'we', speaker: 'A', reviewAfter: true },
    ],
    5,
  )
  const h = initial(tokens)
  const before = await planPauseEdit(fromTrack(h.tokens, 5), [2], silent)
  assert.deepEqual(before, { type: 'toggle', indices: [2] })

  await saveDraft('pause-v2', 0, movie, h)
  const reopenedV2 = await decodeAt('pause-v2', 5)
  assert.deepEqual(await planPauseEdit(fromTrack(reopenedV2.tokens, 5), [2], silent), before)

  const doc = fromTrack(h.tokens, 5)
  await saveDraft('pause-v5', 0, { ...movie, assets: [movie], sequence: doc.sequence }, { ...h, sequence: doc.sequence })
  const reopenedV5 = await decodeAt('pause-v5', 5)
  assert.deepEqual(
    await planPauseEdit({ tokens: reopenedV5.tokens, sequence: reopenedV5.history.sequence! }, [2], silent),
    before,
  )
})

test('legacy drafts recover missing reviewAfter only for short reviewBefore tails', async () => {
  const shortTail = initial(
    tokenize(
      [
        { start: 0, end: 1, text: 'Today', speaker: 'A' },
        { start: 2.6, end: 2.9, text: 'um', speaker: 'A' },
        { start: 2.9, end: 4.75, text: 'we', speaker: 'A', reviewAfter: true },
      ],
      5,
    ),
  )
  await saveDraft('legacy-short-tail', 0, movie, shortTail)
  await mutateScript('legacy-short-tail', (tokens) => {
    delete tokens[tokens.length - 2].reviewAfter
  })
  const recovered = await decodeAt('legacy-short-tail', 5)
  assert.equal(recovered.tokens.at(-2)?.reviewAfter, true)
  const backup = JSON.parse(projectData(movie, recovered.tokens))
  assert.equal(backup.version, 2)
  assert.deepEqual(openDocument(backup, movie).tokens, shortTail.tokens)

  const longReviewTail = initial(
    tokenize(
      [
        { start: 0, end: 1, text: 'a', speaker: 'A' },
        { start: 3, end: 4, text: 'b', speaker: 'A', reviewAfter: true },
      ],
      5,
    ),
  )
  assert.equal(longReviewTail.tokens.at(-2)?.reviewAfter, undefined)
  assert.equal(longReviewTail.tokens.at(-1)?.reviewBefore, true)
  await saveDraft('legacy-long-review', 0, movie, longReviewTail)
  const reopenedLong = await decodeAt('legacy-long-review', 5)
  assert.equal(reopenedLong.tokens.at(-2)?.reviewAfter, undefined)

  const plainTail = initial(tokenize([{ start: 0, end: 4, text: 'a', speaker: 'A' }], 5))
  await saveDraft('legacy-plain-tail', 0, movie, plainTail)
  const reopenedPlain = await decodeAt('legacy-plain-tail', 5)
  assert.equal(reopenedPlain.tokens.at(-2)?.reviewAfter, undefined)

  const shortPlain = initial(
    tokenize(
      [
        { start: 0, end: 1, text: 'a', speaker: 'A' },
        { start: 4.1, end: 4.75, text: 'b', speaker: 'A', reviewAfter: true },
      ],
      5,
    ),
  )
  await saveDraft('legacy-short-plain', 0, movie, shortPlain)
  await mutateScript('legacy-short-plain', (tokens) => {
    delete tokens[tokens.length - 2].reviewAfter
    delete tokens[tokens.length - 1].reviewBefore
  })
  const reopenedShortPlain = await decodeAt('legacy-short-plain', 5)
  assert.equal(reopenedShortPlain.tokens.at(-2)?.reviewAfter, undefined)
})
