import { videoSaveError } from './videoSave'
import {
  Input,
  MP4,
  QTFF,
  WEBM,
  MATROSKA,
  BlobSource,
  VideoSample,
  VideoSampleSink,
  EncodedPacketSink,
  Output,
  Mp4OutputFormat,
  StreamTarget,
  type StreamTargetChunk,
  AudioSample,
  AudioSampleSource,
  VideoSampleSource,
  Quality,
  type InputVideoTrack,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'
import { correctAvcRange } from './avcRange'
import { hdrCodec, type HdrFormat } from './hdr'
import { captionLayer, drawLayer, toEightBits, toTenBits } from './hdrPicture'
import { canDecodeVideo, readHevcPixels } from './hevc'
import { paintCaption, activeCues, type BurnIn } from './captionStyle'
import { coverBox, framedVideo, wholePicture, type Framing } from './framing'
import { sourceFrames } from './exports'
import { movieDurationPatches } from './movieTiming'
import { readOptions } from './source'
import { createMixer } from './mix'
import { subFrameTail } from './frameRate'
import { hasPicture } from './videoSync'
import { tr } from './i18n'
import type { Plan } from './edl'
import type { Track } from './project'
import {
  AUDIO_BITRATE,
  DOWNLOAD_LIMIT_MB,
  videoSettings,
  videoBudget,
  videoClock,
  pictureTimestamp,
  type Resolution,
  type PictureRange,
} from './videoSettings'

class MovieError extends Error {}
const unsupported = () =>
  new MovieError(
    tr(
      '此浏览器无法解码原片或编码当前尺寸和格式的视频。请尝试较低分辨率、新版桌面 Chrome 或导出 XML 时间轴。',
      'This browser cannot decode the video or encode this size and format. Try a smaller resolution, recent desktop Chrome, or an XML timeline.',
    ),
  )

/** A regular (non-fragmented) MP4 appends the media then patches its size
 * near the beginning. Preserve random writes without a second full byte buffer. */
export function movieDownload(maximum = Infinity) {
  const parts: Blob[] = []
  let size = 0
  return {
    write({ data, position }: StreamTargetChunk) {
      const end = position + data.byteLength
      if (end > maximum) throw new MovieError('limit')
      if (end > DOWNLOAD_LIMIT_MB * 1e6)
        throw new MovieError(
          tr(
            '视频过大，请降低分辨率或在新版桌面 Chrome 独立标签页中直接保存到磁盘。',
            'The video is too large to download. Reduce resolution or save directly to disk in a standalone desktop Chrome tab.',
          ),
        )
      if (position > size) throw new Error('Unexpected gap in MP4 output')
      if (position === size) parts.push(new Blob([data]))
      else {
        const previous = new Blob(parts)
        parts.length = 0
        parts.push(previous.slice(0, position), new Blob([data]), previous.slice(end))
      }
      size = Math.max(size, end)
    },
    blob: () => new Blob(parts, { type: 'video/mp4' }),
  }
}

type Shape = { displayWidth: number; displayHeight: number }

/** The size at which a picture is shown before it is turned, if its pixels are
 * not square. */
async function pixelShape(video: InputVideoTrack): Promise<Shape | undefined> {
  const [displayWidth, displayHeight] = [
    await video.getSquarePixelWidth(),
    await video.getSquarePixelHeight(),
  ]
  const square =
    displayWidth === (await video.getCodedWidth()) && displayHeight === (await video.getCodedHeight())
  return square ? undefined : { displayWidth, displayHeight }
}

/** The bundled HEVC decoder does not pass on the shape of the pixels. */
function inShape(frame: VideoSample, shape: Shape) {
  if (frame.squarePixelWidth === shape.displayWidth && frame.squarePixelHeight === shape.displayHeight)
    return frame
  const { timestamp, duration, rotation, flip } = frame
  let picture: VideoFrame | undefined
  try {
    picture = frame.toVideoFrame()
    return new VideoSample(new VideoFrame(picture, shape), { timestamp, duration, rotation, flip })
  } finally {
    picture?.close()
    frame.close()
  }
}

// The same VFR packets can have different declared durations across muxers.
// Resolve the final presentation interval from the packet itself.
export async function pictureRange(
  video: InputVideoTrack,
  { picture, duration }: Pick<Track, 'picture' | 'duration'>,
  fps: number,
): Promise<PictureRange | undefined> {
  if (!picture || !subFrameTail(duration, picture.end, fps)) return picture
  const last = await new EncodedPacketSink(video).getPacket(Math.max(0, picture.end - 1e-6), {
    metadataOnly: true,
  })
  if (!last || last.timestamp + last.duration < picture.end - 1e-7) return picture
  return { ...picture, lastStart: last.timestamp }
}

/** Never ask the decoder to repeat the last available (possibly deleted)
 * frame into an audio-only region. A missing frame inside the picture range
 * remains a decoding error. No full-length list of frame times is retained. */
export const MAX_VFR_STEPS = 6

export async function* movieFrames(
  sink: Pick<VideoSampleSink, 'samplesAtTimestamps'> & Partial<Pick<VideoSampleSink, 'getSample'>>,
  clock: ReturnType<typeof videoClock>,
  range: PictureRange | undefined,
  width: number,
  height: number,
  hdr?: VideoColorSpaceInit,
  shape?: Shape,
  maxVfrSteps = MAX_VFR_STEPS,
) {
  function* visibleTimes() {
    for (const t of clock.timestamps(range)) if (hasPicture(t, range)) yield t
  }
  const decoded = sink.samplesAtTimestamps(visibleTimes())
  let black: Uint8Array | Uint16Array | undefined
  try {
    for (const t of clock.timestamps(range)) {
      if (hasPicture(t, range)) {
        let sample: VideoSample | null = (await decoded.next()).value ?? null
        if (!sample) throw unsupported()
        const bounds = clock.window?.(t)
        // The decoder returns the last PTS at or before the sample request.
        // Its centre can be outside the edit for VFR or a delayed first frame.
        // Step monotonically across multi-packet VFR jitter without cache or reversal.
        if (bounds) {
          let initialEarly: boolean | undefined
          for (let attempt = 0; sample; attempt++) {
            const mid = sample.timestamp + sample.duration / 2
            const early = mid < bounds.start - 1e-7
            if (!early && mid < bounds.end - 1e-7) break
            if (initialEarly === undefined) initialEarly = early
            else if (early !== initialEarly) {
              sample.close()
              sample = null
              break
            }
            const prevTimestamp = sample.timestamp
            const at = early ? sample.timestamp + sample.duration + 1e-7 : sample.timestamp - 1e-6
            sample.close()
            if (attempt >= maxVfrSteps || !sink.getSample || at < 0 || !hasPicture(at, range)) {
              sample = null
              break
            }
            const next = await sink.getSample(at)
            if (
              !next ||
              (early ? next.timestamp <= prevTimestamp + 1e-9 : next.timestamp >= prevTimestamp - 1e-9)
            ) {
              next?.close()
              sample = null
              break
            }
            sample = next
          }
        }
        if (sample) {
          yield shape ? inShape(sample, shape) : sample
          continue
        }
      }
      // I420 black with neutral chroma. HDR frames keep the range of their
      // source, SDR frames are limited range. Output sizes are even.
      black ??= hdr
        ? new Uint16Array(width * height * 1.5).fill(hdr.fullRange ? 0 : 64).fill(512, width * height)
        : new Uint8Array(width * height * 1.5).fill(16).fill(128, width * height)
      yield new VideoSample(black, {
        format: hdr ? 'I420P10' : 'I420',
        codedWidth: width,
        codedHeight: height,
        timestamp: t,
        colorSpace: hdr,
        // An SDR frame already has the size of the finished movie.
        ...(hdr && shape),
      })
    }
  } finally {
    await decoded.return()
  }
}

/** Mix captions into the ten-bit pixels of one source. The file stores its
 * picture as recorded, so the caption is turned the other way. */
async function hdrCaptions(video: InputVideoTrack, colors: VideoColorSpaceInit, { style }: BurnIn) {
  if ((await video.getCodec()) === 'hevc') await readHevcPixels()
  const [width, height] = [await video.getCodedWidth(), await video.getCodedHeight()]
  const [rotation, flip] = [await video.getRotation(), await video.getFlip()]
  // A pixel may be shown wider than it is high. Letters keep their shape.
  const [wide, high] = [await video.getSquarePixelWidth(), await video.getSquarePixelHeight()]
  const upright = document.createElement('canvas')
  const stored = document.createElement('canvas')
  Object.assign(upright, rotation % 180 ? { width: high, height: wide } : { width: wide, height: high })
  Object.assign(stored, { width, height })
  const paint = upright.getContext('2d')
  const turn = stored.getContext('2d', { willReadFrequently: true })
  if (!paint || !turn) throw unsupported()
  let shown = ''
  let layer: ReturnType<typeof captionLayer>
  return async (frame: VideoSample, text: string) => {
    const size = width * height * 1.5
    let data: Uint16Array<ArrayBuffer>
    if (frame.format === 'I420P10' && frame.allocationSize() === size * 2) {
      data = new Uint16Array(size)
      await frame.copyTo(data)
    } else if (frame.format === 'I420' && frame.allocationSize() === size) {
      const small = new Uint8Array(size)
      await frame.copyTo(small)
      data = toTenBits(small)
    } else throw unsupported()
    if (text !== shown) {
      shown = text
      paint.clearRect(0, 0, upright.width, upright.height)
      paintCaption(paint, text, style)
      turn.clearRect(0, 0, width, height)
      turn.save()
      turn.translate(width / 2, height / 2)
      turn.scale(width / wide, height / high)
      turn.rotate((-rotation * Math.PI) / 180)
      if (flip) turn.scale(-1, 1)
      turn.drawImage(upright, -upright.width / 2, -upright.height / 2)
      turn.restore()
      layer = text
        ? captionLayer(turn.getImageData(0, 0, width, height).data, width, height, colors)
        : undefined
    }
    if (layer) drawLayer(data, width, height, layer)
    return data
  }
}

/** Encode from the immutable source and the same mixed PCM heard in preview.
 * Only a short queue of frames is live. The outer writer commits after both
 * encoders and the MP4 index have finished, never on cancellation. */
export async function encodeMp4(
  track: Track,
  plan: Plan,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
  stream?: WritableStream<StreamTargetChunk>,
  resolution: Resolution = 1080,
  burn?: BurnIn,
  /** Keep the HDR colors of one source at its own size. */
  keepHdr?: HdrFormat,
  /** HDR frames never touch a canvas, so they cannot be cropped. */
  framing: Framing = wholePicture,
  maximum?: number,
): Promise<Blob> {
  let writer: WritableStreamDefaultWriter<StreamTargetChunk> | undefined
  try {
    writer = stream?.getWriter()
  } catch (error) {
    throw videoSaveError('create', error)
  }
  const download = movieDownload(maximum)
  let input: Input | undefined
  let output: Output | undefined
  let writeError: Error | undefined
  const cancel = () => {
    input?.dispose()
    if (output?.state === 'started') void output.cancel().catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    if (!track.video)
      throw new MovieError(tr('请先导入带画面的视频。', 'Import a video with a picture track first.'))
    if (!plan.total || !plan.clips.length)
      throw new MovieError(tr('请保留至少一帧画面。', 'Keep at least one video frame.'))
    onProgress?.(0)
    const crop = !keepHdr && framing.shape !== 'source'
    const settings = videoSettings(crop ? framedVideo(track.video, framing) : track.video, resolution)
    const { fps } = settings
    let { width, height, bitrate } = settings
    const audioQuality = new Quality({ bitrate: AUDIO_BITRATE })
    const mix = createMixer(track.buffer, plan.clips)
    const numberOfChannels = Math.min(2, mix.numberOfChannels)
    const { sampleRate } = mix
    let currentFile: File | undefined
    async function openPicture(source: Track) {
      signal?.throwIfAborted()
      if (!input || source.file !== currentFile) {
        input?.dispose()
        currentFile = source.file
        input = new Input({
          formats: [MP4, QTFF, WEBM, MATROSKA],
          source: new BlobSource(source.file, readOptions(8 * 1024 ** 2)),
        })
      }
      const v = await input.getPrimaryVideoTrack()
      if (!v || !(await canDecodeVideo(v))) throw unsupported()
      return v
    }
    const clock = sourceFrames(track, plan, settings)
    if (!clock.length) throw unsupported()
    // HDR needs a single source. Its paragraphs may still be rearranged.
    const used = keepHdr ? clock.runs.map((run) => track.assets?.[run.asset]).filter((t) => t?.video) : []
    const single = track.sequence
      ? used.every((t) => t!.file === used[0]!.file)
        ? used[0]
        : undefined
      : track
    const video = single && (await openPicture(single))
    const hdr = video && (await video.hasHighDynamicRange().catch(() => false))
    if (keepHdr) {
      if (!hdr) throw unsupported()
      // Frames never touch a canvas, which would reduce them to SDR.
      width = await video.getCodedWidth()
      height = await video.getCodedHeight()
      bitrate = videoSettings({ ...track.video, width, height }, 'source').bitrate
    }
    if (maximum !== undefined) bitrate = videoBudget({ bitrate }, plan.total, maximum).bitrate
    const quality = new Quality({ bitrate })
    const codec = keepHdr
      ? ({ codec: keepHdr, fullCodecString: hdrCodec(keepHdr, width, height, fps, bitrate) } as const)
      : ({ codec: 'avc' } as const)
    const videoOptions = {
      ...codec,
      width,
      height,
      quality,
      frameRate: fps,
      latencyMode: 'quality',
    } as const
    if (!(await canEncodeVideo(codec.codec, videoOptions))) throw unsupported()
    const audioOptions = { numberOfChannels, sampleRate, quality: audioQuality }
    if (!(await canEncodeAudio('aac', audioOptions))) {
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder')
      registerAacEncoder()
      if (!(await canEncodeAudio('aac', audioOptions))) throw unsupported()
    }
    signal?.throwIfAborted()
    // Keep the direct frame path for ordinary exports. For a styled or
    // multi-file render the common canvas handles rotation and letterboxing.
    // A 10-bit phone frame must not be passed through unchanged to an
    // 8-bit H.264 encoder. Draw through the browser's standard SDR canvas.
    const canvas =
      !keepHdr && (burn || crop || track.sequence || hdr) ? document.createElement('canvas') : undefined
    if (canvas) {
      canvas.width = width
      canvas.height = height
    }
    const context = canvas?.getContext('2d', { alpha: false })
    if (canvas && !context) throw unsupported()
    const needsTransform =
      !canvas &&
      !keepHdr &&
      video &&
      ((await video.getRotation()) !== 0 ||
        (await video.getFlip()) ||
        width !== (await video.getCodedWidth()) ||
        height !== (await video.getCodedHeight()))
    const colors = keepHdr && video ? await video.getColorSpace() : undefined
    const caption = keepHdr && burn && video && colors ? await hdrCaptions(video, colors, burn) : undefined
    const shape = video && (await pixelShape(video))
    const ranges = new WeakMap<InputVideoTrack, PictureRange>()
    async function packetRange(v: InputVideoTrack, source: Track) {
      const known = ranges.get(v)
      if (known) return known
      const result = await pictureRange(v, source, fps)
      if (result) ranges.set(v, result)
      return result
    }
    async function* readPictures() {
      if (video && !track.sequence) {
        yield* movieFrames(
          new VideoSampleSink(video, caption && { hardwareAcceleration: 'prefer-software' }),
          videoClock(plan, track.duration, settings, 0),
          await packetRange(video, track),
          width,
          height,
          colors,
          shape,
        )
        return
      }
      for (const [index, run] of clock.runs.entries()) {
        const asset = track.assets![run.asset]
        if (!asset.video && !video) {
          for (let i = 0; i < run.length; i++) yield null
          continue
        }
        const v = video ?? (await openPicture(asset))
        const segment = {
          length: run.length,
          window: () => clock.windows[index],
          *timestamps(range?: PictureRange) {
            for (let i = 0; i < run.length; i++) {
              const sample = Math.min((run.source + i + 0.5) / fps, Math.max(0, asset.duration - 0.000001))
              yield pictureTimestamp(sample, (run.offset + i + 0.5) / fps, clock.windows[index], range)
            }
          },
        }
        // Sound alone gets black frames, which a canvas would otherwise paint.
        const picture = asset.video ? await packetRange(v, asset) : { start: 0, end: 0 }
        yield* movieFrames(
          new VideoSampleSink(v, caption && { hardwareAcceleration: 'prefer-software' }),
          segment,
          picture,
          width,
          height,
          colors,
          video ? shape : await pixelShape(v),
        )
      }
    }
    const apple = /Apple/i.test(navigator.vendor)
    const picture = new VideoSampleSource({
      ...codec,
      onEncodedPacket(_packet, meta) {
        if (!keepHdr) correctAvcRange(meta?.decoderConfig, apple)
        // An encoder that converts to SDR would leave the file mislabeled or washed out.
        else if (meta?.decoderConfig && meta.decoderConfig.colorSpace?.transfer !== colors?.transfer)
          writeError ??= unsupported()
      },
      quality,
      latencyMode: 'quality',
      sizeChangeBehavior: 'contain',
      transform: needsTransform ? { width, height } : undefined,
    })
    const sound = new AudioSampleSource({
      codec: 'aac',
      quality: audioQuality,
      transform: numberOfChannels !== mix.numberOfChannels ? { numberOfChannels } : undefined,
    })
    const write = async (chunk: StreamTargetChunk) => {
      signal?.throwIfAborted()
      try {
        if (writer) await writer.write(chunk)
        else download.write(chunk)
      } catch (e) {
        writeError ??= !writer && e instanceof MovieError ? e : videoSaveError('write', e)
        throw writeError
      }
    }
    const target = new StreamTarget(new WritableStream<StreamTargetChunk>({ write }), {
      chunked: true,
      chunkSize: 1024 ** 2,
    })
    let timing: StreamTargetChunk[] = []
    output = new Output({
      format: new Mp4OutputFormat({
        fastStart: false,
        onMoov(data, position) {
          timing = movieDurationPatches(data, position, mix.length / sampleRate)
        },
      }),
      target,
    })
    // Players turn an HDR picture upright. SDR frames are already turned.
    const turn =
      keepHdr && video ? { rotation: await video.getRotation(), flip: await video.getFlip() } : undefined
    output.addVideoTrack(picture, { frameRate: fps, ...turn })
    output.addAudioTrack(sound)
    signal?.throwIfAborted()
    await output.start()

    // Interleave PCM and frames to bound muxer queues. The last audio block
    // always ends at the exact sample count, not the rounded video frame count.
    let cursor = 0
    async function addAudio(until: number) {
      while (cursor < Math.min(until, mix.length)) {
        const end = Math.min(mix.length, cursor + 8192)
        const planes = await mix.read(cursor, end, signal)
        const data = new Float32Array((end - cursor) * planes.length)
        planes.forEach((plane, i) => data.set(plane, i * (end - cursor)))
        const sample = new AudioSample({
          data,
          numberOfChannels: planes.length,
          sampleRate,
          format: 'f32-planar',
          timestamp: cursor / sampleRate,
        })
        try {
          await sound.add(sample)
        } finally {
          sample.close()
        }
        cursor = end
      }
    }
    let frames = 0
    let lastUpdate = performance.now()
    for await (const frame of readPictures()) {
      let rendered: VideoSample | undefined
      try {
        signal?.throwIfAborted()
        // Stop at the first sign of trouble, not after a long movie.
        if (writeError) throw writeError
        if (context && canvas) {
          context.fillStyle = 'black'
          context.fillRect(0, 0, width, height)
          if (frame && crop) {
            const shown = { width: frame.displayWidth, height: frame.displayHeight }
            const box = coverBox(shown, { width, height }, framing.focus)
            frame.draw(context, box.x, box.y, box.width, box.height)
          } else frame?.drawWithFit(context, { fit: 'contain' })
          if (burn)
            paintCaption(
              context,
              activeCues(burn.rows, ((frames + 0.5) * 1000) / fps, burn.style.names),
              burn.style,
            )
          rendered = new VideoSample(canvas, { timestamp: frames / fps, duration: 1 / fps })
          await picture.add(rendered)
        } else if (frame && caption && burn) {
          const text = activeCues(burn.rows, ((frames + 0.5) * 1000) / fps, burn.style.names)
          const data = await caption(frame, text)
          rendered = new VideoSample(keepHdr === 'hevc' ? toEightBits(data, width, height) : data, {
            format: keepHdr === 'hevc' ? 'I420' : 'I420P10',
            codedWidth: width,
            codedHeight: height,
            ...shape,
            timestamp: frames / fps,
            duration: 1 / fps,
            colorSpace: colors,
          })
          await picture.add(rendered)
        } else if (frame) {
          frame.setTimestamp(frames / fps)
          frame.setDuration(1 / fps)
          await picture.add(frame)
        } else throw unsupported()
      } finally {
        rendered?.close()
        frame?.close()
      }
      frames++
      await addAudio(Math.ceil((frames * sampleRate) / fps))
      if (performance.now() - lastUpdate >= 100) {
        onProgress?.((0.99 * frames) / clock.length)
        lastUpdate = performance.now()
      }
    }
    signal?.throwIfAborted()
    if (frames !== clock.length) throw unsupported()
    await addAudio(mix.length)
    await output.finalize()
    signal?.throwIfAborted()
    if (writeError) throw writeError
    for (const patch of timing) await write(patch)
    signal?.throwIfAborted()
    try {
      await writer?.close()
    } catch (error) {
      writeError = videoSaveError('close', error)
      throw writeError
    }
    onProgress?.(1)
    return download.blob()
  } catch (error) {
    if (output && output.state !== 'finalized') await output.cancel().catch(() => {})
    await writer?.abort(error).catch(() => {})
    signal?.throwIfAborted()
    if (writeError) throw writeError
    if (error instanceof MovieError) throw error
    throw new MovieError(
      tr(
        'MP4 编码失败。请检查原片和磁盘空间，尝试较低分辨率或导出 XML 时间轴。',
        'MP4 encoding failed. Check the original media and disk space, try a smaller resolution, or export an XML timeline.',
      ),
      { cause: error },
    )
  } finally {
    signal?.removeEventListener('abort', cancel)
    writer?.releaseLock()
    input?.dispose()
  }
}
