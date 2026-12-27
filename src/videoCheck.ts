import { useEffect, useState } from 'react'
import { localMediaFile } from './media'
import { readOptions } from './source'
import type { Plan } from './edl'
import { hdrCodec, type HdrFormat } from './hdr'
import { canDecodeVideo } from './hevc'
import type { Track } from './project'
import { tr } from './i18n'
import { frameAt } from './frameRate'
import {
  AUDIO_BITRATE,
  DOWNLOAD_LIMIT_MB,
  sourceFrames,
  videoSettings,
  type Resolution,
} from './videoSettings'

type Meta = NonNullable<Track['video']>
export const diskAvailable = () =>
  typeof window !== 'undefined' &&
  window.self === window.top &&
  typeof (window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function'

export const movieOptions = (video: Meta, seconds: number) =>
  ([1080, 720, 480, 360, 'source'] as const)
    .map((value) => {
      const { width, height, fps, bitrate } = videoSettings(video, value)
      return { value, width, height, fps, bitrate, mb: ((bitrate + AUDIO_BITRATE) * seconds) / 8e6 }
    })
    .filter((r, i, rows) => i === rows.findIndex((v) => v.width === r.width && v.height === r.height))

export function movieAdvice(video: Meta, seconds: number, disk: boolean, codecs?: Resolution[]) {
  const rows = movieOptions(video, seconds)
  const available = rows.filter(
    (r) => (!codecs || codecs.includes(r.value)) && (disk || r.mb <= DOWNLOAD_LIMIT_MB),
  )
  const best = available[0]
  const limit = !disk && rows[0].mb > DOWNLOAD_LIMIT_MB
  const message = !best
    ? limit && codecs?.length !== 0
      ? tr(
          '各分辨率均可能超出 400 MB 或无法编码。请在支持直接写盘的桌面 Chrome 中打开，或导出 XML。',
          'No compatible resolution fits 400 MB. Open in desktop Chrome with direct disk saving or use XML.',
        )
      : tr(
          '此浏览器无法解码原片或编码 H.264。仍可编辑音轨或导出 XML。',
          'This browser cannot decode the source or encode H.264. Edit audio or export XML instead.',
        )
    : best !== rows[0]
      ? (limit
          ? tr('内存下载上限 400 MB。', '400 MB download limit. ')
          : tr('当前编码器受限。', 'Encoder limit. ')) +
        tr(
          `建议 ${best.width} × ${best.height}，约 ${Math.ceil(best.mb)} MB。`,
          `Try ${best.width} × ${best.height}, about ${Math.ceil(best.mb)} MB.`,
        )
      : ''
  return { rows, available, best, message }
}
export type HdrVideo = Meta & { formats: HdrFormat[] }
type SourceCapabilities = {
  codec: string | null
  hdr: boolean
  /** The brightness curve of the first HDR source. */
  transfer?: 'hlg' | 'pq'
  decodable: boolean
  /** The source that this browser can export in HDR, if there is one. */
  hdrVideo?: HdrVideo
}
type Check = SourceCapabilities & { video: Meta; seconds: number; codecs: Resolution[] }
export function mediaNote(check?: SourceCapabilities) {
  if (!check) return ''
  const notes: string[] = []
  if (check.codec === 'hevc' && !check.decodable)
    notes.push(
      tr(
        '当前浏览器不能解码 HEVC。请保存 JSON，使用 WordCut 命令行和 FFmpeg 在本机导出视频。',
        'HEVC decoding is unavailable here. Save JSON and render locally with the WordCut CLI and FFmpeg.',
      ),
    )
  if (check.hdr)
    notes.push(
      check.hdrVideo
        ? tr(
            '检测到 HDR。默认导出 SDR，色彩会变化。导出 MP4 时可选择 HDR，保留原片色彩。',
            'HDR source. The default export is SDR and colors can change. To keep the HDR colors, choose HDR when you export the MP4.',
          )
        : tr(
            '检测到 HDR。网页 MP4 导出为 SDR，色彩会变化。如需保留 HDR 用于调色，请导出 XML 时间轴并重连原片。',
            'HDR source. Browser MP4 exports are SDR and colors can change. For HDR grading, export XML and relink the original.',
          ),
    )
  return notes.join(' ')
}
/** Probe the same source files that own output frames. Skipped and
 * sub-frame clips do not require a decoder. Audio-only runs render black. */
export function exportVideoFiles(track: Track, plan: Plan): File[] | undefined {
  if (!track.video || !plan.total) return
  const settings = videoSettings(track.video)
  if (!frameAt(plan.total, settings.rate, plan.cuts.length > 0)) return []
  if (!track.sequence || !track.assets) return [track.file]
  const { runs } = sourceFrames(track, plan, settings)
  const files = new Set<File>()
  for (const { asset } of runs) {
    const t = track.assets[asset]
    if (t.video) files.add(t.file)
  }
  return [...files]
}

// Probe one container at a time, then check the encoder only once at the
// common output dimensions. Do not retain decoder inputs across renders.
export async function inspectVideos(
  files: readonly File[],
  known?: Meta,
  duration?: number,
  signal?: AbortSignal,
): Promise<Check | undefined> {
  signal?.throwIfAborted()
  const m = await import('mediabunny')
  let video = known,
    seconds = duration,
    codec: string | null = null,
    hdr = false,
    transfer: Check['transfer'],
    decodable = true,
    hdrVideo: HdrVideo | undefined
  for (const file of files) {
    signal?.throwIfAborted()
    const input = new m.Input({
      formats: [m.MP4, m.QTFF, m.WEBM, m.MATROSKA],
      source: new m.BlobSource(localMediaFile(file), readOptions(2 * 1024 ** 2)),
    })
    const dispose = () => input.dispose()
    signal?.addEventListener('abort', dispose, { once: true })
    try {
      const v = await input.getPrimaryVideoTrack()
      if (!v) {
        if (!known) return
        decodable = false
        codec = null
        continue
      }
      video ??= {
        width: await v.getDisplayWidth(),
        height: await v.getDisplayHeight(),
        fps: (await v.computePacketStats(240)).averagePacketRate,
      }
      seconds ??= (await v.getDurationFromMetadata()) ?? 0
      const [canRead, kind, highRange] = await Promise.all([
        canDecodeVideo(v).catch(() => false),
        v.getCodec().catch(() => null),
        v.hasHighDynamicRange().catch(() => false),
      ])
      // Report HEVC as unavailable only when an HEVC source actually failed.
      if (!canRead) {
        if (decodable || kind === 'hevc') codec = kind
        decodable = false
      } else if (decodable) codec ??= kind
      hdr ||= highRange
      if (highRange && !transfer) {
        const curve = (await v.getColorSpace()).transfer as string | undefined
        if (curve === 'hlg' || curve === 'pq') transfer = curve
      }
      if (highRange && canRead && files.length === 1) {
        const [width, height] = await Promise.all([v.getCodedWidth(), v.getCodedHeight()])
        const { fps, bitrate } = videoSettings({ ...video, width, height }, 'source')
        const formats: HdrFormat[] = []
        for (const format of ['hevc', 'vp9'] as const) {
          const options = {
            width,
            height,
            fullCodecString: hdrCodec(format, width, height, fps, bitrate),
            quality: new m.Quality({ bitrate }),
            frameRate: fps,
            latencyMode: 'quality',
          } as const
          if (await m.canEncodeVideo(format, options).catch(() => false)) formats.push(format)
        }
        // The project takes its size from its first video, which may be another one.
        if (formats.length)
          hdrVideo = {
            ...video,
            width: await v.getDisplayWidth(),
            height: await v.getDisplayHeight(),
            formats,
          }
      }
    } finally {
      signal?.removeEventListener('abort', dispose)
      if (!signal?.aborted) dispose()
    }
  }
  signal?.throwIfAborted()
  if (!video || seconds === undefined) return
  const codecs: Resolution[] = []
  if (decodable) {
    for (const { value, width, height, bitrate, fps } of movieOptions(video, seconds)) {
      signal?.throwIfAborted()
      const quality = new m.Quality({ bitrate })
      if (
        await m
          .canEncodeVideo('avc', { width, height, quality, frameRate: fps, latencyMode: 'quality' })
          .catch(() => false)
      )
        codecs.push(value)
    }
  }
  return { video, seconds, codecs, decodable, codec, hdr, transfer, hdrVideo }
}

type Sources = File | File[]
export function useVideoCheck(
  file: Sources | undefined,
  known?: Meta,
  duration?: number,
): { loading: boolean; check?: Check; failed?: boolean } {
  const [result, setResult] = useState<{ file: Sources; known?: Meta; check?: Check; failed?: boolean }>()
  const active =
    !!file &&
    (!!known ||
      (!Array.isArray(file) &&
        (/^video\//i.test(file.type) || /\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name))))
  useEffect(() => {
    if (!file || !active) return
    const control = new AbortController()
    void inspectVideos(Array.isArray(file) ? file : [file], known, duration, control.signal).then(
      (check) => {
        if (!control.signal.aborted) setResult({ file, known, check })
      },
      () => {
        if (!control.signal.aborted) setResult({ file, known, failed: true })
      },
    )
    return () => control.abort()
  }, [active, file, known, duration])
  if (!file || !active) return { loading: false }
  // Another crop needs another size, which the encoder may not support.
  if (file !== result?.file || known !== result.known) return { loading: true }
  return { ...result, loading: false }
}
