import type { AudioSample, EncodedPacket } from 'mediabunny'
import type { SampleReader } from './mp3Windows'

type Packet = Pick<EncodedPacket, 'timestamp' | 'duration'>
type ReaderPacket = Packet & { sequenceNumber?: number }
type Block = Pick<AudioSample, 'timestamp' | 'numberOfFrames' | 'sampleRate'>
export type AacGap = { rate: number; first: number; missing: number }

// Some phones declare a long first AAC-LC packet. It still decodes to
// 1024 samples. The remainder is silence before packet two. Check both
// timestamps and the next duration, ignoring priming and small clock jitter.
export function firstAacGap(a: Packet | null, b: Packet | null, rate: number): AacGap | undefined {
  if (
    !a ||
    !b ||
    !Number.isSafeInteger(rate) ||
    rate <= 0 ||
    a.timestamp < 0 ||
    !Number.isFinite(a.duration) ||
    !Number.isFinite(b.duration) ||
    Math.abs(b.duration * rate - 1024) > rate / 1000
  )
    return
  const first = Math.round(a.timestamp * rate)
  const interval = Math.round(b.timestamp * rate) - first
  if (
    !Number.isSafeInteger(interval) ||
    !Number.isSafeInteger(first) ||
    Math.abs(interval - a.duration * rate) > 1 ||
    interval - 1024 <= rate / 1000
  )
    return
  return { rate, first, missing: interval - 1024 }
}

// Camera AAC-LC can have gaps later in the track too. Browsers may flatten
// these into continuous 1024-frame PCM. Follow the container packet times
// without loading a second copy of the audio or indexing the entire movie.
// Every seek starts a new cursor so preview, waveform and export may overlap.
export function aacClock<T extends Pick<Packet, 'timestamp'>>(
  rate: number,
  packets: {
    getPacket(at: number, options: { metadataOnly: boolean }): Promise<T | null>
    getNextPacket(packet: T, options: { metadataOnly: boolean }): Promise<T | null>
  },
) {
  const options = { metadataOnly: true }
  let packet: T | null = null
  let next: number | undefined
  let disabled = false
  return async ({ timestamp, numberOfFrames, sampleRate }: Block) => {
    if (disabled) return timestamp
    if (numberOfFrames !== 1024 || sampleRate !== rate || !Number.isFinite(timestamp)) {
      disabled = true
      return timestamp
    }
    const at = Math.round(timestamp * rate)
    // Allow one sample of rounding when locating the first packet after a seek.
    packet = packet
      ? await packets.getNextPacket(packet, options)
      : await packets.getPacket((at + 1) / rate, options)
    // A missing or unrecognized block invalidates the one-packet/one-frame
    // correspondence. Keep the decoder clock for the rest of that window.
    if (
      !packet ||
      !Number.isFinite(packet.timestamp) ||
      (Math.abs(Math.round(packet.timestamp * rate) - at) > 1 &&
        (next === undefined || Math.abs(next - at) > 1))
    ) {
      disabled = true
      return timestamp
    }
    next = at + numberOfFrames
    return packet.timestamp
  }
}

// A small movie may instead be decoded by decodeAudioData. Don't insert
// silence into a native buffer that already respects the presentation clock.
// Other unexplained short reads still fail the caller's length check.
export function restoreAacGap(pcm: Float32Array, gap: AacGap | undefined, rate: number, spans: number[]) {
  if (!gap) return pcm
  const matches = (length: number) => spans.some((s) => Math.abs(s * rate - length) <= 1)
  const first = Math.round((1024 * rate) / gap.rate)
  const insert = Math.round((gap.missing * rate) / gap.rate)
  if (pcm.length <= first || matches(pcm.length) || !matches(pcm.length + insert)) return pcm
  const out = new Float32Array(pcm.length + insert)
  out.set(pcm.subarray(0, first))
  out.set(pcm.subarray(first), first + insert)
  return out
}

function samePacket(a: ReaderPacket, b: ReaderPacket) {
  return a.sequenceNumber !== undefined &&
    b.sequenceNumber !== undefined &&
    a.sequenceNumber >= 0 &&
    b.sequenceNumber >= 0
    ? a.sequenceNumber === b.sequenceNumber
    : a.timestamp === b.timestamp
}

export function aacSamples<P extends ReaderPacket>(
  track: { getPreRollDuration(): Promise<number | null> },
  packets: {
    getFirstPacket(options: { metadataOnly: boolean }): Promise<P | null>
    getPacket(at: number, options: { metadataOnly: boolean }): Promise<P | null>
    getKeyPacket(at: number, options: { metadataOnly: boolean }): Promise<P | null>
    getNextPacket(packet: P, options: { metadataOnly: boolean }): Promise<P | null>
  },
  sink: SampleReader,
  rate: number,
  channels: number,
  origin = 0,
): SampleReader {
  return {
    async *samples(start, end) {
      if (!(end > start)) return
      const meta = { metadataOnly: true }
      const first = await packets.getFirstPacket(meta)
      if (!first || first.timestamp >= end) return
      const preRoll = Math.max(0, (await track.getPreRollDuration()) ?? 1024 / rate)
      let candidate = await packets.getPacket(start - preRoll, meta)
      let anchor = first
      let seekTimestamp = first.timestamp - 1

      if (candidate && candidate.timestamp > first.timestamp + 0.25) {
        for (let step = 0; step < 64 && candidate && candidate.timestamp > first.timestamp; step++) {
          const key = await packets.getKeyPacket(candidate.timestamp - preRoll, meta)
          const afterKey = key ? await packets.getNextPacket(key, meta) : null
          const next = await packets.getNextPacket(candidate, meta)
          if (key && afterKey && samePacket(afterKey, candidate) && next) {
            const d1 = (candidate.timestamp - key.timestamp) * rate
            const d2 = (next.timestamp - candidate.timestamp) * rate
            if (d1 >= 896 && d1 <= 1664 && d2 >= 512) {
              anchor = candidate
              seekTimestamp = candidate.timestamp + 256 / rate
              break
            }
          }
          const prev = await packets.getPacket(candidate.timestamp - 1 / rate, meta)
          if (!prev || samePacket(prev, candidate)) break
          candidate = prev
        }
      }

      let cur: P | null = anchor
      let desynced = false
      const scratch = Array.from({ length: channels }, () => new Float32Array(1024))

      for await (const sample of sink.samples(seekTimestamp, Infinity)) {
        if (
          desynced ||
          !cur ||
          sample.numberOfFrames !== 1024 ||
          sample.sampleRate !== rate ||
          sample.numberOfChannels !== channels
        ) {
          desynced = true
          if (sample.timestamp >= end) {
            sample.close()
            break
          }
          yield sample
          continue
        }
        if (cur.timestamp >= end) {
          sample.close()
          break
        }
        const next = await packets.getNextPacket(cur, meta)
        const curStart = Math.round((cur.timestamp - origin) * rate)
        const spanFrames = next
          ? Math.round((next.timestamp - origin) * rate) - curStart
          : Math.round(cur.duration * rate)
        const pktTimestamp = cur.timestamp
        cur = next

        if (spanFrames !== 1024 && Math.abs(spanFrames - 1024) <= 48 && spanFrames > 1) {
          const outPlanes = Array.from({ length: channels }, () => new Float32Array(spanFrames))
          try {
            const scale = 1023 / (spanFrames - 1)
            for (let c = 0; c < channels; c++) {
              const src = scratch[c]
              sample.copyTo(src, { format: 'f32-planar', planeIndex: c, frameOffset: 0, frameCount: 1024 })
              const dst = outPlanes[c]
              dst[0] = src[0]
              dst[spanFrames - 1] = src[1023]
              for (let i = 1; i < spanFrames - 1; i++) {
                const pos = i * scale
                const idx = pos | 0
                const frac = pos - idx
                dst[i] = src[idx] + (src[idx + 1] - src[idx]) * frac
              }
            }
          } finally {
            sample.close()
          }
          if (pktTimestamp + spanFrames / rate > start) {
            yield {
              timestamp: pktTimestamp,
              duration: spanFrames / rate,
              sampleRate: rate,
              numberOfChannels: channels,
              numberOfFrames: spanFrames,
              copyTo(to, { planeIndex, frameOffset, frameCount }) {
                to.set(outPlanes[planeIndex].subarray(frameOffset, frameOffset + frameCount), 0)
              },
              close() {},
            }
          }
        } else if (pktTimestamp + 1024 / rate <= start) {
          sample.close()
        } else {
          let closed = false
          try {
            yield {
              timestamp: pktTimestamp,
              duration: 1024 / rate,
              sampleRate: rate,
              numberOfChannels: channels,
              numberOfFrames: 1024,
              copyTo(to, options) {
                sample.copyTo(to, options)
              },
              close() {
                if (!closed) {
                  closed = true
                  sample.close()
                }
              },
            }
          } finally {
            if (!closed) {
              closed = true
              sample.close()
            }
          }
        }

        if (!cur || cur.timestamp >= end) break
      }
    },
  }
}
