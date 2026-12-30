import { inputOptions, type MovieFormat } from './ffmpegInput'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { lastBefore } from '../src/edl'

type Packet = { at: number; duration: number }
type Bucket = { first?: number; last?: Packet }

// Decode order can differ from presentation order. For each requested
// boundary keep the PTS on either side, without loading a long movie's
// entire packet table or assuming its measured average rate is constant.
export async function picturePackets(
  file: string,
  index: number,
  zero: number,
  timeBase: string,
  end: number,
  times: number[],
  format?: MovieFormat,
) {
  const points = [...new Set(times)].sort((a, b) => a - b)
  const buckets: Bucket[] = Array.from({ length: points.length + 1 }, () => ({}))
  const [num, den] = timeBase.split('/').map(Number)
  const unit = num / den
  if (!(unit > 0 && Number.isFinite(unit))) throw new Error('Invalid video time base')
  const proc = spawn(
    'ffprobe',
    [
      '-v',
      'error',
      ...inputOptions(format, file),
      '-select_streams',
      String(index),
      '-show_entries',
      'packet=pts,duration,flags',
      '-of',
      'csv=p=0',
      file,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const closed = once(proc, 'close')
  let missing = false
  for await (const line of createInterface({ input: proc.stdout })) {
    if (!line.trim()) continue
    const [pts, duration, flags] = line.split(',')
    if (flags?.includes('D')) continue
    if (!pts || !Number.isFinite(Number(pts))) {
      missing = true
      continue
    }
    const at = Number(pts) * unit - zero
    const bucket = buckets[lastBefore(points, (t) => t < at - 1e-8) + 1]
    bucket.first = Math.min(bucket.first ?? Infinity, at)
    if (!bucket.last || bucket.last.at < at) bucket.last = { at, duration: Number(duration) * unit || 0 }
  }
  if ((await closed)[0] !== 0 || missing) throw new Error('Cannot determine video packet times')
  let previous: Packet | undefined
  for (const bucket of buckets) {
    previous = bucket.last ?? previous
    bucket.last = previous
  }
  if (!previous) throw new Error('No timed video packets')
  // Some containers only give a duration for all tracks together.
  // Do not extend the final packet over a longer audio track.
  const last = previous.duration > 0 ? previous.at + previous.duration : end
  const edges = new Map<number, { edge: number; active: number }>()
  let next = last
  for (let i = points.length - 1; i >= 0; i--) {
    const t = points[i]
    const packet = buckets[i].last
    next = buckets[i + 1].first ?? next
    // At a centre tie, the incoming interval owns the frame. Use the
    // next presentation time for a missing or reordered packet duration.
    const edge = packet && (packet.at + next) / 2 >= t - 1e-8 ? packet.at : next
    edges.set(t, { edge, active: packet?.at ?? t })
  }
  return { last, lastStart: previous.at, at: (time: number) => edges.get(time)! }
}
