import { mp3Info } from './mp3-info'
import { tr } from './i18n'
import { writeAudio } from './mix'
import type { AudioSource } from './source'
import type { Range } from './edl'
import { mp3Worker } from './workers'

async function openEncoder(sampleRate: number, channels: number, signal?: AbortSignal) {
  // The in-process path also makes the codec testable without a browser.
  if (typeof Worker === 'undefined') {
    const { mp3Codec } = await import('./mp3-codec')
    return { encode: mp3Codec(sampleRate, channels), close: () => {} }
  }
  let worker: Worker | undefined
  const failure = () =>
    new Error(tr('MP3 编码失败，请重试或改用 WAV。', 'MP3 encoding failed. Retry or use WAV.'))
  function encode(block: Float32Array[] | null) {
    // Backpressure is intentional: only one unencoded block crosses the worker boundary.
    return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      signal?.throwIfAborted()
      // Start lazily, so a load failure cannot fire while the first block
      // is still being decoded and no error listener has been attached.
      worker ??= mp3Worker()
      const cancel = () => reject(signal?.reason)
      const clean = () => signal?.removeEventListener('abort', cancel)
      worker.onmessage = (event) => {
        clean()
        resolve(event.data)
      }
      worker.onerror = worker.onmessageerror = () => {
        clean()
        reject(failure())
      }
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        worker.postMessage({ sampleRate, channels, block }, block?.map((c) => c.buffer) ?? [])
      } catch {
        clean()
        reject(failure())
      }
    })
  }
  return { encode, close: () => worker?.terminate() }
}

export async function encodeMp3(
  source: AudioSource,
  ranges: readonly Range[],
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
  stream?: WritableStream<Uint8Array>,
): Promise<Blob> {
  return writeAudio(
    source,
    ranges,
    'audio/mpeg',
    onProgress,
    signal,
    stream,
    async (mix, write, report) => {
      if (mix.numberOfChannels > 2)
        throw new Error(
          tr(
            'MP3 仅支持单声道或双声道音频，请改用 WAV。',
            'MP3 supports mono or stereo audio. Choose WAV for multichannel audio.',
          ),
        )
      let first = true
      const output = async (bytes: Uint8Array<ArrayBuffer>) => {
        if (bytes.length && first) {
          first = false
          if ([24000, 44100, 48000].includes(mix.sampleRate))
            await write(mp3Info(bytes, mix.sampleRate, mix.numberOfChannels, mix.length))
        }
        await write(bytes)
      }
      const codec = await openEncoder(mix.sampleRate, mix.numberOfChannels, signal)
      try {
        const frames = 1152 * 48
        for (let start = 0; start < mix.length; start += frames) {
          const end = Math.min(start + frames, mix.length)
          const data = await mix.read(start, end, signal)
          await output(await codec.encode(data))
          await report(end / mix.length)
        }
        await output(await codec.encode(null))
      } finally {
        codec.close()
      }
    },
  )
}
