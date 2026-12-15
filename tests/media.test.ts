import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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
    const part = new Blob()
    part.stream = () => {
      let pos = start
      return new ReadableStream({
        pull(controller) {
          const n = Math.min(end - pos, 65536)
          if (!n) return controller.close()
          const chunk = new Uint8Array(n)
          new Int16Array(chunk.buffer).fill(16384)
          if (pos < 44) chunk.set(bytes.subarray(pos))
          pos += n
          supplied += n
          controller.enqueue(chunk)
        },
      })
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
    const part = new Blob()
    part.stream = () => {
      let pos = start
      return new ReadableStream({
        pull(controller) {
          const n = Math.min(end - pos, 65536)
          if (!n) return controller.close()
          const data = new Uint8Array(n)
          for (let i = 0; i < n; i++)
            data[i] = pos + i < 44 ? bytes[pos + i] : [0, 32, 0, 192][(pos + i) % 4]
          supplied += n
          pos += n
          controller.enqueue(data)
        },
      })
    }
    return part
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
    assert.ok(Math.abs((await track.buffer.read(100, 101))[0][0] + 0.125) < 1e-5)
    const timeline = renderTrack(
      [track],
      [
        { asset: 0, start: 0, end: 1 },
        { asset: 0, start: 8, end: 9 },
      ],
    )
    const joined = renderAudio(timeline)
    try {
      assert.equal(joined.buffer.numberOfChannels, 2)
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
