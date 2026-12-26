import { test } from 'node:test'
import assert from 'node:assert/strict'
import { watchPlaybackClock, watchPlaybackRead } from '../src/playbackClock'
import { waitForPage } from '../src/source'
import { createMixer } from '../src/mix'
import { renderTrack } from '../src/sequence'
import type { Track } from '../src/project'

test('a frozen audio device stops playback only after queued sound waits six seconds', () => {
  const check = watchPlaybackClock()
  assert.equal(check(0, 0, true), false)
  assert.equal(check(0, 5999, true), false)
  assert.equal(check(0, 6000, true), true)
})
test('real clock movement, even after a long pause in JavaScript, resets the deadline', () => {
  const check = watchPlaybackClock()
  assert.equal(check(2, 10, true), false)
  assert.equal(check(2.001, 9000, true), false)
  assert.equal(check(2.001, 12000, true), false)
  assert.equal(check(2.001, 15000, true), true)
})
test('slow reads, background tabs and a new playback session do not use a stale deadline', () => {
  const check = watchPlaybackClock()
  assert.equal(check(0, 100, true), false)
  assert.equal(check(0, 6200, false), false)
  assert.equal(check(0, 69000, false), false)
  assert.equal(check(0, 90000, true), false)
  assert.equal(check(0, 96000, true), true)
  assert.equal(watchPlaybackClock()(0, 99000, true), false)
})

test('an empty queue times out a hung initial or later read only after 30 continuous foreground seconds', () => {
  for (const at of [0, 12000]) {
    const check = watchPlaybackRead()
    for (let ms = 0; ms < 60000; ms += 500) assert.equal(check(at, ms, false), false)
    for (let ms = 60000; ms < 90000; ms += 500) assert.equal(check(at, ms, true), false)
    assert.equal(check(at, 90000, true), true)
  }
})

test('new frames, hidden tabs, buffered audio and a sleeping computer reset read deadlines', () => {
  const check = watchPlaybackRead()
  for (let ms = 0; ms < 60000; ms += 500)
    assert.equal(check(ms < 25000 ? 0 : 12000, ms, ms !== 46000), false)
  for (let ms = 99000; ms < 129000; ms += 500) assert.equal(check(12000, ms, true), false)
  assert.equal(check(12000, 129000, true), true)
  assert.equal(watchPlaybackRead()(12000, 129000, true), false)
})

test('an expired read retires its pending page but a normal pause does not evict shared audio', async () => {
  let evicted = 0
  const remove = () => {
    evicted++
  }
  let finish!: (value: string) => void
  const shared = {
    promise: new Promise<string>((resolve) => {
      finish = resolve
    }),
  }
  const timeout = new AbortController()
  const pause = new AbortController()
  const one = waitForPage(shared.promise, timeout.signal, remove)
  const two = waitForPage(shared.promise, pause.signal, remove)
  pause.abort()
  await assert.rejects(two, { name: 'AbortError' })
  assert.equal(evicted, 0)
  timeout.abort(new DOMException('Read stalled', 'TimeoutError'))
  await assert.rejects(one, { name: 'TimeoutError' })
  assert.equal(evicted, 1)
  assert.equal(await waitForPage(Promise.resolve('retry'), undefined, remove), 'retry')
  finish('late')
  assert.equal(await shared.promise, 'late')
  const finished = new AbortController()
  assert.equal(await waitForPage(shared.promise, finished.signal, remove), 'late')
  finished.abort(new DOMException('Unrelated', 'TimeoutError'))
  assert.equal(evicted, 1)
  await assert.rejects(waitForPage(shared.promise, AbortSignal.abort(), remove), { name: 'AbortError' })
  await assert.rejects(
    waitForPage(Promise.reject(new Error('disk')), new AbortController().signal, remove),
    /disk/,
  )
})

test('playback cancellation reaches a pending original under a multi-clip arrangement', async () => {
  const rate = 48000,
    seen: (AbortSignal | undefined)[] = []
  let release!: (v: Float32Array[]) => void
  const pending = new Promise<Float32Array[]>((resolve) => {
    release = resolve
  })
  const buffer = {
    sampleRate: rate,
    numberOfChannels: 1,
    duration: 4,
    length: rate * 4,
    peaks: new Float32Array(8),
    async read(start: number, end: number, signal?: AbortSignal) {
      seen.push(signal)
      return seen.length === 1 ? waitForPage(pending, signal, () => {}) : [new Float32Array(end - start)]
    },
  }
  const track = { duration: 4, buffer, name: 'held.wav' } as unknown as Track
  const joined = renderTrack(
    [track],
    [
      { asset: 0, start: 0, end: 1 },
      { asset: 0, start: 2, end: 3 },
    ],
  )
  const mix = createMixer(joined.buffer, [{ start: 0, end: 2 }])
  const session = new AbortController()
  const first = mix.read(0, rate / 4, session.signal)
  assert.equal(seen[0], session.signal)
  session.abort(new DOMException('Late', 'TimeoutError'))
  await assert.rejects(first, { name: 'TimeoutError' })
  const next = new AbortController()
  const pcm = await mix.read(0, rate / 4, next.signal)
  assert.equal(pcm[0].length, rate / 4)
  assert.equal(seen[1], next.signal)
  release([new Float32Array(rate / 4)])
  assert.equal(next.signal.aborted, false)
})
