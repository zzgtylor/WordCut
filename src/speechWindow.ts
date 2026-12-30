import { MIN_PAUSE, TIME_EPSILON } from './edl'
import { readMono, whisperSamples, alignedWords, type AsrWindow, type Chunk } from './localAsrAudio'
import { encodeWav } from './wav'
import type { AudioSource } from './source'
import type { Span } from './recognize'
export async function waveFor(src: AudioSource, current: AsrWindow, signal?: AbortSignal) {
  const samples = whisperSamples(await readMono(src, current, signal), src.sampleRate)
  const duration = samples.length / 16000
  const wave = await encodeWav(
    {
      sampleRate: 16000,
      numberOfChannels: 1,
      duration,
      length: samples.length,
      peaks: new Float32Array(0),
      read: async (a, b) => [samples.slice(a, b)],
    },
    [{ start: 0, end: duration }],
    undefined,
    signal,
  )

  return wave
}
export function alignSpeech(chunks: Chunk[], current: AsrWindow, speaker: string) {
  const unread: Span[] = []
  let last = current.start
  let point = false
  for (const chunk of chunks) {
    const [start, end] = chunk.timestamp
    // A zero-length piece can merge with either neighbour, but must
    // never split a real pause into two apparently safe short gaps.
    if (start === end) {
      point = true
      continue
    }
    if (point || chunk.reviewBefore) {
      if (current.start + start - last > MIN_PAUSE + TIME_EPSILON)
        unread.push([last, current.start + start])
      else chunk.unsure = true
    }
    point = false
    last = current.start + (end ?? start)
    if (chunk.reviewAfter) {
      if (current.end - last > MIN_PAUSE + TIME_EPSILON) unread.push([last, current.end])
      else chunk.unsure = true
    }
  }
  if (point && current.end - last > MIN_PAUSE + TIME_EPSILON) unread.push([last, current.end])
  const lost: number[] = []
  const block = alignedWords(chunks, current, speaker, lost)
  for (const at of lost) unread.push([at, at])

  return { block, unread }
}
