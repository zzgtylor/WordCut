import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AudioSample,
  AudioSampleSink,
  CustomAudioDecoder,
  EncodedPacketSink,
  InputAudioTrack,
  registerDecoder,
  type EncodedPacket,
} from 'mediabunny'
import { makeTrack } from '../src/media'
import { renderTrack } from '../src/sequence'
import { wholeOverview } from '../src/source'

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

// Stub only Web Audio. Use the actual MP3 frame index and make every
// packet and channel distinguishable at the decoder boundaries.
function webAudio(
  t: import('node:test').TestContext,
  mode: 'ok' | 'short' | 'error' | 'mono' | 'trailing-silence' | 'advanced',
  rightOnly = false,
) {
  const spans: number[] = []
  const values = {
    navigator: { vendor: 'Apple Computer, Inc.' },
    OfflineAudioContext: class {
      async decodeAudioData(data: ArrayBuffer) {
        const frames: number[] = []
        const bytes = new Uint8Array(data)
        for (let i = 0; i < bytes.length;) {
          assert.equal(bytes[i], 0xff)
          frames.push(bytes[i + 12])
          i += frame(bytes[i + 2] === 0x50).length
        }
        spans.push(frames.length)
        if (mode === 'error') throw new Error('unsupported MP3 window')
        const length = frames.length * 1152 - Number(mode === 'short')
        return {
          sampleRate: 44100,
          length,
          numberOfChannels: mode === 'mono' ? 1 : 2,
          getChannelData(channel: number) {
            const out = new Float32Array(length)
            if (rightOnly && !channel) return out
            for (const [i, n] of frames.entries())
              out.fill(((channel ? -1 : 1) * n) / 256, i * 1152, (i + 1) * 1152)
            if (mode === 'advanced') out.copyWithin(0, 529)
            if (mode === 'trailing-silence' || mode === 'advanced') out.fill(0, length - 529)
            return out
          },
        }
      }
    },
  }
  for (const [key, value] of Object.entries(values)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  return spans
}

test('WebKit MP3 windows align variable-rate packets at either side of a page and keep stereo', async (t) => {
  const spans = webAudio(t, 'ok')
  const count = 12000
  const frames = Array.from({ length: count }, (_, i) => {
    const b = frame(i % 5 !== 0)
    b[12] = 1 + (i % 250)
    return b
  })
  const tag = frame(false)
  tag.write('Xing', 36)
  tag.writeUInt32BE(1, 40)
  tag.writeUInt32BE(count, 44)
  tag.write('LAME', 48)
  tag[48 + 21] = 36 // 576 encoder samples + 529 decoder samples
  const s = (await makeTrack(new File([Buffer.concat([tag, ...frames])], 'irregular.bin'))).buffer
  assert.equal(s.length, count * 1152 - 1105)
  try {
    const page = 8 * s.sampleRate
    for (const stop of [s.length, 9 * page + 2, page + 1, 3]) {
      const data = await s.read(stop - 3, stop)
      for (let i = 0; i < 3; i++) {
        const expected = (1 + (Math.floor((stop - 3 + i + 1105) / 1152) % 250)) / 256
        assert.equal(data[0][i], expected)
        assert.equal(data[1][i], -expected)
      }
    }
    const ready = new Promise<void>((resolve) => {
      s.onPeaks!(() => {
        if (s.peaks[Math.floor((s.peaks.length * 300) / s.duration)] > 0) resolve()
      })
    })
    await ready
    assert.ok(spans.length > 12)
    assert.ok(spans.every((n) => n > 0 && n * 1152 < 12 * s.sampleRate))
  } finally {
    s.dispose?.()
  }
})

for (const mode of ['short', 'error', 'mono'] as const) {
  test('WebKit switches back to packet decoding once for a ' + mode + ' MP3 window', async (t) => {
    const spans = webAudio(t, mode)
    const s = (await makeTrack(recording('vbr', 12000))).buffer
    try {
      const [last] = await s.read(s.length - 1, s.length)
      assert.equal(last[0], 0.25)
      assert.equal(spans.length, 1)
    } finally {
      s.dispose?.()
    }
  })
}

test('the original-quality stereo reader contributes complete pages to the editing overview', async (t) => {
  t.mock.method(InputAudioTrack.prototype, 'computeDuration', async () => 3600)
  const s = (await makeTrack(recording('vbr', 1500))).buffer
  const original = s.original!.open()
  try {
    assert.equal(s.numberOfChannels, 1)
    assert.equal(original.numberOfChannels, 2)
    await original.read(8 * 44100, 8 * 44100 + 1)
    const calls = t.mock.method(AudioSampleSink.prototype, 'samples')
    s.onPeaks!(() => {})()
    assert.equal(calls.mock.calls[0].arguments[0], 16)
  } finally {
    original.dispose?.()
    s.dispose?.()
  }
})

for (const name of ['AbortError', 'NotReadableError'] as const) {
  test('a WebKit packet ' + name + ' propagates without retrying the same read', async (t) => {
    const spans = webAudio(t, 'ok')
    const s = (await makeTrack(recording('vbr', 12000))).buffer
    try {
      const fallback = t.mock.method(AudioSampleSink.prototype, 'samples')
      const fail = t.mock.method(EncodedPacketSink.prototype, 'getNextPacket', async () => {
        throw new DOMException('interrupted source', name)
      })
      await assert.rejects(s.read(s.length - 1, s.length), { name })
      assert.equal(fail.mock.callCount(), 1)
      assert.equal(fallback.mock.callCount(), 0)
      fail.mock.restore()
      await s.read(s.length - 1, s.length)
      assert.equal(spans.length, 2)
    } finally {
      s.dispose?.()
    }
  })
}

for (const fault of ['hole', 'tail', 'empty']) {
  test('a missing MP3 ' + fault + ' cannot be marked as a valid silent page', async (t) => {
    const s = (await makeTrack(recording('vbr', 1500))).buffer
    try {
      const original = AudioSampleSink.prototype.samples
      const broken = t.mock.method(
        AudioSampleSink.prototype,
        'samples',
        async function* (this: AudioSampleSink, start: number, end: number) {
          if (fault === 'empty') return
          for await (const sample of original.call(this, start, end)) {
            if (
              (fault === 'hole' && sample.timestamp > 33 && sample.timestamp < 33.1) ||
              (fault === 'tail' && sample.timestamp + sample.duration >= s.duration - 0.001)
            )
              sample.close()
            else yield sample
          }
        },
      )
      await assert.rejects(s.read(s.length - 1, s.length), /incomplete|不完整/)
      broken.mock.restore()
      const [last] = await s.read(s.length - 1, s.length)
      assert.equal(last[0], 0.25)
    } finally {
      s.dispose?.()
    }
  })
}

test('WebKit trailing decoder padding never becomes silence at an internal eight-second cut', async (t) => {
  webAudio(t, 'trailing-silence')
  const bytes = frame(true)
  bytes[12] = 64
  const pcm = (await makeTrack(new File([Buffer.concat(Array(12000).fill(bytes))], 'tone.mp3'))).buffer
  try {
    for (const seconds of [8, 16, 24, 32, 40, 48, 56, 64]) {
      const at = seconds * pcm.sampleRate
      const channels = await pcm.read(at - 600, at + 600)
      assert.ok(
        channels[0].every((value) => value === 0.25),
        'left at ' + seconds,
      )
      assert.ok(
        channels[1].every((value) => value === -0.25),
        'right at ' + seconds,
      )
    }
  } finally {
    pcm.dispose?.()
  }
})

test('WebKit leading trim keeps the packet clock through the last non-silent sample', async (t) => {
  webAudio(t, 'advanced')
  const count = 12000
  const packets = Array.from({ length: count }, (_, i) => {
    const b = frame(i % 7 !== 0)
    b[12] = (i % 250) + 1
    return b
  })
  const tag = frame(false)
  tag.write('Xing', 36)
  tag.writeUInt32BE(1, 40)
  tag.writeUInt32BE(count, 44)
  tag.write('LAME', 48)
  tag[69] = 36
  for (const tagged of [true, false]) {
    const offset = tagged ? 1105 : 0
    const data = Buffer.concat(tagged ? [tag, ...packets] : packets)
    const s = (await makeTrack(new File([data], 'live.mp3'))).buffer
    try {
      assert.equal(s.length, count * 1152 - offset)
      for (const at of [0, 44100 * 8 - 600, 44100 * 249, s.length - 1200]) {
        const [left, right] = await s.read(at, at + 1200)
        for (let i = 0; i < left.length; i++) {
          const src = at + i + offset
          const value = src < 529 ? 0 : (1 + (Math.floor(src / 1152) % 250)) / 256
          assert.equal(left[i], value)
          assert.equal(right[i], value ? -value : 0)
        }
      }
    } finally {
      s.dispose?.()
    }
  }
})

test('falling back after successful WebKit windows retains the clock when seeking back to zero', async (t) => {
  webAudio(t, 'advanced')
  const packet = frame(true)
  packet[12] = 64
  const s = (await makeTrack(new File([Buffer.concat(Array(12000).fill(packet))], 'no-xing.mp3'))).buffer
  try {
    t.mock.method(OfflineAudioContext.prototype, 'decodeAudioData', async () => {
      throw new DOMException('This window needs the packet decoder', 'EncodingError')
    })
    const calls = t.mock.method(AudioSampleSink.prototype, 'samples')
    for (let i = 1; i <= 4; i++) await s.read(8 * i * s.sampleRate, 8 * i * s.sampleRate + 1)
    const [again] = await s.read(0, 529)
    assert.ok(again.every((x) => x === 0))
    assert.equal(calls.mock.callCount(), 5)
  } finally {
    s.dispose?.()
  }
})

for (const mode of ['ok', 'advanced'] as const) {
  test(
    'natural silence at a WebKit page end cannot shift a pulse after seeking (' + mode + ')',
    async (t) => {
      const spans = webAudio(t, mode)
      const silence = frame(true)
      const frames = Array.from({ length: 12000 }, (_, i) => {
        if ((i < 50 || i > 100) && i < 351) return silence
        const b = frame(i % 2 === 0)
        b[12] = (i % 250) + 1
        return b
      })
      const s = (await makeTrack(new File([Buffer.concat(frames)], 'silence.mp3'))).buffer
      try {
        const pos = 75 * 1152
        const [first] = await s.read(pos - 1, pos + 1)
        for (let i = 1; i <= 4; i++) await s.read(8 * i * s.sampleRate, 8 * i * s.sampleRate + 1)
        const [again] = await s.read(pos - 1, pos + 1)
        assert.deepEqual([...first], [75 / 256, 76 / 256])
        assert.deepEqual(again, first)
        assert.equal(
          spans.filter((n) => n < 151).length,
          1,
          'calibrate once using a prefix inside the sound',
        )
      } finally {
        s.dispose?.()
      }
    },
  )
  test(
    'a silent first page defers shared calibration for concurrent stereo readers (' + mode + ')',
    async (t) => {
      const spans = webAudio(t, mode, true)
      t.mock.method(InputAudioTrack.prototype, 'computeDuration', async () => 3600)
      const silence = frame(true)
      const packets = Array.from({ length: 2400 }, (_, i) => {
        if (i < 375 || i > 450) return silence
        const b = frame(i % 2 === 0)
        b[12] = (i % 250) + 1
        return b
      })
      const s = (await makeTrack(new File([Buffer.concat(packets)], 'intro.mp3'))).buffer
      const one = s.original!.open(),
        two = s.original!.open()
      try {
        assert.equal(spans.length, 1)
        const pos = 400 * 1152
        const reads = await Promise.all([one.read(pos - 1, pos + 1), two.read(pos - 1, pos + 1)])
        for (const [left, right] of reads) {
          assert.ok(left.every((x) => x === 0))
          assert.deepEqual([...right], [-150 / 256, -151 / 256])
        }
        assert.equal(spans.length, 4, 'one intro, two concurrent reads and one shared probe')
        const later = s.original!.open()
        try {
          const [, right] = await later.read(pos - 1, pos + 1)
          assert.deepEqual(right, reads[0][1])
          assert.equal(spans.length, 5, 'a new render keeps the same packet clock')
        } finally {
          later.dispose?.()
        }
      } finally {
        one.dispose?.()
        two.dispose?.()
        s.dispose?.()
      }
    },
  )
}

test('waiting for the whole overview ends once it is filled, given up or cancelled', async (t) => {
  const open = async () => (await makeTrack(recording('cbr', 12000))).buffer
  const never = new AbortController().signal
  const track = await makeTrack(recording('cbr', 12000))
  const source = track.buffer
  // Two recordings in one document share the same reader of the overview.
  const view = renderTrack(
    [track],
    [
      { asset: 0, start: 0, end: 100 },
      { asset: 0, start: source.duration - 100, end: source.duration },
    ],
  ).buffer
  try {
    assert.equal(source.peaksReady!(), false)
    assert.equal(view.peaksReady!(), false)
    await wholeOverview(source, never)
    assert.equal(source.peaks.at(-1), 0.25)
    assert.equal(view.peaksReady!(), true)
    assert.ok(view.peaks.at(-1)! > 0)
    await wholeOverview(source, never)
    await wholeOverview(view, never)
    await wholeOverview({ ...source, onPeaks: undefined, peaksReady: undefined }, never)
  } finally {
    source.dispose?.()
  }

  const cancelled = await open()
  const controller = new AbortController()
  const wait = wholeOverview(cancelled, controller.signal)
  controller.abort()
  await assert.rejects(wait, { name: 'AbortError' })
  await assert.rejects(wholeOverview(cancelled, controller.signal), { name: 'AbortError' })
  cancelled.dispose?.()

  const broken = await open()
  t.mock.method(AudioSampleSink.prototype, 'samples', () => {
    throw new Error('broken')
  })
  await wholeOverview(broken, never)
  assert.equal(broken.peaksReady!(), true)
  broken.dispose?.()
})
