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
): SampleReader {
  let context: OfflineAudioContext | undefined
  let preRoll: number | undefined
  let disabled = false
  let advance: number | undefined
  const decoderDelay = 529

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
    let size = 0
    let frames = 0
    while (packet && first + frames < decodeTo) {
      const count = Math.round(packet.duration * rate)
      if (count <= 0 || Math.round(packet.timestamp * rate) !== first + frames) return null
      frames += count
      size += packet.data.byteLength
      if (size > 1024 * 1024 || frames > 12 * rate) return null
      parts.push(packet.data)
      if (first + frames < decodeTo) packet = await packets.getNextPacket(packet)
    }
    if (first + frames < decodeTo || to <= from) return null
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
    const planes = Array.from({ length: channels }, (_, i) => pcm.getChannelData(i))
    // WebKit can consume Layer III's 529 decoder samples at the start and
    // append zeros to keep the length. The packet clock already accounts for
    // encoder padding. Detect the decoder's tail once, never on each seek.
    if (advance === undefined) {
      if (planes.some((p) => p.subarray(-decoderDelay).some((v) => v !== 0))) advance = 0
      else if (planes.some((p) => p[frames - decoderDelay - 1] !== 0)) advance = decoderDelay
    }
    // A silent first window is inconclusive. Keep the WebKit convention
    // until there is a non-silent boundary at which to measure the delay.
    const offsetInPcm = from - first - (advance ?? decoderDelay)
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
          const shift = (advance ?? 0) / rate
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
