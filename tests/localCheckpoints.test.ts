import { test, beforeEach, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { openCheckpoint, clearCheckpoints, type PendingCheckpoints } from '../src/localCheckpoint'
import { transcribeLocal, type AsrRequest, type AsrResponse } from '../src/localAsr'
import { windows } from '../src/localAsrAudio'
import { setLanguage } from '../src/i18n'
import type { AudioSource } from '../src/source'

const dbName = 'wordcut-local-asr'
const mediaHash = 'b'.repeat(64)
const audio: AudioSource = {
  duration: 60,
  length: 60 * 16000,
  sampleRate: 16000,
  numberOfChannels: 1,
  peaks: new Float32Array(),
  async read(start, end) {
    return [new Float32Array(end - start).fill(start / 16000)]
  },
}
const slices = [...windows(0, 60)]
const word = { text: 'first', start: 1, end: 2, speaker: 'A' }

beforeEach(async () => {
  setLanguage('en', false)
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(dbName)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('Checkpoint connection leaked'))
  })
})

function replace(t: TestContext, name: string, value: unknown) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, name, old)
    else Reflect.deleteProperty(globalThis, name)
  })
}

function workers(t: TestContext, interruptAt?: number) {
  const reads: number[] = []
  const loads: Extract<AsrRequest, { type: 'load' }>[] = []
  const cancel = new AbortController()
  class Stub {
    onmessage?: (event: { data: AsrResponse }) => void
    postMessage(msg: AsrRequest) {
      const send = (data: AsrResponse) => queueMicrotask(() => this.onmessage?.({ data }))
      if (msg.type === 'load') {
        loads.push(msg)
        send({ type: 'loading', device: 'wasm', bytes: 100 })
        send({ type: 'result', chunks: [] })
        return
      }
      const start = msg.pcm[0]
      reads.push(start)
      if (reads.length === interruptAt) {
        cancel.abort()
        return
      }
      // The last 'join' from one window and first 'join' in the next overlap.
      send({
        type: 'result',
        detectedLanguage: 'en',
        chunks: [
          { text: 'join', timestamp: [2, 2.1] },
          { text: 'at-' + start, timestamp: [3, 4] },
          { text: 'join', timestamp: [start === 0 ? 20 : 22, start === 0 ? 20.1 : 22.1] },
        ],
      })
    }
    terminate() {}
  }
  replace(t, 'document', { baseURI: 'https://example.org/WordCut/' })
  replace(t, 'Worker', Stub)
  return { reads, loads, signal: cancel.signal }
}

test('canceled transcription resumes on reimport at the exact next window, including context, then clears checkpoints', async (t) => {
  const { reads, loads, signal } = workers(t, 3)
  const options = { mediaHash, model: 'base' as const }
  await assert.rejects(transcribeLocal(audio, { ...options, signal }), { name: 'AbortError' })
  assert.deepEqual(reads, [0, 18, 38])
  const status: string[] = []
  const resumed = await transcribeLocal(audio, { ...options, onProgress: (s) => status.push(s) })
  assert.equal(loads[1].detectedLanguage, 'en')
  assert.equal(loads[1].model, 'base')
  assert.deepEqual(reads, [0, 18, 38, 38])
  assert.ok(status.some((s) => s.includes('Resumed at 40 s')))
  assert.deepEqual(
    resumed.map((w) => w.text),
    ['join', 'at-0', 'join', 'at-18', 'join', 'at-38'],
  )
  const fresh = await transcribeLocal(audio, options)
  assert.deepEqual(resumed, fresh)
  assert.deepEqual(reads.slice(4), [0, 18, 38])
  assert.equal(loads.at(-1)?.detectedLanguage, undefined)
})

test('different sources, models, languages, previews and continuation boundaries cannot share checkpoints', async () => {
  const job = await openCheckpoint(mediaHash, 'auto', 'tiny', 0, 60, 'A')
  await job.save(slices[0], [word], 'en')
  assert.equal((await openCheckpoint('a'.repeat(64), 'auto', 'tiny', 0, 60, 'A')).from, 0)
  assert.equal((await openCheckpoint(mediaHash, 'auto', 'base', 0, 60, 'A')).from, 0)
  assert.equal((await openCheckpoint(mediaHash, 'zh', 'tiny', 0, 60, 'A')).from, 0)
  assert.equal((await openCheckpoint(mediaHash, 'auto', 'tiny', 0, 90, 'A')).from, 0)
  assert.equal((await openCheckpoint(mediaHash, 'auto', 'tiny', 60, 120, 'A')).from, 60)
  const resumed = await openCheckpoint(mediaHash, 'auto', 'tiny', 0, 60, 'B')
  assert.equal(resumed.from, 20)
  assert.deepEqual(resumed.words, [{ ...word, speaker: 'B' }])
})

test('replaying raw windows recovers a shifted boundary and its review marker', async () => {
  const open = () => openCheckpoint(mediaHash, 'auto', 'tiny', 0, 60, 'A')
  const job = await open()
  await job.save(slices[0], [{ ...word, start: 20.1, end: 20.4 }])
  await job.save(slices[1], [
    { ...word, start: 19.6, end: 19.9 },
    { ...word, text: 'next', start: 21, end: 21.3 },
  ])
  const resumed = await open()
  assert.equal(resumed.from, 40)
  assert.deepEqual(
    resumed.words.map((w) => w.text),
    ['first', 'next'],
  )
  assert.equal(resumed.words[0].reviewBefore, true)
})

test('a resumed preview continuation remains on absolute times and skips completed silent windows', async (t) => {
  const source = { ...audio, duration: 120, length: 120 * 16000 }
  const job = await openCheckpoint(mediaHash, 'auto', 'tiny', 60, 120, 'A')
  await job.save([...windows(60, 120)][0], [])
  const { reads } = workers(t)
  const words = await transcribeLocal(source, { mediaHash, startSeconds: 60 })
  assert.deepEqual(reads, [78, 98])
  assert.ok(words.length && words.every((w) => w.start >= 80))
})

test('a resumed job keeps the marks for unreadable voice, and a failed job starts over', async (t) => {
  let fail = true
  let runs = 0
  let stop: AbortController | undefined
  class Stub {
    onmessage?: (event: { data: AsrResponse }) => void
    postMessage(msg: AsrRequest) {
      const send = (data: AsrResponse) => queueMicrotask(() => this.onmessage?.({ data }))
      if (msg.type === 'load') return send({ type: 'result', chunks: [] })
      runs++
      if (stop && runs === 2) return stop.abort()
      if (fail) return send({ type: 'result', chunks: [], unread: [[0, 22]], skipped: true })
      send({ type: 'result', chunks: [{ text: 'at' + msg.pcm[0], timestamp: [3, 4] }], unread: [[4, 22]] })
    }
    terminate() {}
  }
  replace(t, 'document', { baseURI: 'https://example.org/WordCut/' })
  replace(t, 'Worker', Stub)
  const options = { mediaHash, model: 'base' as const, device: 'cpu' as const }
  await assert.rejects(transcribeLocal(audio, options), /unreliable/i)
  assert.equal(runs, 3)
  // The retry must read the recording again instead of returning nothing.
  await assert.rejects(transcribeLocal(audio, options), /unreliable/i)
  assert.equal(runs, 6)

  fail = false
  const whole = await transcribeLocal(audio, options)
  assert.equal(whole[1].reviewBefore, true)
  runs = 0
  stop = new AbortController()
  await assert.rejects(transcribeLocal(audio, { ...options, signal: stop.signal }), { name: 'AbortError' })
  stop = undefined
  assert.deepEqual(await transcribeLocal(audio, options), whole)
  assert.equal(runs, 4)
})

test('unavailable IDB cannot stop recognition; pending hash never stalls a trial', async (t) => {
  replace(t, 'indexedDB', undefined)
  const { reads } = workers(t)
  const status: string[] = []
  const words = await transcribeLocal(audio, { mediaHash, onProgress: (s) => status.push(s) })
  assert.ok(status.some((s) => s.includes('Resume unavailable')))
  const trial = await transcribeLocal(audio, { mediaHash: new Promise<string>(() => {}), maxSeconds: 60 })
  assert.deepEqual(words, trial)
  assert.deepEqual(reads, [0, 18, 38, 0, 18, 38])
})

test('damaged or missing windows invalidate the suffix only, and a stale tab cannot write or erase the new session', async () => {
  const open = () => openCheckpoint(mediaHash, 'auto', 'tiny', 0, 60, 'A')
  const first = await open()
  await first.save(slices[0], [word])
  await first.save(slices[2], [])
  const second = await open()
  assert.equal(second.from, 20)
  assert.equal(await first.save(slices[1], []), false)
  assert.equal(await first.clear(), false)
  assert.equal(await second.save(slices[1], [{ ...word, start: 18, end: NaN }]), true)
  let third = await open()
  assert.equal(third.from, 20)
  for (const bad of [[['18', '19']], [[18, 19, 20]], [[19, 18]], [[18, 99]], [[NaN, 19]]] as unknown[]) {
    assert.equal(await third.save(slices[1], [], undefined, bad as [number, number][]), true)
    third = await open()
    assert.equal(third.from, 20, JSON.stringify(bad))
  }
  await third.save(slices[1], [])
  const fourth = await open()
  assert.equal(fourth.from, 40)
  assert.deepEqual(fourth.words, [word])
})

test('old checkpoints are pruned by age and job count', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const open = (n: number) => openCheckpoint(n.toString(16).padStart(64, '0'), 'en', 'tiny', 0, 60, 'A')
  for (let i = 1; i <= 9; i++) {
    now += 100
    await (await open(i)).save(slices[0], [word])
  }
  assert.equal((await open(9)).from, 20)
  assert.equal((await open(1)).from, 0)
  now += 7 * 24 * 60 * 60 * 1000 + 1
  assert.equal((await open(9)).from, 0)
})

test('a checkpoint transaction abort causes a warning, preserves recognition and cleans the earlier prefix on success', async (t) => {
  workers(t)
  const put = IDBObjectStore.prototype.put
  let writes = 0
  t.mock.method(
    IDBObjectStore.prototype,
    'put',
    function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      const r = put.apply(this, args)
      if (this.name === 'parts' && ++writes === 2) this.transaction.abort()
      return r
    },
  )
  const messages: string[] = []
  const words = await transcribeLocal(audio, { mediaHash, onProgress: (s) => messages.push(s) })
  assert.equal(writes, 2)
  assert.equal(words.at(-1)?.text, 'at-38')
  assert.ok(messages.some((s) => s.includes('Resume unavailable')))
  const next = await openCheckpoint(mediaHash, 'auto', 'tiny', 0, 60, 'A')
  assert.equal(next.from, 0)
})

test('a completed transcription stays resumable until the editor accepts it', async (t) => {
  const { reads } = workers(t)
  const pendingCheckpoints: PendingCheckpoints = []
  const canceled = new AbortController()
  const options = { mediaHash, pendingCheckpoints, signal: canceled.signal }
  const first = await transcribeLocal(audio, options)
  canceled.abort() // e.g. while inspecting the gaps before the UI opens the document
  assert.equal(pendingCheckpoints.length, 1)
  assert.deepEqual(reads, [0, 18, 38])
  const accepted: typeof pendingCheckpoints = []
  const next = { mediaHash, pendingCheckpoints: accepted }
  const second = await transcribeLocal(audio, next)
  assert.deepEqual(first, second)
  assert.deepEqual(reads, [0, 18, 38])
  assert.equal(await pendingCheckpoints[0](), false) // previous owner cannot clear the retry
  assert.deepEqual(await clearCheckpoints(accepted), [{ status: 'fulfilled', value: true }])
  assert.equal(accepted.length, 0)
  assert.deepEqual(await transcribeLocal(audio, { mediaHash }), first)
  assert.deepEqual(reads, [0, 18, 38, 0, 18, 38])
})

test('cancel during checkpoint removal leaves the completed windows for the next attempt', async (t) => {
  const { reads } = workers(t)
  const cancel = new AbortController()
  const remove = IDBObjectStore.prototype.delete
  t.mock.method(
    IDBObjectStore.prototype,
    'delete',
    function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      const request = remove.call(this, key)
      if (this.name === 'jobs') cancel.abort()
      return request
    },
  )
  await assert.rejects(transcribeLocal(audio, { mediaHash, signal: cancel.signal }), { name: 'AbortError' })
  const resumed = await transcribeLocal(audio, { mediaHash })
  assert.ok(resumed.length)
  assert.deepEqual(reads, [0, 18, 38])
})

test('a stalled checkpoint transaction aborts instead of writing a late window', async (t) => {
  const job = await openCheckpoint(mediaHash, 'auto', 'tiny', 0, 60, 'A')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const get = IDBObjectStore.prototype.get
  let fired = false
  t.mock.method(
    IDBObjectStore.prototype,
    'get',
    function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      const request = get.call(this, key)
      if (this.name === 'jobs' && !fired) {
        fired = true
        queueMicrotask(() => t.mock.timers.tick(16000))
      }
      return request
    },
  )
  await assert.rejects(job.save(slices[0], [word]), /timed out/)
  assert.equal(fired, true)
  const next = await openCheckpoint(mediaHash, 'auto', 'tiny', 0, 60, 'A')
  assert.equal(next.from, 0)
  assert.deepEqual(next.words, [])
})

test('an unusable decode keeps the last complete checkpoint including untimed fragments', async (t) => {
  let run = 0
  class Stub {
    onmessage?: (event: { data: AsrResponse }) => void
    postMessage(msg: AsrRequest) {
      const send = (data: AsrResponse) => queueMicrotask(() => this.onmessage?.({ data }))
      if (msg.type === 'load') return send({ type: 'result', chunks: [] })
      if (++run > 1) return send({ type: 'error' })
      send({
        type: 'result',
        chunks: [
          { text: 'Hello', timestamp: [0.5, 1.2] },
          { text: 'world', timestamp: [1.2, null] },
        ],
      })
    }
    terminate() {}
  }
  replace(t, 'document', { baseURI: 'https://example.org/WordCut/' })
  replace(t, 'Worker', Stub)
  await assert.rejects(
    transcribeLocal(audio, { mediaHash, device: 'cpu' }),
    /本地转写失败|transcription failed/,
  )
  const saved = await openCheckpoint(mediaHash, 'auto', 'tiny', 0, 60, 'A')
  assert.equal(saved.from, 20)
  assert.deepEqual(saved.words, [{ text: 'Hello world', start: 0.5, end: 1.2, speaker: 'A' }])
})

test('a checkpoint replays the punctuation heard in the next overlap exactly once', async () => {
  const open = () => openCheckpoint(mediaHash, 'auto', 'tiny', 0, 60, 'A')
  const job = await open()
  const end = { ...word, text: 'end', start: 19, end: 19.5 }
  const next = { ...word, text: 'Next', start: 20.2, end: 20.6 }
  await job.save(slices[0], [end])
  await job.save(slices[1], [{ ...end, text: 'end.' }, next])
  for (let i = 0; i < 2; i++) assert.deepEqual((await open()).words, [{ ...end, text: 'end.' }, next])
})

test('an unusable window cannot decide the language of a resumed job', async (t) => {
  const stop = new AbortController()
  const loads: unknown[] = []
  let runs = 0
  class Stub {
    onmessage?: (event: { data: AsrResponse }) => void
    postMessage(msg: AsrRequest) {
      const send = (data: AsrResponse) => queueMicrotask(() => this.onmessage?.({ data }))
      if (msg.type === 'load') {
        loads.push(msg.detectedLanguage)
        return send({ type: 'result', chunks: [] })
      }
      if (++runs === 1)
        return send({
          type: 'result',
          chunks: [],
          unread: [[0, 22]],
          skipped: true,
          detectedLanguage: 'en',
        })
      if (runs === 2) return stop.abort()
      send({ type: 'result', chunks: [{ text: 'hi', timestamp: [3, 4] }] })
    }
    terminate() {}
  }
  replace(t, 'document', { baseURI: 'https://example.org/WordCut/' })
  replace(t, 'Worker', Stub)
  const options = { mediaHash, model: 'base' as const, device: 'cpu' as const }
  await assert.rejects(transcribeLocal(audio, { ...options, signal: stop.signal }), { name: 'AbortError' })
  await transcribeLocal(audio, options)
  assert.deepEqual(loads, [undefined, undefined])
})
