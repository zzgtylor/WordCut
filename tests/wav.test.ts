import assert from 'node:assert/strict'
import test from 'node:test'
import { createMixer } from '../src/mix'
import type { AudioSource } from '../src/source'
import { encodeWav } from '../src/wav'

function audio(...channels: Float32Array[]): AudioSource {
  return {
    sampleRate: 8000,
    length: channels[0].length,
    numberOfChannels: channels.length,
    duration: channels[0].length / 8000,
    peaks: new Float32Array(),
    read: async (a, b) => channels.map((c) => c.subarray(a, b)),
  }
}

const span = (first: number, last: number) => ({ start: first / 8000, end: last / 8000 })
const tag = (bytes: ArrayBuffer, i: number) => new TextDecoder().decode(bytes.slice(i, i + 4))
const samples = (view: DataView, index: number) => view.getInt16(44 + 2 * index, true)

test('stereo PCM preserves source ends, interleaves channels and clamps peaks', async () => {
  const left = Float32Array.of(1.2, -0.5, 0)
  const right = Float32Array.of(-2, 0.5, 1)
  const result = await encodeWav(audio(left, right), [span(0, 3)])
  const bytes = await result.arrayBuffer()
  const view = new DataView(bytes)
  assert.equal(result.type, 'audio/wav')
  assert.equal(tag(bytes, 0), 'RIFF')
  assert.equal(view.getUint32(4, true), 48)
  assert.equal(tag(bytes, 8), 'WAVE')
  assert.equal(tag(bytes, 12), 'fmt ')
  assert.equal(view.getUint16(20, true), 1)
  assert.equal(view.getUint16(22, true), 2)
  assert.equal(view.getUint32(24, true), 8000)
  assert.equal(view.getUint32(28, true), 32000)
  assert.equal(view.getUint16(32, true), 4)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(tag(bytes, 36), 'data')
  assert.equal(view.getUint32(40, true), 12)
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => samples(view, i)),
    [32767, -32768, -16384, 16384, 0, 32767],
  )
})

test('discrete multichannel audio uses an extensible PCM header', async () => {
  const source = audio(Float32Array.of(1), Float32Array.of(0), Float32Array.of(-1))
  const bytes = await (await encodeWav(source, [span(0, 1)])).arrayBuffer()
  const view = new DataView(bytes)
  assert.equal(bytes.byteLength, 74)
  assert.equal(view.getUint16(20, true), 0xfffe)
  assert.equal(view.getUint16(22, true), 3)
  assert.equal(view.getUint32(44, true), 1)
  assert.equal(tag(bytes, 60), 'data')
  assert.equal(view.getUint32(64, true), 6)
  assert.equal(view.getInt16(72, true), -32768)
})

test('rounds ranges, joins adjacent spans, and uses true 15ms handles on both sides of a cut', async () => {
  const left = new Float32Array(3000),
    right = new Float32Array(3000)
  left.fill(0.5, 0, 1500)
  right.fill(0.5, 1500)
  const result = await encodeWav(audio(left, right), [span(0, 39.8), span(40.1, 999.8), span(2000.2, 3000)])
  const view = new DataView(await result.arrayBuffer())
  assert.equal(view.byteLength, 44 + 2000 * 4)
  const L = (i: number) => samples(view, 2 * i) / 32767,
    R = (i: number) => samples(view, 2 * i + 1) / 32767
  for (let i = 0; i < 2000; i++) {
    assert.ok(Math.abs(L(i) ** 2 + R(i) ** 2 - 0.25) < 0.00004)
  }
  const handle = 8000 * 0.015
  assert.equal(R(1000 - handle), 0)
  assert.ok(R(1000 - handle + 1) > 0)
  assert.ok(Math.abs(L(999) - Math.SQRT1_2 * 0.5) < 0.002)
  assert.ok(Math.abs(R(1000) - Math.SQRT1_2 * 0.5) < 0.002)
  assert.ok(L(1000 + handle - 2) > 0)
  assert.equal(L(1000 + handle - 1), 0)
  assert.equal(left[999], 0.5)
})

test('preview seeks into the 15 ms handles match exported WAV at 24 and 48 kHz', async () => {
  for (const sampleRate of [24000, 48000]) {
    const pcm = new Float32Array(sampleRate).fill(0.5, sampleRate / 2)
    const source = { ...audio(pcm), sampleRate, duration: 1 }
    const ranges = [
      { start: 0, end: 0.25 },
      { start: 0.75, end: 1 },
    ]
    const mix = createMixer(source, ranges)
    const view = new DataView(await (await encodeWav(source, ranges)).arrayBuffer())
    const seam = sampleRate / 4
    const h = sampleRate * 0.015
    assert.equal(mix.length, sampleRate / 2)
    assert.equal(view.byteLength, 44 + mix.length * 2)
    for (const [from, to] of [
      [seam - h, seam],
      [seam, seam + h],
    ]) {
      const [preview] = await mix.read(from, to)
      for (let i = from; i < to; i++) {
        const expected = 0.5 * Math.sin((((i - seam + h) / (h * 2 - 1)) * Math.PI) / 2)
        assert.ok(Math.abs(preview[i - from] - expected) < 1e-7)
        assert.equal(samples(view, i), Math.round(preview[i - from] * 32767))
      }
    }
  }
})

test('random-access mixing matches a continuous render at every seam and short island', async () => {
  const c = Float32Array.from({ length: 3000 }, (_, i) => Math.sin(i / 20) * 0.1)
  const m = createMixer(audio(c), [span(5, 1000), span(1200, 1220), span(1600, 1620), span(1623, 2800)])
  const [all] = await m.read(0, m.length)
  for (let i = 0; i < all.length; i += 13) {
    const end = Math.min(i + 13, m.length)
    const [slice] = await m.read(i, end)
    assert.deepEqual(slice, all.subarray(i, end))
    assert.ok(slice.every(Number.isFinite))
  }
})

test('cumulative sample rounding stays aligned across thousands of edits', () => {
  const source = audio(new Float32Array(250000))
  const ranges = Array.from({ length: 2000 }, (_, i) => span(i * 100, i * 100 + 34.4))
  assert.equal(createMixer(source, ranges).length, 2000 * 34.4)
})

test('clipped first and last samples fade while a short retained island keeps its peak', async () => {
  const source = audio(new Float32Array(100).fill(1))
  const view = new DataView(await (await encodeWav(source, [span(2, 7)])).arrayBuffer())
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => samples(view, i)),
    [0, 16384, 32767, 16384, 0],
  )
})

test('chunk boundaries preserve samples and report monotonic progress', async () => {
  const channel = new Float32Array(300000).fill(1)
  const progress: number[] = []
  const result = await encodeWav(audio(channel), [span(0, channel.length)], (p) => progress.push(p))
  const view = new DataView(await result.arrayBuffer())
  assert.equal(view.byteLength, 44 + channel.length * 2)
  assert.equal(samples(view, 262143), 32767)
  assert.equal(samples(view, 262144), 32767)
  assert.ok(progress.length >= 3)
  assert.equal(progress[0], 0)
  assert.equal(progress.at(-1), 1)
  assert.ok(progress.slice(1).every((p, i) => p > progress[i]))
})

test('cancellation works both before export and between chunks', async () => {
  const source = audio(new Float32Array(300000))
  const controller = new AbortController()
  const ranges = [span(0, source.length)]
  await assert.rejects(
    encodeWav(
      source,
      ranges,
      (p) => {
        if (p > 0 && p < 1) setTimeout(() => controller.abort(), 0)
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  )
  await assert.rejects(encodeWav(source, ranges, undefined, controller.signal), { name: 'AbortError' })
})

test('rejects empty, invalid and oversized plans before allocating output', async () => {
  const source = audio(new Float32Array(100))
  await assert.rejects(encodeWav(source, []), /没有可导出/)
  await assert.rejects(encodeWav(source, [span(5, 5.4)]), /没有可导出/)
  await assert.rejects(encodeWav(source, [span(50, 70), span(65, 75)]), /无效/)
  await assert.rejects(encodeWav(source, [span(0, 101)]), /无效/)
  await assert.rejects(encodeWav(source, [span(NaN, 1)]), /无效/)
  const huge = { ...source, length: 2 ** 31, numberOfChannels: 1, sampleRate: 8000 }
  await assert.rejects(encodeWav(huge, [span(0, huge.length)]), /4 GB/)
})

test('a streaming WAV export commits bytes without retaining a duplicate Blob', async () => {
  const src = audio(new Float32Array(180000).fill(0.5))
  const ranges = [span(0, 100000), span(150000, 180000)]
  const file = await encodeWav(src, ranges)
  const blocks: Uint8Array[] = []
  let closed = false
  const stream = new WritableStream<Uint8Array>({
    write(data) {
      blocks.push(data)
    },
    close() {
      closed = true
    },
  })
  const streamed = await encodeWav(src, ranges, undefined, undefined, stream)
  assert.equal(streamed.size, 0)
  assert.equal(closed, true)
  assert.equal(stream.locked, false)
  assert.deepEqual(Buffer.concat(blocks), Buffer.from(await file.arrayBuffer()))
})

test('a short read aborts and rolls back disk output rather than writing silence', async () => {
  const src = audio(new Float32Array(100))
  src.read = async () => [new Float32Array(9)]
  let aborted = false
  const stream = new WritableStream<Uint8Array>({
    abort() {
      aborted = true
    },
  })
  await assert.rejects(encodeWav(src, [span(0, 100)], undefined, undefined, stream), /不完整|incomplete/)
  assert.equal(aborted, true)
  assert.equal(stream.locked, false)
})

test('WAV parts join sample-for-sample even through crossfades, with no extra fades or rounding', async () => {
  const x = Float32Array.from({ length: 310020 }, (_, n) => Math.sin(n / 7))
  const src = audio(x, x),
    ranges = [span(20, 120010), span(130020, 309999)]
  const all = await encodeWav(src, ranges)
  const size = (all.size - 44) / 4
  const bytes = []
  let start = 0
  for (const end of [2, 119960, 120005, 278899, size]) {
    const part = await encodeWav(src, ranges, undefined, undefined, undefined, { start, end })
    assert.equal(part.size, 44 + (end - start) * 4)
    bytes.push(await part.slice(44).arrayBuffer())
    start = end
  }
  assert.deepEqual(await new Blob(bytes).arrayBuffer(), await all.slice(44).arrayBuffer())
  for (const start of [-1, 5.1, 17, size + 1])
    await assert.rejects(encodeWav(src, ranges, undefined, undefined, undefined, { start, end: 17 }))
})

test('the final WAV section follows the actual mixer end across fractional cut points', async () => {
  const src = audio(Float32Array.from({ length: 512 }, (_, i) => Math.sin(i / 13)))
  const cuts = [span(0, 99.3), span(102.2, 275.4), span(286.1, 512)]
  const complete = await encodeWav(src, cuts)
  const tail = await encodeWav(src, cuts, undefined, undefined, undefined, { start: 203 })
  assert.deepEqual(await tail.slice(44).arrayBuffer(), await complete.slice(44 + 203 * 2).arrayBuffer())
})

for (const rejectCommit of [false, true]) {
  test(
    'WAV reports completion only after a ' +
      (rejectCommit ? 'failed' : 'successful') +
      ' write is resolved',
    async () => {
      const progress: number[] = []
      let closed = false
      const stream = new WritableStream<Uint8Array>({
        async close() {
          await new Promise((resolve) => setImmediate(resolve))
          if (rejectCommit) throw new DOMException('storage full', 'QuotaExceededError')
          closed = true
        },
      })
      const result = encodeWav(
        audio(new Float32Array(144000)),
        [span(0, 144000)],
        (n) => {
          progress.push(n)
          if (n === 1) assert.equal(closed, true)
        },
        undefined,
        stream,
      )
      if (rejectCommit) await assert.rejects(result, { name: 'QuotaExceededError' })
      else await result
      assert.equal(progress.includes(1), !rejectCommit)
      assert.equal(stream.locked, false)
    },
  )
}

test('a bounded WAV accounts for all channels and rejects oversize output before reading samples', async () => {
  const { wavBytes } = await import('../src/wav')
  const { MAX_OUTPUT } = await import('../src/cloudProtocol')
  const frames = 300 * 48000
  assert.ok(wavBytes(frames, 2) < MAX_OUTPUT)
  assert.ok(wavBytes(frames, 6) > MAX_OUTPUT)
  const ac = new AbortController()
  let read = false
  const surround: AudioSource = {
    duration: 300,
    sampleRate: 48000,
    length: frames,
    numberOfChannels: 6,
    peaks: new Float32Array(),
    read: async () => {
      read = true
      throw Error('pcm read')
    },
  }
  await assert.rejects(
    encodeWav(surround, [{ start: 0, end: 300 }], undefined, ac.signal, undefined, undefined, MAX_OUTPUT),
    /limit/,
  )
  assert.ok(!read)
  for (const channels of [1, 2, 6]) {
    const source = audio(...Array.from({ length: channels }, () => new Float32Array(40)))
    const expected = wavBytes(40, channels)
    const blob = await encodeWav(
      source,
      [span(0, 40)],
      undefined,
      undefined,
      undefined,
      undefined,
      expected,
    )
    assert.equal(blob.size, expected)
  }
})
