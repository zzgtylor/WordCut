import { tr } from './i18n'
import type { AudioSource } from './source'
import type { Range } from './edl'
import { pcm16, writeAudio } from './mix'

export const wavBytes = (frames: number, channels: number) =>
  (channels > 2 ? 68 : 44) + frames * channels * 2

export function wavHeader(channels: number, rate: number, frameCount: number): ArrayBuffer {
  const extended = channels > 2
  const size = extended ? 68 : 44
  const stride = channels * 2
  const dataSize = frameCount * stride
  const riffSize = dataSize + size - 8
  if (riffSize > 0xffffffff)
    throw new Error(
      tr('WAV 文件超过 4 GB，请分段导出或选择 MP3。', 'WAV exceeds 4 GB. Export in sections or use MP3.'),
    )

  const view = new DataView(new ArrayBuffer(size))
  const u16 = (offset: number, value: number) => view.setUint16(offset, value, true)
  const u32 = (offset: number, value: number) => view.setUint32(offset, value, true)
  const tag = (offset: number, name: string) => {
    for (let i = 0; i < name.length; i++) view.setUint8(offset + i, name.charCodeAt(i))
  }
  tag(0, 'RIFF')
  u32(4, riffSize)
  tag(8, 'WAVEfmt ')
  u32(16, extended ? 40 : 16)
  u16(20, extended ? 0xfffe : 1)
  u16(22, channels)
  u32(24, rate)
  u32(28, rate * stride)
  u16(32, stride)
  u16(34, 16)
  if (extended) {
    // WAVE_FORMAT_EXTENSIBLE, unspecified speaker mask, PCM subformat GUID.
    u16(36, 22)
    u16(38, 16)
    new Uint8Array(view.buffer, 44, 16).set([1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113])
  }
  tag(size - 8, 'data')
  u32(size - 4, dataSize)
  return view.buffer
}

export async function encodeWav(
  source: AudioSource,
  ranges: readonly Range[],
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
  stream?: WritableStream<Uint8Array>,
  part?: { start: number; end?: number },
  maximum = Infinity,
): Promise<Blob> {
  return writeAudio(source, ranges, 'audio/wav', onProgress, signal, stream, async (mix, write, report) => {
    const channels = mix.numberOfChannels
    const from = part?.start ?? 0
    const to = part?.end ?? mix.length
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < 0 ||
      to > mix.length ||
      to <= from
    )
      throw new RangeError(tr('导出分段超出范围。', 'Invalid WAV section.'))
    if (wavBytes(to - from, channels) > maximum) throw Error('limit')
    await write(new Uint8Array(wavHeader(channels, mix.sampleRate, to - from)))
    const block = Math.max(1, Math.floor(131072 / channels))
    for (let start = from; start < to; start += block) {
      const end = Math.min(to, start + block)
      const data = await mix.read(start, end, signal)
      const pcm = new DataView(new ArrayBuffer((end - start) * channels * 2))
      let byte = 0
      for (let i = 0; i < end - start; i++) {
        for (let ch = 0; ch < channels; ch++) {
          pcm.setInt16(byte, pcm16(data[ch][i]), true)
          byte += 2
        }
      }
      await write(new Uint8Array(pcm.buffer))
      await report((end - from) / (to - from))
    }
  })
}
