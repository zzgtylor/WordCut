import type { Chunk } from './localAsrAudio'
import { audible, recognizeSpeech, type Activity, type Decode } from './recognize'
import { quietLimit, soundEnd } from './wordSound'

const HZ = 16000
/** Whisper finds the time of a word in its attention, not in the sound. Every
 * model is off by its own amount, the same in Mandarin and English. In seconds,
 * measured against boundaries set by hand. See docs/evaluate-asr.md. */
const SHIFT = { tiny: -0.06, base: 0.06 }
/** The shift grows from nothing within this time, so that no word loses its
 * length or passes another one. */
const EASE = 0.12
/** Words further apart than this have a pause between them. */
const GAP = 0.03
/** More voice after a word belongs to words that are missing. */
const LONGER = 0.3

/** Move the words of a finished Whisper transcript to where they are heard. A
 * word without a length keeps none: its place is unknown. */
export function correctTimes(chunks: Chunk[], samples: Float32Array, model: keyof typeof SHIFT): Chunk[] {
  const seconds = samples.length / HZ
  const limit = quietLimit(samples)
  const by = SHIFT[model]
  /** Tiny is late, but not for the first word after a pause. */
  let first = 0
  let last = -Infinity
  const move = (at: number) => {
    const room = by < 0 ? at - first : seconds - at
    return at + by * Math.max(0, Math.min(1, room / EASE))
  }
  const words = chunks.map((chunk): Chunk => {
    const [a, b] = chunk.timestamp
    if (a - last > GAP) first = a
    last = b ?? a
    return { ...chunk, timestamp: [move(a), b === null ? null : move(b)] }
  })
  return words.map((word, i) => {
    const [start, end] = word.timestamp
    const [from, to] = words[i + 1]?.timestamp ?? [seconds, null]
    const next = Math.min(seconds, from)
    // Voice before a word of unknown place may be that word.
    if (end === null || end <= start || end >= next || to === from) return word
    const heard = soundEnd(samples, end, Math.min(next, end + LONGER), limit)
    return { ...word, timestamp: [start, Math.max(end, heard)] }
  })
}

/** Recognize speech with Whisper. Its own times show where a pass failed, so
 * they are corrected at the very end. */
export async function recognizeWhisper(
  samples: Float32Array,
  pause: number | undefined,
  decode: Decode,
  activity: Activity | undefined,
  model: keyof typeof SHIFT,
) {
  const result = await recognizeSpeech(samples, pause, decode, activity)
  return { ...result, chunks: correctTimes(result.chunks, audible(samples), model) }
}
