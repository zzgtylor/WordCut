import type { AudioSample, AudioSampleSink, EncodedPacketSink, InputAudioTrack } from 'mediabunny'

// The paging and overview paths only read planar float PCM.
type Block = Pick<
  AudioSample,
  'timestamp' | 'duration' | 'sampleRate' | 'numberOfChannels' | 'numberOfFrames' | 'close'
> & {
  copyTo(
    to: Float32Array,
    options: { format: 'f32-planar'; planeIndex: number; frameOffset: number; frameCount: number },
  ): void
}
type Mp3Clock = { advance?: number; pending?: Promise<number> }
export type SampleReader = { samples(start: number, end: number): AsyncIterable<Block> }

/**
 * On WebKit, submitting over a million MP3 frames individually can exhaust
 * the tab's memory even when every decoded AudioData is closed. Decode short
 * runs of indexed packets instead. Keep the demuxer's timestamps (including
 * any negative encoder delay) and discard the bit-reservoir pre-roll.
 */
export function mp3Windows(
  packets: EncodedPacketSink,
  track: InputAudioTrack,
  rate: number,
  channels: number,
  audioEnd: number,
  fallback: AudioSampleSink,
  clock: Mp3Clock = {},
): SampleReader {
  let context: OfflineAudioContext | undefined
  let preRoll: number | undefined
  let disabled = false
  const decoderDelay = 529

  async function decode(parts: Uint8Array[], frames: number) {
    const size = parts.reduce((n, part) => n + part.byteLength, 0)
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
      bytes.set(part, offset)
      offset += part.byteLength
    }
    let pcm: AudioBuffer
    try {
      context ??= new OfflineAudioContext(1, 1, rate)
      pcm = await context.decodeAudioData(bytes.buffer)
    } catch (error) {
      if (track.input.disposed || (error instanceof DOMException && error.name === 'AbortError'))
        throw error
      return null
    }
    if (track.input.disposed) throw new DOMException('Closed', 'AbortError')
    // Some decoders apply their own trimming, or return a partial buffer.
    // Never silently move a cut or substitute silence in that case.
    if (pcm.length !== frames || pcm.sampleRate !== rate || pcm.numberOfChannels !== channels) return null
    return Array.from({ length: channels }, (_, i) => pcm.getChannelData(i))
  }

  // A real pause can look like decoder padding. When a window contains
  // speech but ends in silence, decode one shorter prefix that ends in
  // sound. Its last 529 samples distinguish the two decoder conventions.
  async function calibrate(planes: Float32Array[], parts: Uint8Array[], ends: number[]) {
    if (clock.pending) await clock.pending
    if (clock.advance !== undefined) return
    const audible = (end: number) =>
      planes.some((p) => p.subarray(end - decoderDelay, end).some((v) => v !== 0))
    const frames = ends[ends.length - 1]
    if (audible(frames)) {
      clock.advance = 0
      return
    }
    if (planes.some((p) => p[frames - decoderDelay - 1] !== 0)) {
      clock.advance = decoderDelay
      return
    }
    // All-zero pages carry no timing evidence. In either convention the
    // output is identical, so leave the decision to a later audible page.
    if (!planes.some((p) => p.some((v) => v !== 0))) return
    const measure = async () => {
      for (let i = 1; i < ends.length - 1; i++) {
        if (!audible(ends[i])) continue
        const prefix = await decode(parts.slice(0, i + 1), ends[i])
        if (prefix?.some((p) => p.subarray(-decoderDelay).some((v) => v !== 0))) return 0
        break
      }
      // If no prefix can be checked, keep the WebKit convention for this
      // input. Never change sample positions on a later cache miss.
      return decoderDelay
    }
    clock.pending = measure()
    try {
      clock.advance = await clock.pending
    } finally {
      clock.pending = undefined
    }
  }

  async function windowAt(start: number, end: number): Promise<Block | null> {
    preRoll ??= (await track.getPreRollDuration()) ?? 1
    // Include the packet that straddles the start before counting pre-roll.
    let packet = (await packets.getPacket(start - preRoll - 0.05)) ?? (await packets.getFirstPacket())
    if (!packet) return null
    const first = Math.round(packet.timestamp * rate)
    const from = Math.max(first, Math.round(start * rate))
    const to = Math.round(end * rate)
    // WebKit can return the expected length but zero the last 529 samples
    // of each run. Decode through one extra MPEG-1 frame (two MPEG-2
    // frames) when available, and expose only the requested interval.
    const decodeTo = Math.min(Math.round(audioEnd * rate), to + 1152)
    const parts: Uint8Array[] = []
    const ends: number[] = []
    let size = 0
    let frames = 0
    while (packet && first + frames < decodeTo) {
      const count = Math.round(packet.duration * rate)
      if (count <= 0 || Math.round(packet.timestamp * rate) !== first + frames) return null
      frames += count
      size += packet.data.byteLength
      if (size > 1024 * 1024 || frames > 12 * rate) return null
      if (clock.advance === undefined) ends.push(frames)
      parts.push(packet.data)
      if (first + frames < decodeTo) packet = await packets.getNextPacket(packet)
    }
    if (first + frames < decodeTo || to <= from) return null
    const planes = await decode(parts, frames)
    if (!planes) return null
    if (clock.advance === undefined) await calibrate(planes, parts, ends)
    if (track.input.disposed) throw new DOMException('Closed', 'AbortError')
    const offsetInPcm = from - first - (clock.advance ?? 0)
    return {
      timestamp: from / rate,
      duration: (to - from) / rate,
      sampleRate: rate,
      numberOfChannels: channels,
      numberOfFrames: to - from,
      copyTo(dest, { planeIndex, frameOffset, frameCount }) {
        const i = offsetInPcm + frameOffset
        // Untagged streams start at zero, before decoder warm-up ends.
        const warmup = Math.max(0, Math.min(-i, frameCount))
        if (warmup) dest.fill(0, 0, warmup)
        if (warmup < frameCount) dest.set(planes[planeIndex].subarray(i + warmup, i + frameCount), warmup)
      },
      close() {}, // AudioBuffer has no native handle to close.
    }
  }

  return {
    async *samples(start, end) {
      end = Math.min(end, audioEnd)
      while (Math.round(start * rate) < Math.round(end * rate)) {
        const until = Math.min(start + 9, end)
        const block = disabled ? null : await windowAt(start, until)
        if (!block) {
          disabled = true
          context = undefined
          if (clock.pending) await clock.pending
          const shift = (clock.advance ??= 0) / rate
          // Keep the same warm-up interval when a later seek has switched
          // to individual packets and we revisit the first untagged frame.
          if (shift && start < shift && (await track.getFirstTimestamp()) === 0) {
            const priming: Block = {
              timestamp: 0,
              duration: shift,
              sampleRate: rate,
              numberOfChannels: channels,
              numberOfFrames: decoderDelay,
              copyTo(dest, { frameCount }) {
                dest.fill(0, 0, frameCount)
              },
              close() {},
            }
            yield priming
          }
          for await (const sample of fallback.samples(start - shift, end - shift)) {
            if (shift) sample.setTimestamp(sample.timestamp + shift)
            yield sample
          }
          return
        }
        yield block
        start = until
      }
    },
  }
}
