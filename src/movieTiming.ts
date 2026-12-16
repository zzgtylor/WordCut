import type { StreamTargetChunk } from 'mediabunny'
import type { AacGap } from './aacTiming'

// MP4 AAC can have a partial last packet. The edit list tells a player
// how much to present. Packet timestamps alone include encoder padding.
// Only interpret one unambiguous, normal-speed audio presentation.
const code = (v: DataView, at: number) =>
  String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3))
function header(v: DataView, remaining: number) {
  const size = v.getUint32(0)
  const length = size === 1 ? Number(v.getBigUint64(8)) : size || remaining
  const start = size === 1 ? 16 : 8
  if (!Number.isSafeInteger(length) || length < start || length > remaining)
    throw new RangeError('MP4 box length')
  return { type: code(v, 4), start, length }
}
function parts(v: DataView) {
  const all: { type: string; data: DataView }[] = []
  for (let i = 0; i < v.byteLength;) {
    if (all.length >= 512) throw new RangeError('MP4 box count')
    const offset = v.byteOffset + i,
      remaining = v.byteLength - i
    const { type, start, length } = header(new DataView(v.buffer, offset, remaining), remaining)
    all.push({ type, data: new DataView(v.buffer, offset + start, length - start) })
    i += length
  }
  return all
}
function child(v: DataView, type: string) {
  const items = parts(v).filter((b) => b.type === type)
  if (items.length !== 1) throw new RangeError('Ambiguous MP4 box')
  return items[0].data
}
function size(v: DataView) {
  const version = v.getUint8(0)
  if (version > 1) throw new RangeError('Unknown MP4 layout')
  return version === 1 ? 8 : 4
}
function field(v: DataView, at: number) {
  const n = size(v)
  const value = n === 8 ? Number(v.getBigUint64(at)) : v.getUint32(at)
  if (!Number.isSafeInteger(value)) throw new RangeError('MP4 timestamp')
  return { offset: v.byteOffset + at, n, value }
}
function readTimeline(bytes: Uint8Array) {
  const moov = child(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), 'moov')
  const boxes = parts(moov)
  if (boxes.some((b) => b.type === 'mvex')) return
  const mvhd = child(moov, 'mvhd')
  const scale = mvhd.getUint32(4 + 2 * size(mvhd))
  const movie = field(mvhd, 8 + 2 * size(mvhd))
  if (!scale || !movie.value) return
  const tracks = boxes
    .filter((b) => b.type === 'trak')
    .map(({ data }) => {
      const kind = code(child(child(data, 'mdia'), 'hdlr'), 8)
      const tkhd = child(data, 'tkhd')
      return { data, kind, duration: field(tkhd, 12 + 2 * size(tkhd)) }
    })
  const sound = tracks.filter((t) => t.kind === 'soun')
  if (sound.length !== 1) return
  const track = sound[0].duration
  if (!parts(sound[0].data).some((b) => b.type === 'edts')) {
    const mdhd = child(child(sound[0].data, 'mdia'), 'mdhd')
    const rate = mdhd.getUint32(4 + 2 * size(mdhd))
    const frames = field(mdhd, 8 + 2 * size(mdhd)).value
    return { scale, track, media: { rate, frames } }
  }
  const edits = child(child(sound[0].data, 'edts'), 'elst')
  const step = size(edits)
  const count = edits.getUint32(4)
  if (count !== 1 && count !== 2) return
  let empty = 0
  let segment = 0
  let last
  for (let i = 0; i < count; i++) {
    const offset = 8 + i * (2 * step + 4)
    const duration = field(edits, offset)
    const at = step === 8 ? Number(edits.getBigInt64(offset + step)) : edits.getInt32(offset + step)
    if (!duration.value || edits.getUint32(offset + step * 2) !== 65536) return
    if (i === 0 && count === 2 && at === -1) empty = duration.value
    else if (i === count - 1 && at >= 0) {
      segment = duration.value
      last = duration
    } else return
  }
  if (!last || track.value !== empty + segment) return
  const other = Math.max(0, ...tracks.filter((t) => t.kind !== 'soun').map((t) => t.duration.value))
  return { scale, movie, track, last, other, empty }
}

/** Skip mdat with bounded slices. Ignore unknown and fragmented layouts. */
export async function aacPresentationEnd(
  file: Blob,
  packetEnd: number,
  signal?: AbortSignal,
  gap?: AacGap,
) {
  signal?.throwIfAborted()
  try {
    let offset = 0
    for (let i = 0; i < 64 && offset + 8 <= file.size; i++) {
      const h = await file.slice(offset, offset + 16).arrayBuffer()
      signal?.throwIfAborted()
      const { type, length } = header(new DataView(h), file.size - offset)
      if (type === 'moov') {
        if (length > 16 * 1024 ** 2) break
        const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer())
        signal?.throwIfAborted()
        const t = readTimeline(bytes)
        if (t?.media) {
          // Some phones have no edit list. The media clock is sample-accurate,
          // while the track duration is rounded to movie ticks. Trust a partial
          // last AAC frame only if both clocks independently confirm the end.
          const { rate, frames } = t.media
          const end = frames / rate
          const padding = Math.round(packetEnd * rate) - frames
          if (
            gap?.first === 0 &&
            rate === gap.rate &&
            frames > 0 &&
            Math.abs(end * t.scale - t.track.value) <= 1 &&
            padding > 0 &&
            padding < 1024
          )
            return end
        } else if (t) {
          const end = t.track.value / t.scale
          if (end > 0 && end < packetEnd && packetEnd - end <= 0.1) return end
        }
        break
      }
      offset += length
    }
  } catch {
    signal?.throwIfAborted()
  }
  return packetEnd
}

/** Mediabunny reports moov after writing it. Patch only presentation
 * durations. Leave complete AAC packets and decoding timestamps intact. */
export function movieDurationPatches(
  data: Uint8Array,
  position: number,
  seconds: number,
): StreamTargetChunk[] {
  try {
    const t = readTimeline(data)
    if (!t || t.media || t.empty) return []
    const end = Math.round(seconds * t.scale)
    if (
      !Number.isSafeInteger(end) ||
      end <= 0 ||
      end >= t.track.value ||
      t.track.value - end > t.scale * 0.1
    )
      return []
    const write = (f: ReturnType<typeof field>, value: number): StreamTargetChunk => {
      const bytes = new Uint8Array(f.n)
      const v = new DataView(bytes.buffer)
      if (f.n === 8) v.setBigUint64(0, BigInt(value))
      else v.setUint32(0, value)
      return { type: 'write', data: bytes, position: position + f.offset - data.byteOffset }
    }
    return [write(t.movie, Math.max(end, t.other)), write(t.track, end), write(t.last, end)]
  } catch {
    return []
  }
}
