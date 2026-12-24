import type { Chunk } from './localAsrAudio'
import type { Decoded } from './recognize'
import { quietLimit, soundEnd } from './wordSound'

/** Reads the output of SenseVoice Small, a model that hears a whole passage
 * at once and names the most likely token for every 60 ms. It cannot repeat
 * itself in a loop, and each token carries its own time. */
const HZ = 16000
const FFT = 512
const FRAME = 400
const HOP = 160
const BINS = 80
/** Seven neighboring 10 ms frames are read together, every six frames. */
const STACK = 7
const STEP = 6
const SIZE = BINS * STACK
const SECONDS = (STEP * HOP) / HZ
/** The model names the language, mood, sound and number style first. */
const TAGS = 4

export type SenseMeta = { negMean: Float32Array; invStd: Float32Array }
export type SenseDecoded = Decoded & { chunks: Chunk[]; language?: string }

export const SENSE_LANGUAGES: Record<string, number> = { auto: 0, zh: 3, en: 4, yue: 7, ja: 11, ko: 12 }
/** Numbers as digits, with punctuation. */
export const WITH_PUNCTUATION = 14
/** Every word as it sounds. */
export const PLAIN = 15

/** The normalization values are stored as text at the end of the model. */
export function readMeta(model: Uint8Array): SenseMeta {
  const from = Math.max(0, model.length - 64 * 1024)
  const tail = model.subarray(from)
  function value(key: string) {
    // Field 1 is the key and field 2 its value, each with a length.
    const pattern = [10, key.length, ...new TextEncoder().encode(key), 18]
    for (let i = tail.length - pattern.length; i >= 0; i--) {
      if (!pattern.every((byte, j) => tail[i + j] === byte)) continue
      let at = i + pattern.length
      let length = 0
      for (let shift = 0; ; shift += 7) {
        const byte = tail[at++]
        length |= (byte & 127) << shift
        if (!(byte & 128)) break
      }
      const numbers = new TextDecoder()
        .decode(tail.subarray(at, at + length))
        .split(',')
        .map(Number)
      if (numbers.length === SIZE && numbers.every(Number.isFinite)) return Float32Array.from(numbers)
    }
    throw new Error('model')
  }
  return { negMean: value('neg_mean'), invStd: value('inv_stddev') }
}

export function readTokens(list: string) {
  const tokens: string[] = []
  for (const line of list.split('\n')) {
    const at = line.lastIndexOf(' ')
    if (at >= 0 && /^\d+$/.test(line.slice(at + 1))) tokens[Number(line.slice(at + 1))] = line.slice(0, at)
  }
  if (tokens.length < 2) throw new Error('model')
  return tokens
}

const mel = (hz: number) => 1127 * Math.log(1 + hz / 700)
/** Triangular filters from 20 Hz to 8 kHz, evenly spaced on the mel scale. */
const filters = (() => {
  const low = mel(20)
  const width = (mel(HZ / 2) - low) / (BINS + 1)
  return Array.from({ length: BINS }, (_, bin) => {
    const weights: [number, number][] = []
    for (let k = 0; k < FFT / 2; k++) {
      const x = (mel((k * HZ) / FFT) - low) / width - bin
      if (x > 0 && x < 2) weights.push([k, x <= 1 ? x : 2 - x])
    }
    return weights
  })
})()
const hamming = Float64Array.from(
  { length: FRAME },
  (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME - 1)),
)
const cosine = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT))
const sine = Float64Array.from({ length: FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT))
const reversed = Uint16Array.from({ length: FFT }, (_, i) => {
  let r = 0
  for (let bit = 1, x = i; bit < FFT; bit *= 2, x >>= 1) r = r * 2 + (x & 1)
  return r
})

function fft(re: Float64Array, im: Float64Array) {
  for (let size = 2; size <= FFT; size *= 2) {
    const half = size / 2
    const stride = FFT / size
    for (let i = 0; i < FFT; i += size)
      for (let j = 0; j < half; j++) {
        const a = i + j
        const b = a + half
        const wr = cosine[j * stride]
        const wi = sine[j * stride]
        const tr = re[b] * wr - im[b] * wi
        const ti = re[b] * wi + im[b] * wr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
      }
  }
}

/** The same features as in training: Kaldi log mel energies, stacked. */
export function features(samples: Float32Array, { negMean, invStd }: SenseMeta) {
  const count = samples.length < FRAME ? 0 : 1 + Math.floor((samples.length - FRAME) / HOP)
  const frames = Math.ceil(count / STEP)
  const energies = new Float32Array(count * BINS)
  const frame = new Float64Array(FRAME)
  const re = new Float64Array(FFT)
  const im = new Float64Array(FFT)
  for (let t = 0; t < count; t++) {
    let mean = 0
    for (let i = 0; i < FRAME; i++) mean += frame[i] = samples[t * HOP + i] * 32768
    mean /= FRAME
    for (let i = 0; i < FRAME; i++) frame[i] -= mean
    for (let i = FRAME - 1; i > 0; i--) frame[i] -= 0.97 * frame[i - 1]
    frame[0] *= 1 - 0.97
    im.fill(0)
    for (let i = 0; i < FFT; i++) {
      const from = reversed[i]
      re[i] = from < FRAME ? frame[from] * hamming[from] : 0
    }
    fft(re, im)
    filters.forEach((weights, bin) => {
      let energy = 0
      for (const [k, weight] of weights) energy += weight * (re[k] ** 2 + im[k] ** 2)
      energies[t * BINS + bin] = Math.log(Math.max(energy, 1.1920929e-7))
    })
  }
  const data = new Float32Array(frames * SIZE)
  for (let t = 0; t < frames; t++)
    for (let i = 0; i < SIZE; i++) {
      // Stacks are centered. The first and last frames repeat beyond the ends.
      const row = Math.min(count - 1, Math.max(0, t * STEP + Math.floor(i / BINS) - (STACK - 1) / 2))
      data[t * SIZE + i] = (energies[row * BINS + (i % BINS)] + negMean[i]) * invStd[i]
    }
  return { data, frames }
}

/** Below this share for the best token, about two in five words were wrong in
 * Mandarin meetings. See docs/evaluate-asr.md. */
const SURE = 0.8

/** A character lasts about this long if no sound says otherwise. */
const USUAL = 0.28
/** Longer sounds stay outside the word, so that missed voice can be found. */
const LONGEST = 0.6
/** One token can be as long as "manufacturer". This is time for each letter. */
const LETTER = 0.08

/** Where the sound of a token that starts at `from` ends. */
function voiceEnd(samples: Float32Array, from: number, limit: number, text: string) {
  const letters = text.match(/\p{Script=Latin}/gu)?.length ?? 0
  return soundEnd(samples, from + USUAL, from + Math.max(LONGEST, LETTER * letters), limit)
}

const letter = /[\p{Script=Latin}'’]/u
const hangul = /\p{Script=Hangul}/u
/** Not currency signs, which start a number. */
const PUNCTUATION = /^[\p{P}\p{Sm}\p{Sk}\p{So}]+$/u

/** What the model finds most likely in one step of 60 ms. `share` is how much of
 * the probability it has, blanks included. */
export type Frame = { id: number; share: number }
/** A word as the model heard it. `from`, `to` and `last` count steps. `last` is
 * where the last piece starts, `piece` its text. */
export type Heard = {
  text: string
  from: number
  to: number
  last: number
  piece: string
  share: number
  unsure?: true
}
/** The steps of a passage without its tags, and the words in them. */
export type Passage = { frames: Frame[]; words: Heard[]; language?: string }
/** Samples in one step. */
export const STEP_SAMPLES = HOP * STEP

/** The model leaves out the word boundary where a sentence starts. A pause or a
 * capital letter shows it. The pieces of one word follow each other closely. */
const separate = (word: Heard, text: string, from: number) =>
  from - word.to > 9 || (from - word.to > 3 && /^\p{Lu}/u.test(text) && /\p{Ll}$/u.test(word.text))

/** Turn the scores for every 60 ms into words. */
export function readPassage(scores: Float32Array, size: number, tokens: string[]): Passage {
  const frames: Frame[] = []
  const pieces: { text: string; from: number; to: number; share: number }[] = []
  const language = /^<\|([a-z]{2,3})\|>$/.exec(tokens[strongest(scores, size, 0)] ?? '')?.[1]
  let last = 0
  for (let t = TAGS; t < Math.floor(scores.length / size); t++) {
    const id = strongest(scores, size, t)
    let sum = 0
    for (let i = 0; i < size; i++) sum += Math.exp(scores[t * size + i] - scores[t * size + id])
    const share = 1 / sum
    const at = frames.push({ id, share }) - 1
    const text = tokens[id] ?? ''
    // The same token in a row is one sound. A blank between them makes two.
    const piece = pieces.at(-1)
    if (id && id === last) {
      if (piece) {
        piece.to = at
        piece.share = Math.max(piece.share, share)
      }
    } else if (id && !/^<.*>$/.test(text)) pieces.push({ text, from: at, to: at, share })
    last = id
  }

  const words: Heard[] = []
  let boundary = false
  for (const { text: raw, from, to, share } of pieces) {
    let text = raw.replace(/▁/g, ' ')
    // The model may write a word boundary on its own, before the next piece.
    if (!text.trim()) {
      boundary = true
      continue
    }
    if (boundary && !PUNCTUATION.test(text.trim())) {
      boundary = false
      if (!text.startsWith(' ')) text = ' ' + text
    }
    const starts = text.startsWith(' ')
    const word = words.at(-1)
    const end = word?.text.at(-1) ?? ''
    // The model may hear a full stop in plain noise.
    if (!word && PUNCTUATION.test(text.trim())) continue
    const joins =
      word &&
      ((PUNCTUATION.test(text) && !starts) ||
        (!starts && letter.test(text[0]) && letter.test(end) && !separate(word, text, from)) ||
        (!starts && hangul.test(text[0]) && hangul.test(end)) ||
        // 15% or 3.5, but not two numbers with a pause between them.
        (!starts &&
          /^\d/.test(text) &&
          /(\d[.,:]?|\p{Sc})$/u.test(word.text) &&
          (from - word.to - 1) * SECONDS < 0.4))
    if (word && joins) {
      word.text += text
      // The time of a mark says nothing about the sound of the word.
      if (!PUNCTUATION.test(text)) {
        word.to = to
        word.last = from
        word.piece = text
        word.share = Math.min(word.share, share)
      }
    } else words.push({ text, from, to, last: from, piece: text, share })
  }
  return { frames, words, language }
}

const start = (step: number) => Math.max(0, (step - 0.5) * SECONDS)
/** Where the sound of a word ends, in steps. `limit` is the level that counts as quiet. */
export const heardUntil = ({ to, last, piece }: Heard, samples: Float32Array, limit: number) =>
  Math.max(to + 0.5, voiceEnd(samples, start(last), limit, piece) / SECONDS)

/** Give the words their times in the audio. */
export function timedWords(words: Heard[], samples: Float32Array, language?: string): SenseDecoded {
  const limit = quietLimit(samples)
  const chunks = words.map((word, i): Chunk => {
    const { text, from, share, unsure } = word
    const next = i + 1 < words.length ? start(words[i + 1].from) : samples.length / HZ
    const end = heardUntil(word, samples, limit) * SECONDS
    return {
      text,
      timestamp: [start(from), Math.min(next, end)],
      ...(unsure || share < SURE ? { unsure: true } : {}),
    }
  })
  return {
    text: chunks.map((c) => c.text).join(''),
    chunks,
    language: chunks.length ? language : undefined,
  }
}

function strongest(scores: Float32Array, size: number, frame: number) {
  let best = 0
  for (let i = 1; i < size; i++) if (scores[frame * size + i] > scores[frame * size + best]) best = i
  return best
}
/** Marks between clauses depend on the sentence, which a cut changes. */
const SENTENCE = /^[\s,.!?;:，。！？；：、…]+$/u
const letters = (text: string) => [...text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')]

export type Expected = { ids: number[]; language?: string }

/** The model's own tokens for the kept words of a passage, matched by their
 * text. `found` is the share of kept letters that the model read the same. */
export function expectedTokens(
  scores: Float32Array,
  size: number,
  tokens: string[],
  words: { text: string; kept: boolean }[],
): Expected & { found: number } {
  const language = /^<\|([a-z]{2,3})\|>$/.exec(tokens[strongest(scores, size, 0)] ?? '')?.[1]
  // Only the first letter of a token carries its id. An apostrophe goes with the
  // letter before it, a separate word boundary with the one after it.
  const heard: { letter: string; ids: number[] }[] = []
  let ahead: number[] = []
  let last = 0
  for (let t = TAGS; t < scores.length / size; t++) {
    const id = strongest(scores, size, t)
    const text = tokens[id] ?? ''
    if (id && id !== last && !/^<.*>$/.test(text) && !SENTENCE.test(text)) {
      const spelled = letters(text)
      if (spelled.length) {
        spelled.forEach((letter, i) => heard.push({ letter, ids: i ? [] : [...ahead, id] }))
        ahead = []
      } else if (text.startsWith('▁') || ahead.length || !heard.length) ahead.push(id)
      else heard.at(-1)!.ids.push(id)
    }
    last = id
  }
  const wanted = words.flatMap(({ text, kept }) => letters(text).map((letter) => ({ letter, kept })))
  const rows = Array.from({ length: wanted.length + 1 }, (_, i) =>
    Array.from({ length: heard.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)),
  )
  const swap = (i: number, j: number) =>
    rows[i - 1][j - 1] + +(wanted[i - 1].letter !== heard[j - 1].letter)
  for (let i = 1; i <= wanted.length; i++)
    for (let j = 1; j <= heard.length; j++)
      rows[i][j] = Math.min(swap(i, j), rows[i - 1][j] + 1, rows[i][j - 1] + 1)
  const ids: number[] = []
  let same = 0
  for (let i = wanted.length, j = heard.length; i && j;) {
    if (rows[i][j] === swap(i, j)) {
      i--
      j--
      if (!wanted[i].kept) continue
      if (wanted[i].letter === heard[j].letter) same++
      ids.unshift(...heard[j].ids)
    } else if (rows[i][j] === rows[i - 1][j] + 1) i--
    else j--
  }
  return { ids, language, found: same / Math.max(1, wanted.filter((w) => w.kept).length) }
}

/** How much less likely these tokens are than the best reading of the sound,
 * as a difference of log probabilities. Zero if they are the best reading. */
export function pathLoss(scores: Float32Array, size: number, ids: number[]) {
  const add = (a: number, b: number) => {
    const most = Math.max(a, b)
    return most === -Infinity ? most : most + Math.log1p(Math.exp(-Math.abs(a - b)))
  }
  // Blanks may stand before, between and after the tokens.
  const states = 2 * ids.length + 1
  const token = (s: number) => (s % 2 ? ids[(s - 1) / 2] : 0)
  let paths = new Float64Array(states).fill(-Infinity)
  paths[0] = 0
  let best = 0
  for (let t = TAGS; t < scores.length / size; t++) {
    const row = scores.subarray(t * size, (t + 1) * size)
    const top = row[strongest(row, size, 0)]
    let sum = 0
    for (let i = 0; i < size; i++) sum += Math.exp(row[i] - top)
    const total = top + Math.log(sum)
    best += top - total
    paths = paths.map((_, s) => {
      let p = add(paths[s], s ? paths[s - 1] : -Infinity)
      // The same token twice needs a blank between the two.
      if (s > 1 && s % 2 && token(s) !== token(s - 2)) p = add(p, paths[s - 2])
      return p + row[token(s)] - total
    })
  }
  const loss = best - add(paths[states - 1], states > 1 ? paths[states - 2] : -Infinity)
  return Math.max(0, loss)
}
