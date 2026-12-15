import { useEffect, useState } from 'react'
import { localMediaFile } from './media'
import { readOptions } from './source'
import type { Track } from './project'
import { tr } from './i18n'
import { AUDIO_BITRATE, DOWNLOAD_LIMIT_MB, videoSettings, type Resolution } from './videoSettings'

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
type Check = { video: Meta; seconds: number; codecs: Resolution[] }
export function useVideoCheck(
  file: File | undefined,
  known?: Meta,
  duration?: number,
): { loading: boolean; check?: Check; failed?: boolean } {
  const [result, setResult] = useState<{ file: File; check?: Check; failed?: boolean }>()
  const active =
    file && (known || /^video\//i.test(file.type) || /\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name))
  useEffect(() => {
    if (!file || !active) return
    let cancelled = false
    let dispose: (() => void) | undefined
    async function inspect(source: File) {
      const m = await import('mediabunny')
      if (cancelled) return
      const input = new m.Input({
        formats: [m.MP4, m.QTFF, m.WEBM, m.MATROSKA],
        source: new m.BlobSource(localMediaFile(source),readOptions(2 * 1024 ** 2)),
      })
      dispose = () => {
        dispose = undefined
        input.dispose()
      }
      const v = await input.getPrimaryVideoTrack()
      if (!v) return
      const video = known ?? {
        width: await v.getDisplayWidth(),
        height: await v.getDisplayHeight(),
        fps: (await v.computePacketStats(240)).averagePacketRate,
      }
      const seconds = duration ?? (await v.getDurationFromMetadata()) ?? 0
      const codecs: Resolution[] = []
      if (await v.canDecode()) {
        for (const { value, width, height, bitrate, fps } of movieOptions(video, seconds)) {
          if (cancelled) return
          const quality = new m.Quality({ bitrate })
          if (
            await m
              .canEncodeVideo('avc', { width, height, quality, frameRate: fps, latencyMode: 'quality' })
              .catch(() => false)
          )
            codecs.push(value)
        }
      }
      return { video, seconds, codecs }
    }
    void inspect(file)
      .then(
        (check) => {
          if (!cancelled) setResult({ file, check })
        },
        () => {
          if (!cancelled) setResult({ file, failed: true })
        },
      )
      .finally(() => dispose?.())
    return () => {
      cancelled = true
      dispose?.()
    }
  }, [active, file, known, duration])
  if (!file || !active) return { loading: false }
  if (file !== result?.file) return { loading: true }
  return { ...result, loading: false }
}
