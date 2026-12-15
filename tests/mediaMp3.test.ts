import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AudioSample,
  AudioSampleSink,
  CustomAudioDecoder,
  InputAudioTrack,
  registerDecoder,
  type EncodedPacket,
} from 'mediabunny'
import { makeTrack } from '../src/media'

// Exercise the real MP3 demuxer and paged import in Node without requiring
// WebCodecs. Only decoding is stubbed. Mark the last packet in the fake PCM.
registerDecoder(
  class extends CustomAudioDecoder {
    static supports(codec: string) {
      return codec === 'mp3'
    }
    init() {}
    flush() {}
    close() {}
    decode(packet: EncodedPacket) {
      this.onSample(
        new AudioSample({
          timestamp: packet.timestamp,
          sampleRate: 44100,
          numberOfChannels: 2,
          format: 'f32-planar',
          data: new Float32Array(2 * 1152).fill(packet.data.at(-1) === 42 ? 0.25 : 0),
        }),
      )
    }
  },
)

function frame(small: boolean) {
  // MPEG-1 Layer III, 44.1 kHz stereo, no padding, 64 or 192 kbps.
  const bytes = Buffer.alloc(Math.floor((144000 * (small ? 64 : 192)) / 44100))
  bytes.set([0xff, 0xfb, small ? 0x50 : 0xb0, 0])
  return bytes
}
function recording(mode: 'vbr' | 'xing' | 'cbr', count: number) {
  const large = frame(false),
    small = frame(true)
  const parts = Array.from({ length: count }, (_, i) => (i && mode !== 'cbr' ? small : large))
  parts[count - 1] = Buffer.from(parts[count - 1])
  parts[count - 1][parts[count - 1].length - 1] = 42
  if (mode === 'xing') {
    const tag = frame(false)
    tag.write('Xing', 36)
    tag.writeUInt32BE(1, 40)
    tag.writeUInt32BE(count, 44)
    parts.unshift(tag)
  }
  // Detect MP3 from the file contents, not its name.
  const file = new File([Buffer.concat(parts)], 'audio.bin')
  file.arrayBuffer = async () => {
    throw new Error('Unexpected whole-file read')
  }
  return file
}

for (const mode of ['vbr', 'xing', 'cbr'] as const) {
  test('MP3 import finds the actual last frame in ' + mode, async () => {
    const count = 12000
    const track = await makeTrack(recording(mode, count))
    try {
      assert.equal(track.mp3, true)
      assert.equal(track.duration, (count * 1152) / 44100)
      assert.equal(track.buffer.length, count * 1152)
      const [last] = await track.buffer.read(track.buffer.length - 1, track.buffer.length)
      assert.equal(last[0], 0.25)
    } finally {
      track.buffer.dispose?.()
    }
  })
}

test('cancelling MP3 frame verification stops import before hashing', async () => {
  const controller = new AbortController()
  await assert.rejects(
    makeTrack(recording('vbr', 12000), false, controller.signal, (status) => {
      if (status.includes('MP3')) controller.abort()
    }),
    { name: 'AbortError' },
  )
})

test('a failed MP3 scan never falls back to an estimate from the first frame', async (t) => {
  t.mock.method(InputAudioTrack.prototype, 'computeDuration', async () => {
    throw new Error('Read failure')
  })
  await assert.rejects(makeTrack(recording('vbr', 12000)), /MP3.*WAV/)
})

test('the overview skips already decoded pages, fills holes and limits decoder lifetimes', async (t) => {
  const original = AudioSampleSink.prototype.samples
  const intervals: number[][] = []
  t.mock.method(
    AudioSampleSink.prototype,
    'samples',
    function (this: AudioSampleSink, start: number, end: number) {
      intervals.push([start, end])
      return original.call(this, start, end)
    },
  )
  const track = await makeTrack(recording('cbr', 12000))
  const source = track.buffer
  try {
    for (const n of [8, 24, 32]) await source.read(n * source.sampleRate, n * source.sampleRate + 1)
    intervals.length = 0
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    const off = source.onPeaks!(() => {
      if (source.peaks.at(-1) === 0.25) resolve()
    })
    await promise
    off()
    assert.equal(intervals[0][0], 16)
    assert.equal(intervals[0][1], 24)
    assert.equal(intervals[1][0], 40)
    assert.equal(intervals.at(-1)![1], source.duration)
    for (const [start, end] of intervals) assert.ok(end > start && end - start <= 64.00001)
    const count = intervals.length
    source.onPeaks!(() => {})()
    assert.equal(intervals.length, count)
  } finally {
    source.dispose?.()
  }
})

test('a full foreground render can fill the overview without a second decoder pass', async (t) => {
  const track = await makeTrack(recording('vbr', 1500))
  const s = track.buffer
  try {
    for (let i = 0; i < s.length; i += s.sampleRate * 8)
      await s.read(i, Math.min(s.length, i + s.sampleRate * 8))
    assert.equal(s.peaks.at(-1), 0.25)
    const calls = t.mock.method(AudioSampleSink.prototype, 'samples')
    const off = s.onPeaks!(() => {})
    await new Promise((resolve) => setImmediate(resolve))
    off()
    assert.equal(calls.mock.callCount(), 0)
  } finally {
    s.dispose?.()
  }
})

test('an overview subscriber arriving during decoder shutdown still sees the tail', async (t) => {
  const s = (await makeTrack(recording('vbr', 1500))).buffer
  try {
    const real = AudioSampleSink.prototype.samples
    let calls = 0
    let detach: (() => void) | undefined
    let finish!: () => void
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    t.mock.method(
      AudioSampleSink.prototype,
      'samples',
      async function* (this: AudioSampleSink, start: number, end: number) {
        calls++
        if (calls > 1) {
          yield* real.call(this, start, end)
          return
        }
        try {
          yield new AudioSample({
            timestamp: start,
            sampleRate: 44100,
            numberOfChannels: 2,
            format: 'f32-planar',
            data: new Float32Array(2 * 1152),
          })
        } finally {
          detach = s.onPeaks!(() => {
            if (s.peaks.at(-1) === 0.25) finish()
          })
        }
      },
    )
    s.onPeaks!(() => {})()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls, 2)
    await done
    assert.equal(s.peaks.at(-1), 0.25)
    detach?.()
  } finally {
    s.dispose?.()
  }
})
