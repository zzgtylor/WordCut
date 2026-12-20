import type { Track } from './project'
import type { Plan } from './edl'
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

/** Sample the center of each retained frame. The offsets and frame indices
 * are shared with both XML exports, including sub-frame edits and cut edges. */
export function videoClock(
  plan: Plan,
  duration: number,
  settings: ReturnType<typeof videoSettings>,
  origin: number,
) {
  const { length, segments } = frameEdits(plan, duration, settings.rate)
  function* timestamps() {
    for (const { source, length } of segments) {
      for (let i = 0; i < length; i++) yield origin + (source + i + 0.5) / settings.fps
    }
  }
  return { length, timestamps }
}

export { sourceFrames } from './exports'
