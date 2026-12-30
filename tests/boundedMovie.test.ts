import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  BlobSource,
  CustomAudioEncoder,
  CustomVideoDecoder,
  CustomVideoEncoder,
  EncodedPacketSink,
  Input,
  MP4,
  VideoSample,
  registerDecoder,
  registerEncoder,
  type AudioSample,
  type EncodedPacket,
} from 'mediabunny'
import { setLanguage, language } from '../src/i18n'
import { buildPlan } from '../src/edl'
import type { Track } from '../src/project'
import { encodeMp4 } from '../src/videoExport'
import { videoBudget, videoSettings } from '../src/videoSettings'

// Keep codec registration in this file's isolated Node test process. Use a real
// MP4 demuxer, mixer, muxer and writer, substituting only the codec callbacks.
// Real H.264 and AAC are exercised by the separate browser and decoded-media runs.
test('the capped MP4 muxer preserves both time bases and aborts instead of serving a truncated movie', async () => {
  const file = new File([await readFile('public/examples/before.mp4')], 'sample.mp4')
  const input = new Input({ formats: [MP4], source: new BlobSource(file) })
  const video = (await input.getPrimaryVideoTrack())!
  const audio = (await input.getPrimaryAudioTrack())!
  const frame = (await new EncodedPacketSink(video).getFirstKeyPacket())!
  const sound = (await new EncodedPacketSink(audio).getFirstPacket())!
  const avc = (await video.getDecoderConfig())!
  const aac = (await audio.getDecoderConfig())!
  input.dispose()

  const bitrates: number[] = []
  const timestamps: number[] = []
  let samples = 0
  const size = { width: 960, height: 540, fps: 25 }
  const pixels = new Uint8Array((size.width * size.height * 3) / 2)
  registerDecoder(
    class extends CustomVideoDecoder {
      static supports(codec: string) {
        return codec === 'avc'
      }
      init() {}
      flush() {}
      close() {}
      decode(packet: EncodedPacket) {
        this.onSample(
          new VideoSample(pixels, {
            format: 'I420',
            codedWidth: size.width,
            codedHeight: size.height,
            timestamp: packet.timestamp,
            duration: packet.duration,
          }),
        )
      }
    },
  )
  registerEncoder(
    class extends CustomVideoEncoder {
      static supports(codec: string) {
        return codec === 'avc'
      }
      init() {
        bitrates.push(this.config.bitrate!)
      }
      flush() {}
      close() {}
      encode(sample: VideoSample) {
        const { timestamp, duration } = sample
        timestamps.push(timestamp)
        this.onPacket(frame.clone({ timestamp, duration }), { decoderConfig: avc })
      }
    },
  )
  registerEncoder(
    class extends CustomAudioEncoder {
      static supports(codec: string) {
        return codec === 'aac'
      }
      init() {}
      flush() {}
      close() {}
      encode(sample: AudioSample) {
        const { timestamp, duration } = sample
        samples += sample.numberOfFrames
        this.onPacket(sound.clone({ timestamp, duration }), { decoderConfig: aac })
      }
    },
  )
  const sampleRate = 48000
  const length = 7460
  const duration = length / sampleRate
  const track: Track = {
    file,
    name: file.name,
    title: 'Test',
    demo: false,
    hash: '',
    duration,
    video: size,
    buffer: {
      length,
      duration,
      sampleRate,
      numberOfChannels: 1,
      peaks: new Float32Array(0),
      read: async (a, b) => [new Float32Array(b - a)],
    },
  }
  const plan = buildPlan([], duration)
  const render = (limit: number) =>
    encodeMp4(track, plan, undefined, undefined, undefined, 720, undefined, undefined, undefined, limit)
  const limit = 1024 * 1024
  const movie = await render(limit)
  assert.ok(movie.size > 0 && movie.size <= limit)
  assert.deepEqual(bitrates, [videoBudget(videoSettings(size), duration, limit).bitrate])
  assert.equal(samples, length)
  assert.deepEqual(timestamps, [0, 0.04, 0.08, 0.12])
  const reopened = new Input({ formats: [MP4], source: new BlobSource(movie) })
  try {
    const v = (await reopened.getPrimaryVideoTrack())!
    const a = (await reopened.getPrimaryAudioTrack())!
    assert.equal(await v.getCodec(), 'avc')
    assert.equal(await a.getCodec(), 'aac')
    assert.ok(Math.abs((await v.computeDuration()) - 4 / 25) < 0.001)
    assert.ok(Math.abs((await a.computeDuration()) - duration) < 0.001)
  } finally {
    reopened.dispose()
  }
  await assert.rejects(render(100), /limit/)
  assert.equal(bitrates.at(-1), videoBudget(videoSettings(size), duration, 100).bitrate)

  const previous = language()
  try {
    for (const lang of ['zh', 'en'] as const) {
      setLanguage(lang, false)
      for (const stage of ['write', 'close']) {
        for (const name of ['QuotaExceededError', 'NotAllowedError', 'UnknownError', 'AbortError']) {
          const progress: number[] = []
          const failure = new DOMException('PRIVATE-MOVIE-PATH', name)
          let committed = false
          const stream = new WritableStream({
            write() {
              if (stage === 'write') throw failure
            },
            close() {
              if (stage === 'close') throw failure
              committed = true
            },
          })
          await assert.rejects(
            encodeMp4(track, plan, (n) => progress.push(n), undefined, stream),
            (e: Error) => {
              assert.doesNotMatch(e.message, /PRIVATE-MOVIE-PATH|编码失败|encoding failed/i)
              if (name === 'AbortError') assert.equal(e.name, 'AbortError')
              else {
                const zh = lang === 'zh'
                assert.match(
                  e.message,
                  stage === 'write' ? (zh ? /写入/ : /writ/i) : zh ? /提交/ : /finaliz/i,
                )
                if (name === 'QuotaExceededError') assert.match(e.message, zh ? /空间不足/ : /space/i)
                if (name === 'NotAllowedError') assert.match(e.message, zh ? /权限/ : /permission/i)
              }
              return true
            },
          )
          assert.equal(stream.locked, false)
          assert.equal(progress.includes(1), false)
          assert.equal(committed, false)
        }
      }
    }
    let commits = 0
    await encodeMp4(
      track,
      plan,
      undefined,
      undefined,
      new WritableStream({
        close() {
          commits++
        },
      }),
    )
    assert.equal(commits, 1)
  } finally {
    setLanguage(previous, false)
  }
})
