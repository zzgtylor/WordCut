import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fingerprint, openDocument, projectData, type Track } from '../src/project'
import { makeTrack, transcriptionAudio } from '../src/media'
import { edit, initial, tokenize } from '../src/edl'

function header(seconds: number, rate: number, channels: number) {
  const size = seconds * rate * channels * 2
  const result = Buffer.alloc(44)
  result.write('RIFF')
  result.writeUInt32LE(size + 36, 4)
  result.write('WAVEfmt ', 8)
  result.writeUInt32LE(16, 16)
  result.writeUInt16LE(1, 20)
  result.writeUInt16LE(channels, 22)
  result.writeUInt32LE(rate, 24)
  result.writeUInt32LE(rate * channels * 2, 28)
  result.writeUInt16LE(channels * 2, 32)
  result.writeUInt16LE(16, 34)
  result.write('data', 36)
  result.writeUInt32LE(size, 40)
  return result
}

test('fingerprint consumes a stream, supports cancellation and agrees with SHA-256', async () => {
  const bytes = Buffer.alloc(500123, 0x2a)
  const f = new File([bytes], 'demo.aac')
  f.arrayBuffer = async () => {
    throw new Error('Unexpected whole-file read')
  }
  assert.equal(await fingerprint(f), createHash('sha256').update(bytes).digest('hex'))
  await assert.rejects(fingerprint(f, AbortSignal.abort()), { name: 'AbortError' })
})

test('paged stereo WAV preserves channel data and supports non-sequential and cross-page reads', async () => {
  const rate = 44100
  const bytes = Buffer.alloc(rate * 4 * 10)
  for (let i = 0; i < bytes.length; i += 4) {
    bytes.writeInt16LE(8192, i)
    bytes.writeInt16LE(-16384, i + 2)
  }
  const f = new File([header(10, rate, 2), bytes], 'example.wav', { type: 'audio/wav' })
  const track = await makeTrack(f)
  try {
    assert.equal(track.video, undefined)
    assert.equal(track.duration, 10)
    assert.equal(track.buffer.sampleRate, rate)
    assert.equal(track.buffer.numberOfChannels, 2)
    assert.equal(await transcriptionAudio(track), f)
    // The overview should reach the second page even before a seek.
    assert.equal(track.buffer.peaks.at(-1), 0)
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('No background waveform update')), 3000)
      const unsubscribe = track.buffer.onPeaks!(() => {
        if (track.buffer.peaks.at(-1) !== 0.5) return
        unsubscribe()
        clearTimeout(timeout)
        resolve()
      })
    })
    const [a, b] = await track.buffer.read(8 * rate - 10, 8 * rate + 10)
    assert.deepEqual([...a], new Array(20).fill(0.25))
    assert.deepEqual([...b], new Array(20).fill(-0.5))
    assert.equal((await track.buffer.read(0, 1))[1][0], -0.5)
    assert.equal(track.buffer.peaks[0], 0.5)
    await assert.rejects(track.buffer.read(0, track.buffer.length + 1), RangeError)
  } finally {
    track.buffer.dispose?.()
  }
})

test('8 h WAV reads bounded slices at head, page boundary and tail, without a whole-file PCM allocation', async () => {
  const rate = 48000,
    duration = 8 * 3600
  const bytes = header(duration, rate, 1)
  let supplied = 0
  // A virtual disk fixture. Only the requested chunks of this 2.76 GB file exist.
  const file = new File([bytes], 'long.wav', { type: 'audio/wav' })
  const size = 44 + duration * rate * 2
  Object.defineProperty(file, 'size', { value: size })
  file.arrayBuffer = async () => {
    throw Error('Unexpected whole-file read')
  }
  file.slice = (start = 0, end = size) => {
    assert.ok(start >= 0 && start < size && start % 2 === 0)
    assert.ok(end - start <= 2 ** 21, 'Open-ended WAV slice')
    const chunk = new Uint8Array(end - start)
    new Int16Array(chunk.buffer).fill(16384)
    if (start < 44) chunk.set(bytes.subarray(start))
    supplied += chunk.length
    const part = new Blob([chunk])
    // Reproduce WebKit tearing down a live read-ahead stream on reload.
    part.stream = () => {
      throw new DOMException('The I/O read operation failed.', 'NotReadableError')
    }
    return part
  }
  // A paired immutable draft supplies its stored digest. The streaming hash is tested separately.
  const track = await makeTrack(file, false, undefined, undefined, 'a'.repeat(64))
  try {
    const source = track.buffer
    assert.equal(source.duration, duration)
    assert.equal(source.sampleRate, 24000)
    assert.equal(source.numberOfChannels, 1)
    assert.equal(track.audio?.sampleRate, 48000)
    for (const t of [2, 14400, 28799]) {
      const n = t * source.sampleRate
      const [samples] = await source.read(n - 10, n + 10)
      for (const value of samples) assert.ok(Math.abs(value - 0.5) < 1e-6)
    }
    assert.ok(supplied < 32 * 1024 * 1024, 'Partial reads unexpectedly scanned the whole file')
  } finally {
    track.buffer.dispose?.()
  }
})

test('EDL v2 preserves shortened gaps and renamed speakers and protects a truncated tail even after tampering', () => {
  const track = { title: 'Example', name: 'example.wav', duration: 180, hash: 'abc' } as Track
  let h = initial(
    tokenize(
      [
        { text: 'One', speaker: 'A', start: 0, end: 1 },
        { text: 'two.', speaker: 'A', start: 2, end: 3 },
      ],
      180,
    ),
  )
  h = edit(h, { type: 'shorten', indices: [1, 3], keep: 0.27 })
  h = edit(h, { type: 'rename', from: 'A', to: 'Morgan' })
  const d = JSON.parse(projectData(track, h.tokens))
  assert.equal(d.version, 2)
  d.tokens[3].protected = false
  d.tokens[3].deleted = true
  d.tokens[3].keep = 0.001
  assert.deepEqual(openDocument(d, track).tokens, h.tokens)
  d.tokens[1].keep = 3
  assert.throws(() => openDocument(d, track))
  d.version = 1
  assert.equal(openDocument(d, track).tokens[1].keep, undefined)
})

test('avoid uploading a video on cancellation or when duration exceeds the transcription limit', async () => {
  const file = new File([new Uint8Array([0])], 'fixture.mp4', { type: 'video/mp4' })
  const track = { name: file.name, file, duration: 8 * 3600 + 1 } as Track
  await assert.rejects(transcriptionAudio(track, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(transcriptionAudio(track), /8/)
})

test('local imports can start editing before hashing, then bind to exactly the original bytes', async () => {
  const data = Buffer.concat([header(1, 24000, 1), Buffer.alloc(48000)])
  const file = new File([data], 'speech.wav')
  // The indexed reader consumes slices. Stall only the full-file SHA-256 stream.
  let release!: () => void
  file.stream = () =>
    new ReadableStream({
      start(controller) {
        release = () => {
          controller.enqueue(data)
          controller.close()
        }
      },
    })
  const messages: string[] = []
  const t = await makeTrack(file, false, undefined, (s) => messages.push(s), undefined, true)
  try {
    assert.equal(t.hash, '')
    assert.ok(t.pendingHash)
    assert.equal((await t.buffer.read(0, 1))[0].length, 1)
    const reports = messages.length
    release()
    const digest = createHash('sha256').update(data).digest('hex')
    assert.equal(await t.pendingHash, digest)
    assert.equal(messages.length, reports)
    const restored = await makeTrack(file, false, undefined, undefined, digest, true)
    assert.equal(restored.hash, digest)
    assert.equal(restored.pendingHash, undefined)
    restored.buffer.dispose?.()
  } finally {
    t.buffer.dispose?.()
  }
})

test('cancelling the background fingerprint rejects the original pending promise', async () => {
  const file = new File([header(1, 24000, 1), Buffer.alloc(48000)], 'speech.wav')
  file.stream = () => new ReadableStream()
  const controller = new AbortController()
  const t = await makeTrack(file, false, controller.signal, undefined, undefined, true)
  try {
    controller.abort()
    await assert.rejects(t.pendingHash!, { name: 'AbortError' })
  } finally {
    t.buffer.dispose?.()
  }
})

test('one-hour stereo original renders interleaved audio across page boundaries with a disposable decoder', async () => {
  const { renderAudio, qualityFor } = await import('../src/exportAudio')
  const { encodeWav } = await import('../src/wav')
  const { renderTrack } = await import('../src/sequence')
  const rate = 48000,
    seconds = 3600
  const bytes = header(seconds, rate, 2)
  const file = new File([bytes], 'stereo.wav', { type: 'audio/wav' })
  const size = 44 + seconds * rate * 4
  Object.defineProperty(file, 'size', { value: size })
  let supplied = 0
  file.slice = (start = 0, end = size) => {
    assert.ok(end - start <= 2 ** 21, 'Open-ended stereo WAV slice')
    const data = new Uint8Array(end - start)
    for (let i = 0; i < data.length; i++)
      data[i] = start + i < 44 ? bytes[start + i] : [0, 32, 0, 192][(start + i) % 4]
    supplied += data.length
    return new Blob([data])
  }
  const track = await makeTrack(file, false, undefined, undefined, 'b'.repeat(64))
  try {
    const quality = qualityFor(track)
    assert.equal(quality?.sampleRate, 48000)
    assert.equal(quality?.numberOfChannels, 2)
    const hd = renderAudio(track)
    const mix = hd.buffer
    try {
      assert.equal(mix.numberOfChannels, 2)
      assert.equal(mix.sampleRate, rate)
      const [l, r] = await mix.read(rate * 8 - 3, rate * 8 + 3)
      assert.deepEqual([...l], Array(6).fill(0.25))
      assert.deepEqual([...r], Array(6).fill(-0.5))
      const wav = Buffer.from(
        await (await encodeWav(mix, [{ start: seconds - 0.1, end: seconds }])).arrayBuffer(),
      )
      assert.equal(wav.readUInt32LE(24), 48000)
      assert.equal(wav.readUInt16LE(22), 2)
      assert.equal(wav.length, 44 + 4800 * 4)
      // A trimmed head fades in over 3 ms (144 frames at 48 kHz).
      const stereo = (frame: number) => [wav.readInt16LE(44 + frame * 4), wav.readInt16LE(46 + frame * 4)]
      assert.deepEqual(stereo(0), [0, 0])
      assert.deepEqual(stereo(100), [5689, -11378])
      assert.deepEqual(stereo(144), [8192, -16384])
      assert.deepEqual(stereo(2400), [8192, -16384])
    } finally {
      hd.close()
    }
    await assert.rejects(mix.read(0, 1), { name: 'AbortError' })
    assert.equal(track.buffer.sampleRate, 24000)
    assert.equal(track.buffer.numberOfChannels, 1)
    assert.equal(track.buffer.downmixed, true)
    assert.ok(Math.abs((await track.buffer.read(100, 101))[0][0] + 0.125) < 1e-5)
    const timeline = renderTrack(
      [track],
      [
        { asset: 0, start: 0, end: 1 },
        { asset: 0, start: 8, end: 9 },
      ],
    )
    assert.equal(timeline.buffer.downmixed, true)
    const joined = renderAudio(timeline)
    try {
      assert.equal(joined.buffer.numberOfChannels, 2)
      assert.ok(!joined.buffer.downmixed)
      assert.equal(joined.buffer.sampleRate, rate)
      assert.equal(joined.buffer.duration, 2)
      const [a, b] = await joined.buffer.read(60000, 60001)
      assert.equal(a[0], 0.25)
      assert.equal(b[0], -0.5)
    } finally {
      joined.close()
    }
    assert.ok(supplied < 64 * 1024 * 1024)
  } finally {
    track.buffer.dispose?.()
  }
})

test('editing format stays unchanged on short or already full-quality material', async () => {
  const { qualityFor, renderAudio } = await import('../src/exportAudio')
  const track = await makeTrack(new File([header(1, 44100, 1), new Uint8Array(88200)], 'short.wav'))
  try {
    assert.equal(qualityFor(track), undefined)
    const hd = renderAudio(track)
    assert.equal(track.buffer, hd.buffer)
    hd.close()
    assert.equal((await track.buffer.read(20, 40))[0].length, 20)
  } finally {
    track.buffer.dispose?.()
  }
})

test(
  'retry opens a fresh page after a timed-out WAV seek and a late error cannot erase it',
  { timeout: 20000 },
  async (t) => {
    const rate = 16000
    const track = await makeTrack(new File([header(20, rate, 1), new Uint8Array(rate * 40)], 'timeout.wav'))
    const { AudioSampleSink } = await import('mediabunny')
    const samples = AudioSampleSink.prototype.samples
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    t.mock.method(
      AudioSampleSink.prototype,
      'samples',
      function (this: InstanceType<typeof AudioSampleSink>, ...args: Parameters<typeof samples>) {
        if (++calls === 1)
          return (async function* () {
            await gate
            throw new Error('late page')
          })()
        return samples.apply(this, args)
      },
    )
    try {
      const request = new AbortController()
      const start = track.buffer.sampleRate * 9
      const pending = track.buffer.read(start, start + 10, request.signal)
      assert.equal(calls, 1)
      request.abort(new DOMException('Read expired', 'TimeoutError'))
      await assert.rejects(pending, { name: 'TimeoutError' })
      assert.equal((await track.buffer.read(start, start + 10))[0].length, 10)
      assert.equal(calls, 2)
      release()
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal((await track.buffer.read(start, start + 10))[0].length, 10)
      assert.equal(calls, 2)
    } finally {
      release()
      track.buffer.dispose?.()
    }
  },
)

test(
  'retry of a timed-out page works on the first attempt even when both decoders were busy',
  { timeout: 15000 },
  async (t) => {
    const rate = 16000
    const track = await makeTrack(new File([header(40, rate, 1), new Uint8Array(rate * 80)], 'busy.wav'))
    const { AudioSampleSink } = await import('mediabunny')
    const samples = AudioSampleSink.prototype.samples
    const unlock: (() => void)[] = []
    const held = [0, 1].map(
      (i) =>
        new Promise<void>((resolve) => {
          unlock[i] = resolve
        }),
    )
    let calls = 0,
      stopped = 0
    t.mock.method(
      AudioSampleSink.prototype,
      'samples',
      function (this: InstanceType<typeof AudioSampleSink>, ...args: Parameters<typeof samples>) {
        const request = calls++
        const delegate = samples.apply(this, args)
        if (request >= 2) return delegate
        const iter = (async function* () {
          await held[request]
          yield* delegate
        })()
        const close = iter.return.bind(iter)
        iter.return = (...args) => {
          stopped++
          return close(...args)
        }
        return iter
      },
    )
    try {
      const controller = new AbortController()
      const read = (sec: number, signal?: AbortSignal) => {
        const start = track.buffer.sampleRate * sec
        return track.buffer.read(start, start + 10, signal)
      }
      const stuck = read(9, controller.signal)
      const busy = read(17)
      assert.equal(calls, 2)
      controller.abort(new DOMException('Read expired', 'TimeoutError'))
      await assert.rejects(stuck, { name: 'TimeoutError' })
      const retry = read(9)
      assert.equal(stopped, 1)
      assert.equal(calls - stopped, 2, 'only the busy read and retry are active')
      assert.equal((await retry)[0].length, 10, 'retry succeeds before either old read unblocks')
      unlock[1]()
      await busy
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(calls, 3, 'do not reuse the old stalled promise')
      unlock[0]()
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal((await read(9))[0].length, 10)
      assert.equal(calls, 3)
    } finally {
      unlock.forEach((resolve) => resolve())
      track.buffer.dispose?.()
    }
  },
)

test('pending seeks share their retry even as more than four different pages are requested', async (t) => {
  const rate = 24000
  const track = await makeTrack(new File([header(56, rate, 1), new Uint8Array(rate * 112)], 'pending.wav'))
  const { AudioSampleSink } = await import('mediabunny')
  const samples = AudioSampleSink.prototype.samples
  let unlock!: () => void
  const held = new Promise<void>((resolve) => {
    unlock = resolve
  })
  let calls = 0,
    stopped = 0
  t.mock.method(
    AudioSampleSink.prototype,
    'samples',
    function (this: InstanceType<typeof AudioSampleSink>, ...args: Parameters<typeof samples>) {
      calls++
      const delegate = samples.apply(this, args)
      const iter = (async function* () {
        await held
        yield* delegate
      })()
      const close = iter.return.bind(iter)
      iter.return = (...args) => {
        stopped++
        return close(...args)
      }
      return iter
    },
  )
  try {
    const read = (seconds: number, signal?: AbortSignal) =>
      track.buffer.read(rate * seconds, rate * seconds + 10, signal)
    const controller = new AbortController()
    const first = read(9, controller.signal)
    const other = read(17)
    assert.equal(calls, 2)
    controller.abort(new DOMException('Read expired', 'TimeoutError'))
    await assert.rejects(first, { name: 'TimeoutError' })
    const queue = [9, 25, 33, 41, 49, 9].map((sec) => read(sec))
    assert.equal(stopped, 1)
    assert.equal(calls - stopped, 2, 'all remaining seeks wait behind two active readers')
    unlock()
    const results = await Promise.all([other, ...queue])
    assert.ok(results.every(([plane]) => plane.length === 10))
    assert.equal(calls, 7, 'two started reads plus five unique pending seeks')
  } finally {
    unlock()
    track.buffer.dispose?.()
  }
})

test('two timed-out seeks release both slots without waiting for the old iterators', async (t) => {
  const rate = 24000
  const track = await makeTrack(new File([header(40, rate, 1), new Uint8Array(rate * 80)], 'held.wav'))
  const { AudioSampleSink } = await import('mediabunny')
  const samples = AudioSampleSink.prototype.samples
  const finish: (() => void)[] = []
  let calls = 0,
    returns = 0,
    closed = 0
  t.mock.method(
    AudioSampleSink.prototype,
    'samples',
    function (this: InstanceType<typeof AudioSampleSink>, ...args: Parameters<typeof samples>) {
      if (++calls > 2) return samples.apply(this, args)
      const late = new Promise<void>((resolve) => finish.push(resolve))
      return {
        [Symbol.asyncIterator]() {
          return this
        },
        async next() {
          await late
          return { done: false, value: { close: () => closed++ } }
        },
        async return() {
          returns++
          await late
          throw new Error('late cleanup error')
        },
      }
    },
  )
  const read = (sec: number, signal?: AbortSignal) => track.buffer.read(sec * rate, sec * rate + 10, signal)
  try {
    const requests = [new AbortController(), new AbortController()]
    const stalled = requests.map((c, i) => read(9 + 8 * i, c.signal))
    for (const c of requests) c.abort(new DOMException('Read expired', 'TimeoutError'))
    await Promise.all(stalled.map((p) => assert.rejects(p, { name: 'TimeoutError' })))
    const retries = Promise.allSettled([read(9), read(25), read(9)])
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls, 4, 'two distinct pages must start even if neither old seek replies')
    assert.equal(returns, 2)
    assert.ok((await retries).every((r) => r.status === 'fulfilled' && r.value[0].length === 10))
    finish.forEach((release) => release())
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(closed, 2)
    assert.equal(returns, 2)
    assert.equal((await read(9))[0].length, 10)
    assert.equal(calls, 4, 'late samples must not evict recovered pages')
  } finally {
    finish.forEach((release) => release())
    track.buffer.dispose?.()
  }
})

test('a playback timeout leaves a shared export running and permits an independent retry', async (t) => {
  const rate = 24000
  const track = await makeTrack(new File([header(20, rate, 1), new Uint8Array(rate * 40)], 'shared.wav'))
  const { AudioSampleSink } = await import('mediabunny')
  const samples = AudioSampleSink.prototype.samples
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  t.mock.method(
    AudioSampleSink.prototype,
    'samples',
    function (this: InstanceType<typeof AudioSampleSink>, ...args: Parameters<typeof samples>) {
      const delegate = samples.apply(this, args)
      if (++calls > 1) return delegate
      return (async function* () {
        await held
        yield* delegate
      })()
    },
  )
  try {
    const read = (signal?: AbortSignal) => track.buffer.read(rate * 9, rate * 9 + 10, signal)
    const exporting = read()
    const controller = new AbortController()
    const playing = read(controller.signal)
    assert.equal(calls, 1)
    controller.abort(new DOMException('Read expired', 'TimeoutError'))
    await assert.rejects(playing, { name: 'TimeoutError' })
    const retry = await read()
    assert.equal(calls, 2)
    release()
    assert.deepEqual(await exporting, retry)
    assert.deepEqual(await read(), retry)
    assert.equal(calls, 2)
  } finally {
    release()
    track.buffer.dispose?.()
  }
})

test('unresponsive native reads are bounded and recover when the device responds', async (t) => {
  const rate = 24000
  const track = await makeTrack(new File([header(20, rate, 1), new Uint8Array(rate * 40)], 'stalls.wav'))
  const { AudioSampleSink } = await import('mediabunny')
  const samples = AudioSampleSink.prototype.samples
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  t.mock.method(
    AudioSampleSink.prototype,
    'samples',
    function (this: InstanceType<typeof AudioSampleSink>, ...args: Parameters<typeof samples>) {
      if (++calls > 4) return samples.apply(this, args)
      return (async function* () {
        await held
        throw new Error('late native error')
      })()
    },
  )
  try {
    const read = (signal?: AbortSignal) => track.buffer.read(rate * 9, rate * 9 + 1, signal)
    for (let i = 0; i < 4; i++) {
      const c = new AbortController()
      const pending = read(c.signal)
      c.abort(new DOMException('Read expired', 'TimeoutError'))
      await assert.rejects(pending, { name: 'TimeoutError' })
    }
    await assert.rejects(read(), /cannot be decoded|无法分段解码/i)
    assert.equal(calls, 4, 'stop allocating pages while all four stale iterators are blocked')
    release()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal((await read())[0].length, 1)
    assert.equal(calls, 5)
  } finally {
    release()
    track.buffer.dispose?.()
  }
})

test('unused seeks release slots, skip a cancelled queue entry and preserve a shared reader', async (t) => {
  const rate = 24000
  const track = await makeTrack(new File([header(40, rate, 1), new Uint8Array(rate * 80)], 'seek.wav'))
  const { AudioSampleSink } = await import('mediabunny')
  const samples = AudioSampleSink.prototype.samples
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const starts: number[] = []
  t.mock.method(
    AudioSampleSink.prototype,
    'samples',
    function (this: InstanceType<typeof AudioSampleSink>, ...args: Parameters<typeof samples>) {
      starts.push(Math.round(args[0]!))
      if (starts.length > 2) return samples.apply(this, args)
      const reader = this
      return (async function* () {
        await held
        yield* samples.apply(reader, args)
      })()
    },
  )
  try {
    const read = (sec: number, c?: AbortController) =>
      track.buffer.read(rate * sec, rate * sec + 1, c?.signal)
    const keep = read(9)
    const controllers = [new AbortController(), new AbortController(), new AbortController()]
    const cancelled = [9, 17, 25].map((s, i) =>
      assert.rejects(read(s, controllers[i]), { name: 'AbortError' }),
    )
    const next = read(33)
    assert.deepEqual(starts, [8, 16])
    for (const c of controllers) c.abort()
    await Promise.all(cancelled)
    assert.equal((await next)[0].length, 1)
    assert.deepEqual(starts, [8, 16, 32])
    release()
    assert.equal((await keep)[0].length, 1)
  } finally {
    release()
    track.buffer.dispose?.()
  }
})

test('closing during iterator creation returns the iterator without requesting a sample', async (t) => {
  const rate = 24000
  const track = await makeTrack(new File([header(20, rate, 1), new Uint8Array(rate * 40)], 'race.wav'))
  const { AudioSampleSink } = await import('mediabunny')
  let started = 0,
    stopped = 0
  t.mock.method(AudioSampleSink.prototype, 'samples', () => ({
    [Symbol.asyncIterator]() {
      track.buffer.dispose?.()
      return this
    },
    async next() {
      started++
      return { done: true }
    },
    async return() {
      stopped++
      return { done: true }
    },
  }))
  try {
    await assert.rejects(track.buffer.read(rate * 9, rate * 9 + 1), { name: 'AbortError' })
    assert.equal(started, 0)
    assert.equal(stopped, 1)
  } finally {
    track.buffer.dispose?.()
  }
})

test('closing during a cached read cannot return audio or queue the next page after disposal', async () => {
  const rate = 24000
  const track = await makeTrack(new File([header(20, rate, 1), new Uint8Array(rate * 40)], 'cached.wav'))
  const results: string[] = []
  const reads = [0, rate * 8 - 1].map((from) =>
    track.buffer.read(from, from + 2).then(
      () => results.push('completed'),
      (e) => results.push(e.name),
    ),
  )
  track.buffer.dispose?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(results, ['AbortError', 'AbortError'])
  await Promise.all(reads)
})

test('queue timeouts drop an orphan immediately but preserve a shared pending export', async (t) => {
  const rate = 24000
  const track = await makeTrack(new File([header(48, rate, 1), new Uint8Array(rate * 96)], 'queued.wav'))
  const { AudioSampleSink } = await import('mediabunny')
  const samples = AudioSampleSink.prototype.samples
  const starts: number[] = []
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  t.mock.method(
    AudioSampleSink.prototype,
    'samples',
    function (this: InstanceType<typeof AudioSampleSink>, ...args: Parameters<typeof samples>) {
      starts.push(Math.round(args[0]!))
      const reader = this
      return (async function* () {
        await held
        yield* samples.apply(reader, args)
      })()
    },
  )
  try {
    const read = (s: number, c?: AbortController) => track.buffer.read(s * rate, s * rate + 1, c?.signal)
    const pending = [read(9), read(17)]
    const c = new AbortController()
    // Both waiters on 25 time out in the same turn. Only 33 has a live export.
    const expired = [25, 25, 33].map((s) => assert.rejects(read(s, c), { name: 'TimeoutError' }))
    pending.push(read(33), read(41))
    c.abort(new DOMException('Read expired', 'TimeoutError'))
    pending.push(read(25), read(33))
    assert.deepEqual(starts, [8, 16])
    release()
    await Promise.all([...expired, ...pending])
    assert.deepEqual(starts, [8, 16, 32, 40, 24])
  } finally {
    release()
    track.buffer.dispose?.()
  }
})

test('closing a reader releases active and queued consumers even if the decoder never replies', async (t) => {
  const rate = 24000
  const track = await makeTrack(new File([header(56, rate, 1), new Uint8Array(rate * 112)], 'close.wav'))
  const { AudioSampleSink } = await import('mediabunny')
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  t.mock.method(AudioSampleSink.prototype, 'samples', async function* () {
    calls++
    await blocked
    throw new DOMException('Closed', 'AbortError')
  })
  const errors: string[] = []
  const reads = [9, 17, 25, 33, 41, 49].map((second) =>
    track.buffer.read(second * rate, second * rate + 1).then(
      () => errors.push('completed'),
      (e) => errors.push(e.name),
    ),
  )
  try {
    assert.equal(calls, 2)
    track.buffer.dispose?.()
    track.buffer.dispose?.()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual([...errors], Array(6).fill('AbortError'))
    await assert.rejects(track.buffer.read(0, 1), { name: 'AbortError' })
    assert.equal(calls, 2)
  } finally {
    release()
    await Promise.all(reads)
    track.buffer.dispose?.()
  }
})

test('demo alignment removes only verified codec padding and preserves both ends of speech', async () => {
  const initial = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext')
  const file = new File([await readFile('public/demo-en.mp3')], 'demo-en.mp3')
  try {
    for (const [lead, tail, trusted, peak, trim, extra] of [
      [576, 576, true, 4298, true],
      [1105, 47, true, 4298, true],
      [0, 0, true, 4298, false],
      [576, 576, false, 4298, false],
      [576, 576, true, 8200, false],
      [576, 576, true, 100, false],
      // Do not infer a cut from a decoder spike, equal peaks or a damaged window.
      [576, 576, true, 4298, false, [0, -1.5]],
      [576, 576, true, 4298, false, [0, -1]],
      [576, 576, true, 4298, false, [4600, -1]],
      [576, 576, true, 4298, false, [4900, -1]],
      [576, 576, true, 4298, false, [5, NaN]],
      [576, 576, true, 4298, true, [600, -0.25]],
    ] as const) {
      const data = new Float32Array(720000 + lead + tail)
      data[lead] = 0.25
      data[lead + peak] = 1
      data[lead + 719999] = -0.25
      if (extra) data[extra[0]] = extra[1]
      Object.defineProperty(globalThis, 'OfflineAudioContext', {
        configurable: true,
        value: class {
          async decodeAudioData() {
            return {
              length: data.length,
              sampleRate: 24000,
              numberOfChannels: 1,
              getChannelData: () => data,
            }
          }
        },
      })
      const other = new File([file.slice(0, -1), new Uint8Array([101])], file.name)
      const track = await makeTrack(trusted ? file : other, true)
      const pcm = track.buffer
      try {
        assert.equal(pcm.length, trim ? 720000 : data.length)
        assert.equal(pcm.duration, pcm.length / 24000)
        assert.equal((await pcm.read(0, 1))[0][0], data[trim ? lead : 0])
        assert.equal(
          (await pcm.read(pcm.length - 1, pcm.length))[0][0],
          data[trim ? lead + 719999 : data.length - 1],
        )
      } finally {
        pcm.dispose?.()
      }
    }
  } finally {
    if (initial) Object.defineProperty(globalThis, 'OfflineAudioContext', initial)
    else Reflect.deleteProperty(globalThis, 'OfflineAudioContext')
  }
})

test('a resampled PCM WAV keeps its exact source duration and original sound near the end', async () => {
  const initial = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext')
  try {
    for (const drift of [-1, -5, 1, 0]) {
      const size = 6 * 48000 + drift
      Object.defineProperty(globalThis, 'OfflineAudioContext', {
        configurable: true,
        value: class {
          async decodeAudioData() {
            return {
              numberOfChannels: 1,
              sampleRate: 48000,
              length: size,
              duration: size / 48000,
              getChannelData: () => new Float32Array(size).fill(drift ? 0 : 0.25),
            }
          }
        },
      })
      const data = Buffer.alloc(8000 * 6 * 2)
      for (let i = 0; i < data.length; i += 2) data.writeInt16LE(8192, i)
      const track = await makeTrack(
        new File([header(6, 8000, 1), data], 'three.wav', { type: 'audio/wav' }),
      )
      try {
        assert.equal(track.buffer.length, 288000)
        assert.equal(track.duration, 6)
        const [tail] = await track.buffer.read(287000, 288000)
        assert.ok(Math.abs(tail[500] - 0.25) < 0.001)
      } finally {
        track.buffer.dispose?.()
      }
    }
  } finally {
    if (initial) Object.defineProperty(globalThis, 'OfflineAudioContext', initial)
    else Reflect.deleteProperty(globalThis, 'OfflineAudioContext')
  }
})

test('a failed speculative read cannot crash the editor or conceal a failed requested read', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {})
  const failing = (rate: number) => {
    const bytes = Buffer.concat([header(20, rate, 1), Buffer.alloc(40 * rate)])
    const file = new File([bytes], 'prefetch.wav', { type: 'audio/wav' })
    file.slice = (start = 0, end = file.size) => {
      const blob = new Blob()
      blob.stream = () => {
        let pos = start
        return new ReadableStream<Uint8Array<ArrayBuffer>>(
          {
            pull(c) {
              if (pos === end) return c.close()
              if (pos >= 131072)
                return c.error(new DOMException('The I/O read operation failed.', 'NotReadableError'))
              const stop = Math.min(131072, end)
              c.enqueue(new Uint8Array(bytes.subarray(pos, stop)))
              pos = stop
            },
          },
          { highWaterMark: 0 },
        )
      }
      return blob
    }
    return makeTrack(file, false, undefined, undefined, 'b'.repeat(64))
  }
  const media = await failing(6000)
  try {
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(warnings.mock.callCount(), 1)
    assert.equal((await media.buffer.read(0, 8))[0].length, 8)
    await assert.rejects(media.buffer.read(17 * media.buffer.sampleRate, 18 * media.buffer.sampleRate))
  } finally {
    media.buffer.dispose?.()
  }
  await assert.rejects(failing(8000))
})
test('page exit releases the current readers once and keeps cached pages resumable', async () => {
  const { releaseOnExit } = await import('../src/source')
  const target = new EventTarget()
  let count = 0
  const first = { dispose: () => count++ },
    second = { dispose: () => (count += 2) }
  let sources = [first]
  const off = releaseOnExit(target as Window, () => sources)
  const hide = (persisted: boolean) =>
    target.dispatchEvent(Object.assign(new Event('pagehide'), { persisted }))
  hide(true)
  assert.equal(count, 0)
  sources = [first, second, first]
  hide(false)
  assert.equal(count, 3)
  off()
  hide(false)
  assert.equal(count, 3)
})

test('fingerprinting rejects a truncated or extended stream even if it closes without an error', async () => {
  for (const text of ['ab', 'abcde']) {
    const source = new File(['abcd'], 'track.wav')
    source.stream = () => new Blob([text]).stream()
    await assert.rejects(fingerprint(source), { name: 'NotReadableError' })
  }
  assert.equal(await fingerprint(new Blob()), createHash('sha256').digest('hex'))
})

test('verified cloud peaks skip the background scan, keep seeks exact and never stand in for the original hash', async () => {
  const seconds = 25,
    rate = 24000
  const data = Buffer.alloc(rate * seconds * 2)
  data.writeInt16LE(-16384, data.length - 2)
  const f = new File([header(seconds, rate, 1), data], 'distant.wav', { type: 'audio/wav' })
  const peaks = new Float32Array(seconds * 200)
  peaks[peaks.length - 1] = 0.5
  const { wholeOverview } = await import('../src/source')
  const track = await makeTrack(f, false, undefined, undefined, undefined, false, {
    duration: seconds,
    peaks,
  })
  try {
    assert.equal(track.buffer.peaksReady?.(), true)
    assert.equal(track.buffer.peaks, peaks)
    assert.equal(
      track.hash,
      createHash('sha256')
        .update(Buffer.from(await f.arrayBuffer()))
        .digest('hex'),
    )
    await wholeOverview(track.buffer, AbortSignal.timeout(1000))
    const n = track.buffer.length
    assert.equal((await track.buffer.read(n - 1, n))[0][0], -0.5)
  } finally {
    track.buffer.dispose?.()
  }
  for (const other of [
    { duration: seconds + 0.25, peaks },
    { duration: seconds, peaks: peaks.slice(0, 10) },
  ]) {
    const local = await makeTrack(f, false, undefined, undefined, undefined, false, other)
    try {
      assert.equal(local.buffer.peaksReady?.(), false)
      assert.equal(local.buffer.peaks.at(-1), 0)
      await wholeOverview(local.buffer, AbortSignal.timeout(2000))
      assert.equal(local.buffer.peaks.at(-1), 0.5)
    } finally {
      local.buffer.dispose?.()
    }
  }
})
