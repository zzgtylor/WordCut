import type { AudioSample, EncodedPacket } from 'mediabunny'

type Packet = Pick<EncodedPacket, 'timestamp' | 'duration'>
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
