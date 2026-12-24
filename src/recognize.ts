import { activeTail, decodingLoop, quietSplit, type Chunk } from './localAsrAudio'

const HZ = 16000
export type Decoded = { text: string; chunks?: Chunk[] }
export type Decode = (samples: Float32Array) => Promise<Decoded>
/** How likely each 32 ms contains speech, from 0 to 1. */
export type Activity = (samples: Float32Array) => Promise<Float32Array>
export const ACTIVITY_SAMPLES = 512
/** Start and end in seconds. */
export type Span = [number, number]
/** `unread` lists voice without reliable words. Its audio is kept and the
 * editor marks the gap. `skipped` means the decoder itself produced nonsense,
 * so another runtime may do better. */
export type Recognized = { chunks: Chunk[]; unread: Span[]; skipped: boolean }

// A distant microphone can leave speech below the activity threshold, so a
// missed passage looks like silence. Raise only quiet speech, not a noise floor.
export function audible(samples: Float32Array) {
  const levels: number[] = []
  for (let i = 0; i + 800 <= samples.length; i += 800) {
    let energy = 0
    for (let j = i; j < i + 800; j++) energy += samples[j] ** 2
    levels.push(Math.sqrt(energy / 800))
  }
  levels.sort((a, b) => a - b)
  const level = levels[Math.floor(levels.length * 0.9)] ?? 0
  // Speech rises and falls. A steady fan or hiss would only invite made-up words.
  const steady = level < 2 * (levels[Math.floor(levels.length * 0.1)] ?? 0)
  if (steady || level < 0.002 || level > 0.05) return samples
  // Half a second of louder speech, breaks not counted, limits the gain. A
  // brief knock does not.
  const loud = levels.at(-10) ?? level
  const gain = Math.min(20, 0.1 / level, 0.3 / loud)
  if (gain <= 1) return samples
  // Limit a knock on the table without lowering the voice around it.
  return samples.map((x) => Math.max(-1, Math.min(1, x * gain)))
}

const shift = (chunks: Chunk[], by: number, until = Infinity): Chunk[] =>
  chunks.map(({ timestamp: [a, b], ...chunk }) => ({
    ...chunk,
    timestamp: [a + by, b === null ? null : Math.min(until, b + by)],
  }))
const endOf = (chunks: Chunk[], until: number) =>
  Math.min(
    until,
    chunks.reduce((end, { timestamp: [a, b] }) => Math.max(end, b ?? a), 0),
  )

/** A stretch of voice to read again. `word` is set if it starts with a word
 * that seems stretched over it: that word is then read again as well. */
type Missed = { from: number; to: number; at: number; word?: Chunk }

/** Finds voice in a stretch, in seconds. A detector also hears it in noise.
 * Without one, the volume has to do. */
function voiceMeter(samples: Float32Array, activity?: Float32Array) {
  if (activity) {
    const step = ACTIVITY_SAMPLES / HZ
    return (from: number, to: number) =>
      activity.slice(Math.ceil(from / step), Math.floor(to / step)).filter((x) => x > 0.5).length * step
  }
  const levels: number[] = []
  for (let i = 0; i + 320 <= samples.length; i += 320) {
    let energy = 0
    for (let j = i; j < i + 320; j++) energy += samples[j] ** 2
    levels.push(Math.sqrt(energy / 320))
  }
  // A noisy room is louder than the usual limit of -40 dBFS all the time.
  const floor = [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 10)] ?? 0
  const limit = Math.max(0.01, 2 * floor)
  return (from: number, to: number) =>
    levels.slice(Math.ceil(from * 50), Math.floor(to * 50)).filter((x) => x > limit).length / 50
}

/** Shortest gap, and the voice needed in it. Reading less than 3 s again
 * mostly invents words, but a detector can still mark it for listening. */
const READ = { gap: 3, voice: 1.2 }
const MARK = { gap: 1, voice: 0.6 }

/** Stretches with voice but no words, or with one word far too long for it. */
function missed(
  chunks: Chunk[],
  seconds: number,
  voiced: (from: number, to: number) => number,
  least: typeof READ,
) {
  const spans: Missed[] = []
  let end = 0
  chunks.forEach((word, i) => {
    const [from, b] = word.timestamp
    const next = chunks[i + 1]?.timestamp[0] ?? seconds
    // Do not count the edge of the word before.
    if (from - end >= least.gap && voiced(end + 0.25, from) >= least.voice)
      spans.push({ from: end, to: from, at: i })
    const until = Math.min(b ?? from, next)
    // Whisper often adds a pause to a word. Much voice in there means that it
    // left out others. The word itself may be anywhere in that stretch.
    if (until - from >= 4.5 && voiced(from, next) >= 2) {
      spans.push({ from, to: next, at: i, word })
      end = Math.max(end, next)
    } else end = Math.max(end, until)
  })
  return spans
}

const letters = (chunks: Chunk[]) =>
  chunks
    .map((c) => c.text)
    .join('')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')

/** Whether one word, or several in a row, spell the given word. */
function contains(chunks: Chunk[], word: Chunk) {
  const want = letters([word])
  return (
    want !== '' &&
    chunks.some((_, i) => {
      let text = ''
      for (let j = i; j < chunks.length && text.length < want.length; j++) text += letters([chunks[j]])
      return text === want
    })
  )
}

export async function recognizeWindow(
  samples: Float32Array,
  pause: number | undefined,
  decode: Decode,
  activity?: Float32Array,
): Promise<Recognized> {
  const seconds = samples.length / HZ
  const voiced = voiceMeter(samples, activity)
  const usable = (s: Float32Array) => s.length >= 1600 && s.some((x) => Math.abs(x) > 0.0001)
  /** `cut` means that some words had no place inside the audio. */
  async function read(s: Float32Array): Promise<{ chunks: Chunk[]; cut: boolean } | null> {
    if (!usable(s)) return { chunks: [], cut: false }
    const { text, chunks = [] } = await decode(s)
    if (decodingLoop(text) || (!chunks.length && text.trim())) return null
    // Timing can collapse to a point after the audio, which would drop the words.
    const inside = chunks.filter((c) => c.timestamp[0] * HZ < s.length)
    if (inside.length * 2 < chunks.length) return null
    const cut = chunks.some((c) => c.timestamp[0] * HZ >= s.length && /[\p{L}\p{N}]/u.test(c.text))
    return { chunks: inside, cut }
  }
  const first = await read(samples)
  if (first && !first.cut && !activeTail(samples, first.chunks)) return fill(first.chunks)

  const split = quietSplit(samples, pause)
  const middle = split / HZ
  const left = await read(samples.subarray(0, split))
  const right = await read(samples.subarray(split))
  const halves = shift(left?.chunks ?? [], 0, middle).concat(shift(right?.chunks ?? [], middle))
  const complete = left && right && !left.cut && !right.cut
  // Two clean halves replace the first pass unless they found nothing new. If
  // it was read again for its timing alone, they must not lose words either.
  const lost = first?.cut && halves.length < first.chunks.length
  const same = first && halves.length <= first.chunks.length && activeTail(samples, halves)
  if (first && (!complete || lost || same)) return fill(first.chunks, first.cut, [], !left || !right)
  if (!left && !right) return { chunks: [], unread: [[0, seconds]], skipped: true }
  const unread: Span[] = []
  if (!left) unread.push([0, middle])
  else if (left.cut) unread.push([endOf(left.chunks, middle), middle])
  if (!right) unread.push([middle, seconds])
  else if (right.cut) unread.push([middle + endOf(right.chunks, seconds - middle), seconds])
  return fill(halves, false, unread, !left || !right)

  async function fill(
    chunks: Chunk[],
    cut = false,
    unread: Span[] = [],
    skipped = false,
  ): Promise<Recognized> {
    const out = chunks.slice()
    // The halves already tried most of this gap.
    const known = (from: number, to: number) =>
      unread.some(([a, b]) => Math.min(b, to) - Math.max(a, from) >= (to - from) / 2)
    for (const { from, to, at, word } of missed(chunks, seconds, voiced, READ).reverse()) {
      if (known(from, to)) continue
      const result = await read(samples.subarray(Math.round(from * HZ), Math.round(to * HZ)))
      skipped ||= !result
      if (result?.cut) unread.push([from, to])
      let found = shift(result?.chunks ?? [], from, to)
      // [water running], (music), ♪
      if (/^\s*[[(（【♪*]/.test(found.map((c) => c.text).join(''))) continue
      if (word) {
        // Without the word itself, nobody knows which reading is right.
        if (!contains(found, word)) continue
      } else {
        // The edges of the words around the gap can be heard once more.
        const same = (a?: Chunk, b?: Chunk) => a && b && letters([a]) === letters([b])
        if (same(found[0], out[at - 1]) && found[0].timestamp[0] - from < 0.5) found = found.slice(1)
        const last = found.at(-1)
        if (same(last, out[at]) && to - (last!.timestamp[1] ?? to) < 0.5) found = found.slice(0, -1)
      }
      out.splice(at, word ? 1 : 0, ...found)
    }
    for (const { from, to } of missed(out, seconds, voiced, activity ? MARK : READ))
      if (!known(from, to)) unread.push([from, to])
    const end = endOf(out, seconds)
    const tail = activity
      ? seconds - end >= MARK.gap && voiced(end + 0.25, seconds) >= MARK.voice
      : activeTail(samples, out)
    if ((cut || tail) && !unread.some(([, b]) => b >= seconds - 0.01)) unread.push([end, seconds])
    return { chunks: out, unread: unread.sort((a, b) => a[0] - b[0]), skipped }
  }
}

const total = (spans: Span[]) => spans.reduce((sum, [a, b]) => sum + b - a, 0)

/** Raising the volume helps most quiet recordings but can upset the decoder.
 * If part of one stays unreadable, give the original volume a chance. */
export async function recognizeSpeech(
  samples: Float32Array,
  pause: number | undefined,
  decode: Decode,
  detect?: Activity,
) {
  const raised = audible(samples)
  // Only the marks are less complete without the detector.
  const activity = await detect?.(raised).catch(() => undefined)
  const result = await recognizeWindow(raised, pause, decode, activity)
  if (raised === samples || !result.unread.length) return result
  // Look for voice in the raised audio both times. The original may be too
  // quiet for the check, which would make a poorer reading look complete.
  const plain = await recognizeWindow(
    raised,
    pause,
    (s) => {
      const from = (s.byteOffset - raised.byteOffset) / s.BYTES_PER_ELEMENT
      return decode(samples.subarray(from, from + s.length))
    },
    activity,
  )
  const better = !plain.unread.length || total(plain.unread) < total(result.unread)
  return plain.chunks.length && better ? plain : result
}
