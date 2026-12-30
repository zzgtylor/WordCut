import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  ADTS,
  AudioSample,
  BlobSource,
  BufferTarget,
  CustomAudioDecoder,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MP3,
  MP4,
  Mp4OutputFormat,
  Output,
  registerDecoder,
} from 'mediabunny'
import { buildPlan } from '../src/edl'
import { renderAudio } from '../src/exportAudio'
import { timelineXml } from '../src/exports'
import { recordingRate } from '../src/frameRate'
import { makeTrack, transcriptionAudio } from '../src/media'
import { inspectVideos } from '../src/videoCheck'

const MAGIC = 0x57435554
let flattenTimestamps = true

registerDecoder(
  class extends CustomAudioDecoder {
    static supports(codec: string) {
      return codec === 'aac'
    }
    private sessionOrigin: number | null = null
    private sessionPackets = 0
    init() {
      this.sessionOrigin = null
      this.sessionPackets = 0
    }
    flush() {
      this.sessionOrigin = null
      this.sessionPackets = 0
    }
    close() {}
    decode(packet: EncodedPacket) {
      const rate = this.config.sampleRate
      const channels = this.config.numberOfChannels
      if (this.sessionOrigin === null) this.sessionOrigin = packet.timestamp
      const rawTs = flattenTimestamps
        ? this.sessionOrigin + (this.sessionPackets * 1024) / rate
        : packet.timestamp
      this.sessionPackets++
      const timestamp = Math.round(rawTs * rate) / rate

      let tag = 0
      let arg = 0
      const bytes = packet.data
      if (bytes.byteLength >= 12) {
        const view = new DataView(bytes.buffer, bytes.byteOffset + bytes.byteLength - 12, 12)
        if (view.getUint32(0) === MAGIC) {
          tag = view.getUint32(4)
          arg = view.getInt32(8)
        }
      }

      const data = new Float32Array(channels * 1024)
      if (tag === 1) {
        data.fill(-0.8)
      } else if (tag === 2) {
        for (let k = 0; k < 1024; k++) {
          const v = Math.sin((2 * Math.PI * 440 * (arg * 1024 + k)) / rate)
          data[k] = 0.6 * v
          if (channels > 1) data[1024 + k] = 0.2 * v
        }
      } else if (tag === 3) {
        data.fill(0.75, 0, 1024)
        if (channels > 1) data.fill(-0.25, 1024, 2048)
      }

      this.onSample(
        new AudioSample({
          format: 'f32-planar',
          sampleRate: rate,
          numberOfChannels: channels,
          timestamp,
          data,
        }),
      )
    }
  },
)

type BaseFixtures = {
  videoKey: EncodedPacket
  videoConfig: VideoDecoderConfig
  aacPacket: EncodedPacket
  monoAacConfig: AudioDecoderConfig
  stereoAacConfig: AudioDecoderConfig
}

let cachedFixtures: Promise<BaseFixtures> | undefined
function loadBaseFixtures(): Promise<BaseFixtures> {
  return (cachedFixtures ??= (async () => {
    const input = new Input({
      formats: [MP4],
      source: new BlobSource(new Blob([await readFile('public/examples/before.mp4')])),
    })
    try {
      const v = (await input.getPrimaryVideoTrack())!
      const a = (await input.getPrimaryAudioTrack())!
      const videoKey = (await new EncodedPacketSink(v).getFirstKeyPacket())!
      const aacPacket = (await new EncodedPacketSink(a).getFirstPacket())!
      const videoConfig = (await v.getDecoderConfig())!
      const monoAacConfig = (await a.getDecoderConfig())!
      const stereoAacConfig: AudioDecoderConfig = {
        codec: 'mp4a.40.2',
        numberOfChannels: 2,
        sampleRate: 48000,
        description: new Uint8Array([0x11, 0x90]),
      }
      return { videoKey, videoConfig, aacPacket, monoAacConfig, stereoAacConfig }
    } finally {
      input.dispose()
    }
  })())
}

function taggedPayload(base: Uint8Array, tag: number, arg = 0): Uint8Array {
  const out = new Uint8Array(base.byteLength + 12)
  out.set(base)
  const view = new DataView(out.buffer, base.byteLength, 12)
  view.setUint32(0, MAGIC)
  view.setUint32(4, tag)
  view.setInt32(8, arg)
  return out
}

type AudioSpec = { startTick: number; tag: number; arg?: number }

async function buildMp4(options: {
  name: string
  rate?: number
  stereo?: boolean
  totalSeconds: number
  videoPackets?: { timestamp: number; duration: number }[]
  audioPackets: AudioSpec[]
  rawCleanAac?: boolean
}): Promise<File> {
  const base = await loadBaseFixtures()
  const rate = options.rate ?? 48000
  const target = new BufferTarget()
  const out = new Output({ format: new Mp4OutputFormat(), target })
  const vSrc = new EncodedVideoPacketSource('avc')
  const aSrc = new EncodedAudioPacketSource('aac')
  out.addVideoTrack(vSrc)
  out.addAudioTrack(aSrc)
  await out.start()

  const vList = options.videoPackets ?? [{ timestamp: 0, duration: options.totalSeconds }]
  for (let i = 0; i < vList.length; i++) {
    const vp = vList[i]
    await vSrc.add(
      base.videoKey.clone({ timestamp: vp.timestamp, duration: vp.duration }),
      i === 0 ? { decoderConfig: base.videoConfig } : undefined,
    )
  }

  const totalTicks = Math.round(options.totalSeconds * rate)
  const aConfig = options.stereo ? base.stereoAacConfig : base.monoAacConfig
  for (let i = 0; i < options.audioPackets.length; i++) {
    const cur = options.audioPackets[i]
    const nextTick =
      i + 1 < options.audioPackets.length ? options.audioPackets[i + 1].startTick : totalTicks
    const durTicks = Math.max(1, nextTick - cur.startTick)
    const payload = options.rawCleanAac
      ? base.aacPacket.data
      : taggedPayload(base.aacPacket.data, cur.tag, cur.arg ?? 0)
    await aSrc.add(
      new EncodedPacket(payload, 'key', cur.startTick / rate, durTicks / rate),
      i === 0 ? { decoderConfig: aConfig } : undefined,
    )
  }

  await out.finalize()
  return new File([target.buffer!], options.name, { type: 'video/mp4' })
}

test('1-hour MP4 keeps paged 24 kHz and 48 kHz stereo audio aligned across negative priming, stts=1025 drift, and page-straddling gaps', async () => {
  const rate = 48000
  const totalSeconds = 3605
  const specs: AudioSpec[] = []

  // Packet 0: negative priming (-2112 ticks) followed by +3515-tick leading camera gap
  specs.push({ startTick: -2112, tag: 1 })
  // Packet 1: leading onset impulse at +3515 ticks (+73.229 ms)
  specs.push({ startTick: 3515, tag: 3 })
  // Packets 2..860: continuous 440 Hz stereo sine with stts = 1025 ticks across 8s and 16s page seams
  for (let i = 2; i <= 860; i++) {
    specs.push({ startTick: 3515 + (i - 1) * 1025, tag: 2, arg: i - 2 })
  }

  // Mid-stream cluster straddling the 1800.0s (Page 225) boundary with a 500 ms gap
  const midPreBase = 1799 * rate
  for (let j = 0; j < 40; j++) {
    specs.push({ startTick: midPreBase + j * 1025, tag: 0 })
  }
  const midPostBase = midPreBase + 39 * 1025 + 25025
  const midTargetSec = (midPostBase + 30 * 1025) / rate
  for (let j = 0; j < 60; j++) {
    specs.push({ startTick: midPostBase + j * 1025, tag: j === 30 ? 3 : 0 })
  }

  // 1-hour cluster straddling the 3600.0s (Page 450) boundary with a 500 ms gap
  const latePreBase = 3599 * rate
  for (let j = 0; j < 40; j++) {
    specs.push({ startTick: latePreBase + j * 1025, tag: 0 })
  }
  const latePostBase = latePreBase + 39 * 1025 + 25025
  const lateTargetSec = (latePostBase + 30 * 1025) / rate
  for (let j = 0; j < 60; j++) {
    specs.push({ startTick: latePostBase + j * 1025, tag: j === 30 ? 3 : 0 })
  }

  const file = await buildMp4({
    name: 'long_3605s.mp4',
    rate,
    stereo: true,
    totalSeconds,
    audioPackets: specs,
  })

  for (const flattened of [true, false]) {
    flattenTimestamps = flattened
    const track = await makeTrack(file, false, undefined, undefined, 'a'.repeat(64))
    const hd = renderAudio(track)
    try {
      assert.equal(track.duration, totalSeconds)
      assert.equal(track.buffer.sampleRate, 24000)
      assert.equal(track.buffer.numberOfChannels, 1)
      assert.equal(hd.buffer.sampleRate, 48000)
      assert.equal(hd.buffer.numberOfChannels, 2)

      // 1. Negative priming (-0.8) must never leak into t >= 0, and Packet 1 impulse lands at +3515/48000s
      const [headL, headR] = await hd.buffer.read(0, 6000)
      for (let i = 0; i < 3510; i++) {
        assert.equal(headL[i], 0, `unexpected pre-gap sample at 48k index ${i} (flattened=${flattened})`)
        assert.equal(headR[i], 0)
      }
      const onset48 = headL.findIndex((x) => x > 0.5)
      assert.ok(onset48 >= 0 && Math.abs(onset48 - 3515) <= 2, `48k leading onset=${onset48}`)
      assert.ok(Math.abs(headL[3600] - 0.75) < 0.02)
      assert.ok(Math.abs(headR[3600] + 0.25) < 0.02)

      const [head24] = await track.buffer.read(0, 3000)
      for (let i = 0; i < 1740; i++) {
        assert.ok(Math.abs(head24[i]) < 1e-3, `unexpected 24k priming leak at ${i}: ${head24[i]}`)
      }
      const onset24 = head24.findIndex((x) => x > 0.15)
      assert.ok(
        onset24 >= 0 && Math.abs(onset24 / 24000 - 3515 / 48000) <= 0.0015,
        `24k leading onset=${onset24}`,
      )

      // 2. Smooth stts=1025 clock-drift interpolation across 8s and 16s page boundaries (no zero holes or seam jumps)
      for (const seamSec of [8, 16]) {
        const [seam24] = await track.buffer.read(
          Math.round((seamSec - 0.03) * 24000),
          Math.round((seamSec + 0.03) * 24000),
        )
        let zeroRun24 = 0
        let maxZero24 = 0
        let maxStep24 = 0
        for (let i = 0; i < seam24.length; i++) {
          zeroRun24 = Math.abs(seam24[i]) < 1e-6 ? zeroRun24 + 1 : 0
          if (zeroRun24 > maxZero24) maxZero24 = zeroRun24
          if (i > 0) maxStep24 = Math.max(maxStep24, Math.abs(seam24[i] - seam24[i - 1]))
        }
        assert.ok(maxZero24 <= 1, `24k zero dropout=${maxZero24} at ${seamSec}s`)
        assert.ok(maxStep24 < 0.06, `24k page seam discontinuity=${maxStep24} at ${seamSec}s`)

        const [seam48L] = await hd.buffer.read(
          Math.round((seamSec - 0.03) * 48000),
          Math.round((seamSec + 0.03) * 48000),
        )
        let zeroRun48 = 0
        let maxZero48 = 0
        let maxStep48 = 0
        for (let i = 0; i < seam48L.length; i++) {
          zeroRun48 = Math.abs(seam48L[i]) < 1e-6 ? zeroRun48 + 1 : 0
          if (zeroRun48 > maxZero48) maxZero48 = zeroRun48
          if (i > 0) maxStep48 = Math.max(maxStep48, Math.abs(seam48L[i] - seam48L[i - 1]))
        }
        assert.ok(maxZero48 <= 1, `48k zero dropout=${maxZero48} at ${seamSec}s`)
        assert.ok(maxStep48 < 0.045, `48k page seam discontinuity=${maxStep48} at ${seamSec}s`)
      }

      // 3. Page-straddling 500 ms gaps at ~1800s and ~3600s retain sub-2ms sync on both readers
      for (const targetSec of [midTargetSec, lateTargetSec]) {
        const winStart24 = Math.round((targetSec - 0.8) * 24000)
        const [win24] = await track.buffer.read(winStart24, Math.round((targetSec + 0.3) * 24000))
        const hit24 = win24.findIndex((x) => x > 0.15)
        assert.ok(hit24 >= 0, `missing 24k impulse near ${targetSec}s`)
        const measured24 = (winStart24 + hit24) / 24000
        assert.ok(
          Math.abs(measured24 - targetSec) <= 0.002,
          `24k impulse at ${measured24}s vs expected ${targetSec}s (flattened=${flattened})`,
        )

        const winStart48 = Math.round((targetSec - 0.8) * 48000)
        const [win48L, win48R] = await hd.buffer.read(winStart48, Math.round((targetSec + 0.3) * 48000))
        const hit48 = win48L.findIndex((x) => x > 0.5)
        assert.ok(hit48 >= 0, `missing 48k impulse near ${targetSec}s`)
        const measured48 = (winStart48 + hit48) / 48000
        assert.ok(
          Math.abs(measured48 - targetSec) <= 0.0005,
          `48k impulse at ${measured48}s vs expected ${targetSec}s (flattened=${flattened})`,
        )
        assert.ok(win48L[hit48 + 100] > 0.7 && win48R[hit48 + 100] < -0.2)
      }
    } finally {
      hd.close()
      track.buffer.dispose?.()
      flattenTimestamps = true
    }
  }
})

test('transcriptionAudio falls back to synchronized audio.mp3 on priming, mid-stream gaps, or stts drift while keeping fast audio.aac on clean gapless AAC', async () => {
  const rate = 48000

  // 1. Clean gapless 1024-tick AAC starting at 0 -> fast ADTS audio.aac extraction
  const cleanCount = 96
  const cleanDuration = (cleanCount * 1024) / rate
  const cleanFile = await buildMp4({
    name: 'clean.mp4',
    rate,
    totalSeconds: cleanDuration,
    rawCleanAac: true,
    audioPackets: Array.from({ length: cleanCount }, (_, i) => ({ startTick: i * 1024, tag: 0 })),
  })
  const cleanTrack = await makeTrack(cleanFile, false, undefined, undefined, 'b'.repeat(64))
  try {
    const tx = await transcriptionAudio(cleanTrack)
    assert.equal(tx.name, 'audio.aac')
    assert.equal(tx.type, 'audio/aac')
    const adtsIn = new Input({ formats: [ADTS], source: new BlobSource(tx) })
    try {
      const a = (await adtsIn.getPrimaryAudioTrack())!
      assert.ok(Math.abs((await a.computeDuration()) - cleanDuration) < 0.005)
    } finally {
      adtsIn.dispose()
    }
  } finally {
    cleanTrack.buffer.dispose?.()
  }

  // 2. Negative priming (-1024 ticks) -> synchronized audio.mp3
  const primedFile = await buildMp4({
    name: 'primed.mp4',
    rate,
    totalSeconds: cleanDuration,
    audioPackets: Array.from({ length: cleanCount + 1 }, (_, i) => ({
      startTick: (i - 1) * 1024,
      tag: 0,
    })),
  })
  const primedTrack = await makeTrack(primedFile, false, undefined, undefined, 'c'.repeat(64))
  try {
    const tx = await transcriptionAudio(primedTrack)
    assert.equal(tx.name, 'audio.mp3')
    assert.equal(tx.type, 'audio/mpeg')
  } finally {
    primedTrack.buffer.dispose?.()
  }

  // 3. Mid-stream 500 ms gap with start = 0 -> synchronized audio.mp3 preserving the full gap duration
  const gapTicks = 24000
  const gappedDuration = (cleanCount * 1024 + gapTicks) / rate
  const gappedFile = await buildMp4({
    name: 'midgap.mp4',
    rate,
    totalSeconds: gappedDuration,
    audioPackets: Array.from({ length: cleanCount }, (_, i) => ({
      startTick: i * 1024 + (i >= 48 ? gapTicks : 0),
      tag: 0,
    })),
  })
  const gappedTrack = await makeTrack(gappedFile, false, undefined, undefined, 'd'.repeat(64))
  try {
    const tx = await transcriptionAudio(gappedTrack)
    assert.equal(tx.name, 'audio.mp3')
    assert.equal(tx.type, 'audio/mpeg')
    const mp3In = new Input({ formats: [MP3], source: new BlobSource(tx) })
    try {
      const a = (await mp3In.getPrimaryAudioTrack())!
      assert.ok(
        Math.abs((await a.computeDuration()) - gappedDuration) < 0.05,
        'synchronized MP3 must retain the 500 ms internal gap duration',
      )
    } finally {
      mp3In.dispose()
    }
  } finally {
    gappedTrack.buffer.dispose?.()
  }

  // 4. Cumulative stts = 1025 clock drift with start = 0 -> synchronized audio.mp3
  const driftCount = 200
  const driftDuration = (driftCount * 1025) / rate
  const driftFile = await buildMp4({
    name: 'stts1025.mp4',
    rate,
    totalSeconds: driftDuration,
    audioPackets: Array.from({ length: driftCount }, (_, i) => ({ startTick: i * 1025, tag: 0 })),
  })
  const driftTrack = await makeTrack(driftFile, false, undefined, undefined, 'e'.repeat(64))
  try {
    const tx = await transcriptionAudio(driftTrack)
    assert.equal(tx.name, 'audio.mp3')
    assert.equal(tx.type, 'audio/mpeg')
  } finally {
    driftTrack.buffer.dispose?.()
  }
})

test('makeTrack and inspectVideos detect 30 fps across dropped startup frames and low-FPS static intro slides so timelineXml succeeds without override', async () => {
  const rate = 48000
  const totalSeconds = 68

  // 1. 30.000 fps recording that drops 1 startup frame at n = 50 (first 240 packets = 29.8755 fps)
  const droppedVideoPackets: { timestamp: number; duration: number }[] = []
  const totalFrames = totalSeconds * 30
  for (let n = 0; n < totalFrames; n++) {
    if (n === 50) continue
    const durFrames = n === 49 ? 2 : 1
    droppedVideoPackets.push({ timestamp: n / 30, duration: durFrames / 30 })
  }
  const droppedFile = await buildMp4({
    name: 'startup_drop_30fps.mp4',
    rate,
    totalSeconds,
    videoPackets: droppedVideoPackets,
    audioPackets: [{ startTick: 0, tag: 0 }],
  })
  const droppedTrack = await makeTrack(droppedFile, false, undefined, undefined, 'f'.repeat(64))
  try {
    assert.ok(
      Math.abs(droppedTrack.video!.fps - 30) < 0.005,
      `expected ~30 fps on makeTrack, got ${droppedTrack.video!.fps}`,
    )
    assert.deepEqual(recordingRate(droppedTrack.video!.fps), { base: 30, numerator: 30, denominator: 1 })
    const check = await inspectVideos([droppedFile])
    assert.ok(check && Math.abs(check.video.fps - 30) < 0.005, `inspectVideos got ${check?.video.fps}`)
    const xml = timelineXml(droppedTrack, buildPlan([], droppedTrack.duration), 'fcpxml')
    assert.match(xml, /frameDuration="1\/30s"/)
  } finally {
    droppedTrack.buffer.dispose?.()
  }

  // 2. VFR screen recording with 8s static intro slide at 15 fps followed by 60s active motion at 30 fps
  const vfrVideoPackets: { timestamp: number; duration: number }[] = []
  for (let i = 0; i < 8 * 15; i++) {
    vfrVideoPackets.push({ timestamp: i / 15, duration: 1 / 15 })
  }
  for (let i = 0; i < 60 * 30; i++) {
    vfrVideoPackets.push({ timestamp: 8 + i / 30, duration: 1 / 30 })
  }
  const vfrFile = await buildMp4({
    name: 'intro_slide_vfr_30fps.mp4',
    rate,
    totalSeconds,
    videoPackets: vfrVideoPackets,
    audioPackets: [{ startTick: 0, tag: 0 }],
  })
  const vfrTrack = await makeTrack(vfrFile, false, undefined, undefined, '0'.repeat(64))
  try {
    assert.ok(
      Math.abs(vfrTrack.video!.fps - 30) < 0.005,
      `expected ~30 fps on VFR intro slide makeTrack, got ${vfrTrack.video!.fps}`,
    )
    const vfrCheck = await inspectVideos([vfrFile])
    assert.ok(vfrCheck && Math.abs(vfrCheck.video.fps - 30) < 0.005)
    const xml = timelineXml(vfrTrack, buildPlan([], vfrTrack.duration), 'fcpxml')
    assert.match(xml, /frameDuration="1\/30s"/)
  } finally {
    vfrTrack.buffer.dispose?.()
  }
})
