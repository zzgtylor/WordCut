import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { buildPlan, tokenize, type Plan, type Word } from '../src/edl'
import type { Track } from '../src/project'
import { sourceFrames, videoClock, videoSettings } from '../src/videoSettings'
import { encodeMp4, movieDownload, movieFrames, pictureRange } from '../src/videoExport'
import { hdrCodec } from '../src/hdr'
import { canDecodeVideo } from '../src/hevc'
import {
  Input,
  MP4,
  QTFF,
  BlobSource,
  EncodedPacketSink,
  Output,
  MovOutputFormat,
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  EncodedVideoPacketSource,
  InputAudioTrack,
  VideoSample,
  type VideoSampleSink,
} from 'mediabunny'
import { previewCue } from '../src/videoSync'
import { makeTrack } from '../src/media'
import { encodeWav } from '../src/wav'
import { timelineXml } from '../src/exports'

const example = { width: 960, height: 540, fps: 25 }

test('MP4 and bundled XML select the same 559 frames including the four-frame island', async () => {
  const words: Word[] = JSON.parse(await readFile('public/examples/words.json', 'utf8'))
  const tokens = tokenize(words, 30)
  const from = tokens.findIndex((t) => t.text === 'Well,')
  const to = tokens.findIndex((t) => t.text === 'over.')
  for (let i = from; i <= to; i++) tokens[i].deleted = true
  for (const t of tokens) if (t.kind === 'pause' && t.end - t.start > 0.8) t.keep = 0.3
  const plan = buildPlan(tokens, 30)
  const clock = videoClock(plan, 30, videoSettings(example), 1.25)
  const ids = Array.from(clock.timestamps(), (t) => Math.floor((t - 1.25) * 25))
  assert.equal(clock.length, 559)
  const expected = [
    [0, 94],
    // Frames 174 and 301 have centers inside the two cuts. Hold each
    // last valid picture once to cover the rounded output duration.
    [117, 174],
    [173, 174],
    [298, 301],
    [300, 301],
    [319, 486],
    [513, 749],
  ].flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => a + i))
  assert.deepEqual(ids, expected)
  assert.ok(ids.every((n) => plan.cuts.every((c) => (n + 0.5) / 25 < c.start || (n + 0.5) / 25 >= c.end)))
  const track = {
    name: 'before.mp4',
    title: 'Demo',
    duration: 30,
    video: example,
    buffer: { numberOfChannels: 1, sampleRate: 48000 },
  }
  const xml = timelineXml(track, plan, 'fcpxml', { fps: 25 })
  const ranges = [...xml.matchAll(/<asset-clip [^>]* start="(\d+(?:\/25)?)s" duration="(\d+(?:\/25)?)s"/g)]
  const counter = (s: string) => (s.endsWith('/25') ? Number(s.slice(0, -3)) : 25 * Number(s))
  assert.deepEqual(
    ranges.flatMap(([, a, n]) => Array.from({ length: counter(n) }, (_, i) => counter(a) + i)),
    expected,
  )
})

test('output dimensions fit portrait, square and landscape sources with even H.264 pixel counts', () => {
  function dimensions(width: number, height: number, limit: 720 | 1080 | 'source' = 1080) {
    const s = videoSettings({ width, height, fps: 25 }, limit)
    return [s.width, s.height]
  }
  assert.deepEqual(dimensions(2160, 3840), [1080, 1920])
  assert.deepEqual(dimensions(2160, 3840, 720), [720, 1280])
  assert.deepEqual(dimensions(3840, 2160, 'source'), [3840, 2160])
  assert.deepEqual(dimensions(2048, 2048), [1080, 1080])
  assert.deepEqual(dimensions(641, 481), [640, 480])
  assert.deepEqual(dimensions(960, 540), [960, 540])
  assert.equal(videoSettings({ ...example, fps: 120 }).fps, 60)
  assert.equal(videoSettings({ ...example, fps: NaN }).fps, 30)
})

test('a near-integer camera clock produces the same frame count as both XML timelines', () => {
  const duration = 333
  const plan: Plan = { total: duration, clips: [{ start: 0, end: duration, offset: 0 }], cuts: [] }
  for (const raw of [30.003, 29.996, 25.004, 29.97, 23.976, 59.94]) {
    const video = { ...example, fps: raw }
    const track = {
      name: 'camera.mov',
      title: 'Part 1',
      video,
      duration,
      buffer: { numberOfChannels: 2, sampleRate: 48000 },
    }
    const settings = videoSettings(video)
    const frames = videoClock(plan, duration, settings, 0).length
    const xml = timelineXml(track, plan, 'xml')
    assert.equal(frames, Number(xml.match(/<duration>(\d+)<\/duration>/)?.[1]), String(raw))
    const fcp = timelineXml(track, plan, 'fcpxml')
    const parts = fcp.match(/<sequence format="r1" duration="(\d+)(?:\/(\d+))?s"/)!
    assert.equal(Math.round((Number(parts[1]) / Number(parts[2] ?? 1)) * settings.fps), frames)
    if (raw === 30.003) assert.equal(frames, 9990)
  }
  assert.equal(videoSettings({ ...example, fps: 27.123 }).fps, 27.123)
})

test('fractional frame clock stays monotonic and rounds cumulative cuts only', () => {
  const settings = videoSettings({ ...example, fps: 29.97 })
  assert.equal(settings.fps, 30000 / 1001)
  const plan: Plan = { total: 0, clips: [], cuts: [] }
  for (let i = 0; i < 5000; i++) {
    const duration = i % 3 === 0 ? 0.003 : 0.1367
    plan.clips.push({ start: i * 0.15, end: i * 0.15 + duration, offset: plan.total })
    plan.total += duration
  }
  const clock = videoClock(plan, 750, settings, 0)
  assert.equal(clock.length, Math.round(plan.total * settings.fps))
  let last = -1,
    count = 0
  for (const timestamp of clock.timestamps()) {
    assert.ok(timestamp > last && timestamp < 750)
    last = timestamp
    count++
  }
  assert.equal(count, clock.length)
})

test('regular MP4 size patch does not truncate the movie, even across Blob boundaries', async () => {
  const movie = movieDownload()
  const write = (position: number, bytes: number[]) =>
    movie.write({ type: 'write', position, data: Uint8Array.from(bytes) })
  write(0, [1, 2, 3, 4])
  write(4, [5, 6, 7, 8])
  write(3, [12, 13, 14])
  write(8, [9, 10])
  const blob = movie.blob()
  assert.equal(blob.type, 'video/mp4')
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 3, 12, 13, 14, 7, 8, 9, 10])
  assert.throws(() => write(12, [1]))
  assert.throws(() => write(400000000, [1]))
})

test('cancelled, audio-only and empty edits never commit a destination file', async () => {
  const plan = buildPlan([], 3)
  const audioOnly = { name: 'audio.wav' } as Track
  const video = { name: 'video.mp4', video: example } as Track
  for (const [track, p, signal] of [
    [video, plan, AbortSignal.abort()],
    [audioOnly, plan, undefined],
    [video, buildPlan([], 0), undefined],
  ] as const) {
    const events: string[] = []
    const stream = new WritableStream({
      write() {
        events.push('write')
      },
      close() {
        events.push('close')
      },
      abort() {
        events.push('abort')
      },
    })
    await assert.rejects(
      encodeMp4(track, p, undefined, signal, stream),
      signal ? { name: 'AbortError' } : Error,
    )
    assert.deepEqual(events, ['abort'])
    assert.equal(stream.locked, false)
  }
})

// Remux the bundled H.264 keyframe and actual PCM into QuickTime with
// independent track boundaries. No FFmpeg or browser codecs required.
async function movie(videoStart: number, videoEnd: number, audioStart = 0, audioEnd = 8) {
  const src = new Input({
    formats: [MP4],
    source: new BlobSource(new Blob([await readFile('public/examples/before.mp4')])),
  })
  const track = (await src.getPrimaryVideoTrack())!
  const packet = (await new EncodedPacketSink(track).getFirstKeyPacket())!
  const decoderConfig = (await track.getDecoderConfig())!
  src.dispose()
  const out = new Output({ format: new MovOutputFormat(), target: new BufferTarget() })
  const video = new EncodedVideoPacketSource('avc')
  const audio = new AudioSampleSource({ codec: 'pcm-s16' })
  out.addVideoTrack(video, { frameRate: 25 })
  out.addAudioTrack(audio)
  await out.start()
  for (let i = videoStart * 25; i < videoEnd * 25; i++) {
    await video.add(packet.clone({ timestamp: i / 25 }), { decoderConfig })
  }
  const pcm = new AudioSample({
    data: new Float32Array(48000 * (audioEnd - audioStart)).fill(0.25),
    format: 'f32-planar',
    numberOfChannels: 1,
    sampleRate: 48000,
    timestamp: audioStart,
  })
  await audio.add(pcm)
  pcm.close()
  await out.finalize()
  return new File([out.target.buffer!], 'offset.mov', { type: 'video/quicktime' })
}

test('MOV keeps speech before or after picture and aligns preview, MP4 and XML', async () => {
  for (const [start, end] of [
    [0, 3],
    [2, 8],
    [0, 8],
  ]) {
    const track = await makeTrack(await movie(start, end))
    try {
      assert.deepEqual(track.picture, { start, end })
      assert.equal(track.duration, 8)
      const plan = buildPlan([], track.duration)
      const wav = await encodeWav(track.buffer, plan.clips)
      const samples = new DataView(await wav.arrayBuffer())
      assert.equal(wav.size, 44 + 8 * 48000 * 2)
      for (const pos of [44, wav.size - 2]) assert.ok(samples.getInt16(pos, true) > 8000)
      for (const format of ['fcpxml', 'xml'] as const) {
        if (start || end < track.duration) assert.throws(() => timelineXml(track, plan, format), /MP4/)
        else assert.ok(timelineXml(track, plan, format).includes('offset.mov'))
      }
      // Decode only requested frames. A white pixel marks real picture.
      const sink: Pick<VideoSampleSink, 'samplesAtTimestamps'> = {
        async *samplesAtTimestamps(times) {
          for await (const t of times) {
            assert.ok(t >= start && t < end)
            yield new VideoSample(new Uint8Array(6).fill(235), {
              format: 'I420',
              codedWidth: 2,
              codedHeight: 2,
              timestamp: t,
            })
          }
        },
      }
      const clock = videoClock(plan, track.duration, videoSettings(track.video!), 0)
      let i = 0
      for await (const frame of movieFrames(sink, clock, track.picture, 2, 2)) {
        const at = (i++ + 0.5) / 25
        const cue: NonNullable<ReturnType<typeof previewCue>> = previewCue(plan, at, track.picture)!
        assert.equal(cue.target, at)
        assert.equal(cue.audioOnly, at < start || at >= end)
        assert.equal(frame.timestamp, at)
        const data = new Uint8Array(6)
        await frame.copyTo(data)
        assert.equal(data[0], cue.audioOnly ? 16 : 235)
        frame.close()
      }
      assert.equal(i, 200)
    } finally {
      track.buffer.dispose?.()
    }
  }
})

test('MOV offsets late audio and pads shorter audio with silence without shortening picture', async () => {
  const track = await makeTrack(await movie(0, 8, 2, 6))
  try {
    assert.equal(track.duration, 8)
    for (const [t, level] of [
      [1, 0],
      [2, 0.25],
      [5, 0.25],
      [7, 0],
    ]) {
      const sample = t * track.buffer.sampleRate
      assert.equal((await track.buffer.read(sample, sample + 1))[0][0], level)
    }
  } finally {
    track.buffer.dispose?.()
  }
})

test('a native decoder cannot silently substitute only part of a movie', async (t) => {
  const file = await movie(0, 3)
  t.mock.method(InputAudioTrack.prototype, 'canDecode', async () => false)
  const original = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext')
  Object.defineProperty(globalThis, 'OfflineAudioContext', {
    configurable: true,
    value: class {
      async decodeAudioData() {
        return {
          length: 3 * 48000,
          sampleRate: 48000,
          numberOfChannels: 1,
          duration: 3,
          getChannelData: () => new Float32Array(3 * 48000).fill(0.25),
        }
      }
    },
  })
  try {
    await assert.rejects(makeTrack(file), /complete audio|完整解码/)
    const track = await makeTrack(await movie(0, 8, 2, 5))
    assert.equal(track.duration, 8)
    const read = async (at: number) => [...(await track.buffer.read(at - 1, at + 1))[0]]
    assert.deepEqual(await read(2 * 48000), [0, 0.25])
    assert.deepEqual(await read(5 * 48000), [0.25, 0])
  } finally {
    if (original) Object.defineProperty(globalThis, 'OfflineAudioContext', original)
    else Reflect.deleteProperty(globalThis, 'OfflineAudioContext')
  }
})

test('10-bit VP9 levels follow picture size and frame rate', () => {
  assert.equal(hdrCodec('vp9', 1920, 1080, 30), 'vp09.02.40.10')
  assert.equal(hdrCodec('vp9', 1080, 1920, 60), 'vp09.02.41.10')
  assert.equal(hdrCodec('vp9', 3840, 2160, 29.97), 'vp09.02.50.10')
  assert.equal(hdrCodec('vp9', 3840, 2160, 60), 'vp09.02.51.10')
  assert.equal(hdrCodec('vp9', 7680, 4320, 60), 'vp09.02.61.10')
})

test('missing picture in an HDR movie is black in ten bits, not washed out', async () => {
  const clock = {
    length: 1,
    *timestamps() {
      yield 0
    },
  }
  const sink = { async *samplesAtTimestamps() {} }
  const range = { start: 1, end: 2 }
  // Black is 64 in limited range and 0 in full range, where 64 would look gray.
  for (const [fullRange, luma] of [
    [false, 64],
    [true, 0],
  ] as const) {
    const colorSpace = {
      primaries: 'bt2020',
      transfer: 'hlg',
      matrix: 'bt2020-ncl',
      fullRange,
    } as unknown as VideoColorSpaceInit
    let frames = 0
    for await (const frame of movieFrames(sink, clock, range, 4, 2, colorSpace)) {
      frames++
      assert.equal(frame.format, 'I420P10')
      assert.equal(frame.colorSpace.transfer, 'hlg')
      assert.equal(frame.colorSpace.fullRange, fullRange)
      const data = new Uint8Array(frame.allocationSize())
      await frame.copyTo(data)
      assert.deepEqual(Array.from(new Uint16Array(data.buffer)), [
        ...new Array(8).fill(luma),
        ...new Array(4).fill(512),
      ])
      frame.close()
    }
    assert.equal(frames, 1)
  }
})

test('missing picture in an HDR movie has the same proportions as the picture', async () => {
  const clock = {
    length: 1,
    *timestamps() {
      yield 0
    },
  }
  const sink = { async *samplesAtTimestamps() {} }
  const range = { start: 1, end: 2 }
  const colors = {
    primaries: 'bt2020',
    transfer: 'hlg',
    matrix: 'bt2020-ncl',
  } as unknown as VideoColorSpaceInit
  const wide = { displayWidth: 6, displayHeight: 2 }
  const sizes = []
  for await (const frame of movieFrames(sink, clock, range, 4, 2, colors, wide)) {
    sizes.push([frame.codedWidth, frame.codedHeight, frame.squarePixelWidth, frame.squarePixelHeight])
    frame.close()
  }
  assert.deepEqual(sizes, [[4, 2, 6, 2]])
})

test('a picture that cannot get its proportions back is released', async () => {
  const clock = {
    length: 1,
    *timestamps() {
      yield 0
    },
  }
  const frame = new VideoSample(new Uint8Array(12), {
    format: 'I420',
    codedWidth: 4,
    codedHeight: 2,
    timestamp: 0,
  })
  const sink = {
    async *samplesAtTimestamps() {
      yield frame
    },
  }
  const wide = { displayWidth: 6, displayHeight: 2 }
  // Node has no VideoFrame, so the copy fails.
  await assert.rejects(
    movieFrames(sink, clock, { start: 0, end: 1 }, 4, 2, undefined, wide).next(),
    /VideoFrame/,
  )
  assert.throws(() => frame.clone(), /closed/)
})

test('the software HEVC decoder loads only when the browser cannot read a file', async () => {
  let loads = 0
  let works = false
  const load = async () => {
    loads++
    works = true
  }
  const track = (codec: string, native: boolean) => ({
    getCodec: async () => codec,
    canDecode: async () => native || (codec === 'hevc' && works),
  })
  assert.equal(await canDecodeVideo(track('hevc', true), load), true)
  assert.equal(await canDecodeVideo(track('avc', false), load), false)
  assert.equal(loads, 0)
  assert.equal(await canDecodeVideo(track('hevc', false), load), true)
  assert.equal(loads, 1)
  works = false
  const broken = async () => {
    throw new Error('offline')
  }
  assert.equal(await canDecodeVideo(track('hevc', false), broken), false)
})

test('a frame centered at a deleted word belongs to the cut in MP4 and both XML paths', () => {
  const settings = videoSettings(example)
  const duration = 11.28
  const asset = {
    name: 'speech.mp4',
    title: 'Test',
    video: example,
    duration,
    buffer: { numberOfChannels: 1, sampleRate: 48000 },
  }
  const sequence = { ...asset, assets: [asset], sequence: [{ asset: 0, start: 0, end: duration }] }
  for (const [end, first, total] of [
    [3.28, 82, 246],
    [4.17, 104, 224],
  ]) {
    // 25 fps. The visible label on frames 46..81 begins at 1.86 s,
    // exactly at the center of frame 46. It must never flash after a cut.
    const plan: Plan = {
      total: duration - end + 1.86,
      cuts: [{ start: 1.86, end }],
      clips: [
        { start: 0, end: 1.86, offset: 0 },
        { start: end, end: duration, offset: 1.86 },
      ],
    }
    const expected = Array.from({ length: total }, (_, i) => (i < 46 ? i : first + i - 46))
    const ids = Array.from(videoClock(plan, duration, settings, 0).timestamps(), (time) =>
      Math.floor(time * 25),
    )
    assert.deepEqual(ids.slice(45, 48), expected.slice(45, 48))
    assert.deepEqual(ids, expected)
    for (const input of [asset, sequence]) {
      const clock = sourceFrames(input, plan, settings)
      assert.equal(clock.length, total)
      assert.deepEqual(
        clock.runs.flatMap((run) => Array.from({ length: run.length }, (_, i) => run.source + i)),
        expected,
      )
      const xml = timelineXml(input, plan, 'xml', { fps: 25 })
      assert.ok(xml.includes('<start>0</start><end>46</end><in>0</in><out>46</out>'))
      assert.ok(
        xml.includes('<start>46</start><end>' + total + '</end><in>' + first + '</in><out>282</out>'),
      )
      const fcp = timelineXml(input, plan, 'fcpxml', { fps: 25 })
      assert.ok(fcp.includes('offset="46/25s"'))
    }
  }
})
test('cumulative rounding cannot expose the start of the next deleted word', () => {
  const settings = videoSettings(example)
  const tokens = tokenize(
    [0, 1, 1.424, 2.02, 3].map((start, i) => ({
      text: 'word' + i,
      start,
      end: [1, 1.424, 2.02, 3, 4][i],
      speaker: 'Host',
    })),
    4,
  )
  tokens[1].deleted = tokens[3].deleted = true
  const plan = buildPlan(tokens, 4)
  const asset = {
    name: 'a.mp4',
    title: 'A',
    video: example,
    duration: 4,
    buffer: { numberOfChannels: 1, sampleRate: 48000 },
  }
  const track = { ...asset, assets: [asset], sequence: [{ asset: 0, start: 0, end: 4 }] }
  for (const t of [asset, track]) {
    const { length, runs } = sourceFrames(t, plan, settings)
    const ids = runs.flatMap((r) => Array.from({ length: r.length }, (_, i) => r.source + i))
    assert.equal(length, 65)
    assert.ok(
      ids.every((n) => plan.cuts.every((c) => (n + 0.5) / 25 < c.start || (n + 0.5) / 25 >= c.end)),
      ids.join(','),
    )
    assert.deepEqual(ids.slice(38, 42), [49, 49, 75, 76])
    assert.deepEqual(
      ids,
      Array.from(videoClock(plan, 4, settings, 0).timestamps(), (t) => Math.floor(t * 25)),
    )
  }
})

test('physical spans in a flattened highlight cannot borrow a deleted video frame', () => {
  const settings = videoSettings(example)
  const asset = {
    name: 'a.mp4',
    title: 'A',
    duration: 11.28,
    video: example,
    buffer: { numberOfChannels: 1, sampleRate: 48000 },
  }
  const sequence = [
    { asset: 0, start: 1, end: 1.86 },
    { asset: 0, start: 4.17, end: 8.84 },
  ]
  const track = { ...asset, duration: 5.53, sequence, assets: [asset] }
  const { length, runs } = sourceFrames(track, buildPlan([], 5.53), settings)
  const frames = runs.flatMap((r) => Array.from({ length: r.length }, (_, i) => r.source + i))
  assert.equal(length, 138)
  assert.ok(frames.every((f) => (f >= 25 && f < 46) || (f >= 104 && f < 221)))
  assert.equal(frames[0], 25)
})

test('sub-frame pieces cannot borrow an adjacent deleted frame even when their output quota rounds up', () => {
  const settings = videoSettings(example)
  const plan: Plan = {
    clips: [
      { start: 0.04, end: 0.08, offset: 0 },
      { start: 0.11, end: 0.139, offset: 0.04 },
      { start: 0.4, end: 0.6, offset: 0.069 },
    ],
    cuts: [
      { start: 0, end: 0.04 },
      { start: 0.08, end: 0.11 },
      { start: 0.139, end: 0.4 },
    ],
    total: 0.269,
  }
  const ids = Array.from(videoClock(plan, 0.6, settings, 0).timestamps(), (t) => Math.floor(t * 25))
  assert.deepEqual(ids, [1, 1, 10, 11, 12, 13, 14])
})

test('decoded VFR frames on both sides of a cut must have a retained midpoint', async () => {
  for (const [fps, begin, end, shift] of [
    [30, 0.218, 0.52, 0],
    [24, 0.525, 0.68, 0],
    [24, 0.778, 0.84, 0],
    [24, 0.1, 0.225, 0],
    [25, 0.225, 0.53, 0.01],
  ]) {
    const packet = (t: number) => {
      const frame = Math.floor((t - shift) * 25 + 1e-7)
      const index = frame === 20 ? 19 : frame
      const timestamp = shift + index / 25
      const duration = (index === 19 ? 2 : 1) / 25
      const mid = timestamp + duration / 2
      return new VideoSample(new Uint8Array(6).fill(mid >= begin - 1e-7 && mid < end - 1e-7 ? 235 : 112), {
        format: 'I420',
        codedWidth: 2,
        codedHeight: 2,
        timestamp,
        duration,
      })
    }
    const sink = {
      async *samplesAtTimestamps(times: Iterable<number>) {
        for (const t of times) yield packet(t)
      },
      async getSample(t: number) {
        return packet(t)
      },
    }
    const tokens = tokenize(
      [
        { speaker: 'A', text: 'first', start: 0, end: begin },
        { speaker: 'A', text: 'cut', start: begin, end },
        { speaker: 'A', text: 'last', start: end, end: 1 },
      ],
      1,
    )
    tokens[1].deleted = true
    const clock = videoClock(buildPlan(tokens, 1), 1, videoSettings({ ...example, fps }), 0)
    let count = 0
    for await (const frame of movieFrames(sink, clock, { start: shift, end: 1 }, 2, 2)) {
      const data = new Uint8Array(6)
      await frame.copyTo(data)
      frame.close()
      assert.equal(data[0], 112, `leaked or missing frame ${count} at ${fps} fps, cut ${begin}–${end}`)
      count++
    }
    assert.equal(count, clock.length)
  }
})

test('audio-only heads and tails follow the cumulative edit even off the source frame grid', async () => {
  const fps = 30
  for (const [start, end] of [
    [0.21, 0.521],
    [0.22, 0.515],
  ]) {
    const plan: Plan = {
      clips: [
        { start: 0, end: start, offset: 0 },
        { start: end, end: 1.15, offset: start },
      ],
      cuts: [{ start, end }],
      total: 1.15 + start - end,
    }
    const clock = videoClock(plan, 1.15, videoSettings({ ...example, fps }), 0)
    const range = { start: 0.6, end: 1 }
    const sink = {
      async *samplesAtTimestamps(times: Iterable<number>) {
        for (const t of times) {
          assert.ok(t >= range.start && t < range.end)
          yield new VideoSample(new Uint8Array(6).fill(112), {
            format: 'I420',
            codedWidth: 2,
            codedHeight: 2,
            timestamp: Math.floor(t * 25 + 1e-7) / 25,
            duration: 0.04,
          })
        }
      },
    }
    const shown: number[] = []
    for await (const frame of movieFrames(sink, clock, range, 2, 2)) {
      const data = new Uint8Array(6)
      await frame.copyTo(data)
      frame.close()
      shown.push(data[0])
    }
    assert.deepEqual(
      shown,
      Array.from({ length: clock.length }, (_, i) => {
        const t = (i + 0.5) / fps + end - start
        return t >= range.start && t < range.end ? 112 : 16
      }),
    )
  }
})

test('a reordered final packet still covers its sampled frame before an audio tail', () => {
  const fps = 22.83430854859427
  const plan: Plan = {
    clips: [
      { start: 0, end: 2.002, offset: 0 },
      { start: 3.5035, end: 7.007, offset: 2.002 },
      { start: 8.5085, end: 12.012, offset: 5.5055 },
    ],
    cuts: [
      { start: 2.002, end: 3.5035 },
      { start: 7.007, end: 8.5085 },
    ],
    total: 9.009,
  }
  const range = { start: 0, end: 11.978633333, lastStart: 11.945266667 }
  const clock = videoClock(plan, 12.012, videoSettings({ ...example, fps }), 0)
  const sampled = Array.from(clock.timestamps(range)).at(-1)!
  assert.ok(sampled >= range.lastStart && sampled < range.end)
  const plain = Array.from(clock.timestamps({ start: 0, end: range.end })).at(-1)!
  assert.ok(plain >= range.end)
})

test('a short soundtrack overhang keeps only a covered final frame even with accurate MOV metadata', async () => {
  const source = new Input({ formats: [QTFF], source: new BlobSource(await movie(0, 1, 0, 1.025)) })
  try {
    const video = (await source.getPrimaryVideoTrack())!
    assert.equal(await video.getDurationFromMetadata(), 1)
    const picture = { start: 0, end: await video.computeDuration() }
    const plan: Plan = {
      clips: [
        { start: 0, end: 0.22, offset: 0 },
        { start: 0.515, end: 1.025, offset: 0.22 },
      ],
      cuts: [{ start: 0.22, end: 0.515 }],
      total: 0.73,
    }
    const settings = videoSettings({ ...example, fps: 30 })
    const clock = videoClock(plan, 1.025, settings, 0)
    const range = await pictureRange(video, { picture, duration: 1.025 }, settings.fps)
    assert.equal(range?.lastStart, 0.96)
    const last = Array.from(clock.timestamps(range)).at(-1)!
    assert.ok(last >= 0.96 && last < 1)
    // Although the same edit stops after just 25 ms of sound, it may
    // also be an excerpt of a longer, genuinely sound-only tail.
    for (const duration of [1 + 1 / 30, 1.15]) {
      const full = await pictureRange(video, { picture, duration }, settings.fps)
      assert.equal(full?.lastStart, undefined)
      assert.ok(Array.from(clock.timestamps(full)).at(-1)! >= 1)
    }
    assert.ok(Array.from(clock.timestamps({ ...picture, lastStart: 0.995 })).at(-1)! >= 1)
  } finally {
    source.dispose()
  }
})

test('a bounded render scales only the bitrate, accounts for sound and leaves room for muxing', async () => {
  const { videoBudget, AUDIO_BITRATE } = await import('../src/videoSettings')
  const { MAX_OUTPUT } = await import('../src/cloudProtocol')
  for (const [width, height, fps] of [
    [1920, 1080, 60],
    [1080, 1920, 30],
    [3840, 2160, 30],
  ]) {
    for (const value of [480, 720, 1080] as const) {
      const format = videoSettings({ width, height, fps }, value)
      const local = videoBudget(format, 300)
      assert.equal(local.bitrate, format.bitrate)
      const short = videoBudget(format, 8, MAX_OUTPUT)
      assert.equal(short.bitrate, format.bitrate)
      assert.equal(short.reduced, false)
      const cloud = videoBudget(format, 300, MAX_OUTPUT)
      assert.ok(cloud.bitrate <= format.bitrate)
      assert.equal(cloud.estimatedBytes, Math.ceil(((cloud.bitrate + AUDIO_BITRATE) * 300) / 8))
      assert.ok(cloud.estimatedBytes <= Math.ceil(MAX_OUTPUT * 0.8))
      if (value >= 720) assert.equal(cloud.reduced, true)
    }
  }
})
test('a bounded MP4 refuses excess output during encoding, without corrupting earlier patches', () => {
  const movie = movieDownload(4)
  const write = (position: number, bytes: number[]) =>
    movie.write({ type: 'write', position, data: Uint8Array.from(bytes) })
  write(0, [0, 1, 2, 3])
  write(1, [4])
  assert.throws(() => write(4, [2]), /limit/)
  assert.equal(movie.blob().size, 4)
})
