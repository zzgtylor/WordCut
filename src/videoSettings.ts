import type { Track } from './project'
import { lastBefore, type Plan } from './edl'
import { frameEdits } from './exports'
import { recordingRate } from './frameRate'

export type Resolution = 360 | 480 | 720 | 1080 | 'source'
type Metadata = NonNullable<Track['video']>
export const AUDIO_BITRATE = 128000
export const DOWNLOAD_LIMIT_MB = 400

/** Fit landscape and portrait footage without stretching or upscaling. */
export function videoSettings(video: Metadata, resolution: Resolution = 1080) {
  const long = Math.max(video.width, video.height)
  const short = Math.min(video.width, video.height)
  const scale = resolution === 'source' ? 1 : Math.min(1, resolution / short, (resolution * 16) / 9 / long)
  const even = (n: number) => Math.max(2, Math.floor((n * scale + 1e-8) / 2) * 2)
  const width = even(video.width)
  const height = even(video.height)
  const raw = video.fps > 0 && Number.isFinite(video.fps) ? Math.min(60, video.fps) : 30
  // VFR inputs are resampled on the output clock. Keep exact NTSC rates for long edits.
  const rate = recordingRate(Math.max(1, raw))
  const fps = rate.numerator / rate.denominator
  const bitrate = Math.max(350000, Math.min(50000000, Math.round(width * height * 0.13 * fps)))
  return { width, height, fps, bitrate, rate }
}

/** Reserve 20% for the container and variable-rate video spikes on bounded exports.
 * This is a target only. The accumulator also enforces a hard byte limit. */
export function videoBudget(
  settings: Pick<ReturnType<typeof videoSettings>, 'bitrate'>,
  seconds: number,
  maximum = Infinity,
) {
  const available = seconds > 0 ? Math.floor((maximum * 0.8 * 8) / seconds - AUDIO_BITRATE) : Infinity
  const bitrate = Math.min(settings.bitrate, Math.max(350000, available))
  return {
    bitrate,
    reduced: bitrate < settings.bitrate,
    estimatedBytes: Math.ceil(((bitrate + AUDIO_BITRATE) * seconds) / 8),
  }
}

export type PictureRange = { start: number; end: number; lastStart?: number }

/** Sample the center of each retained frame. The offsets and frame indices
 * are shared with both XML exports, including sub-frame edits and cut edges. */
export type FrameClock = {
  length: number
  timestamps(range?: PictureRange): Iterable<number>
  window?(time: number): { start: number; end: number } | undefined
}

// Rounding on the source grid can put the first or last picture a frame
// away from its position on the edited audio clock. Only correct samples
// that would cross an audio-only boundary. Keep ordinary frames on the XML grid.
export function pictureTimestamp(
  sample: number,
  edited: number,
  part: { start: number; end: number; offset: number } | undefined,
  range: PictureRange | undefined,
  origin = 0,
) {
  if (!range || !part) return sample
  const local = Math.max(part.start, Math.min(part.end - 1e-7, part.start + edited - part.offset + 1e-8))
  const actual = origin + local
  // A partial audio tail may share the final picture only at a sample
  // covered by that actual packet. The decoder still checks the kept edit.
  if (
    actual >= range.end &&
    range.lastStart !== undefined &&
    sample >= range.lastStart &&
    sample < range.end
  )
    return sample
  const crossesStart = sample < range.start !== actual < range.start
  const crossesEnd = sample >= range.end !== actual >= range.end
  return crossesStart || crossesEnd ? actual : sample
}

export function videoClock(
  plan: Plan,
  duration: number,
  settings: ReturnType<typeof videoSettings>,
  origin: number,
): FrameClock {
  const { length, segments } = frameEdits(plan, duration, settings.rate)
  const partAt = (time: number) =>
    plan.clips[lastBefore(plan.clips, (p) => p.start <= time - origin + 1e-8)]
  function* timestamps(range?: PictureRange) {
    for (const { source, length, offset } of segments) {
      const part = range && plan.cuts.length ? partAt(origin + (source + 0.5) / settings.fps) : undefined
      for (let i = 0; i < length; i++) {
        const sample = origin + (source + i + 0.5) / settings.fps
        yield pictureTimestamp(sample, (offset + i + 0.5) / settings.fps, part, range, origin)
      }
    }
  }
  if (!plan.cuts.length) return { length, timestamps }
  return {
    length,
    timestamps,
    window(time) {
      const part = partAt(time)
      return part && { start: part.start + origin, end: part.end + origin }
    },
  }
}

export { sourceFrames } from './exports'
