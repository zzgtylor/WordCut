import type { Arrangement, Token } from './edl'
import { oneSpan } from './acoustics'
import type { Suggestions } from './cutReview'
import { createMixer } from './mix'
import { readMono, whisperSamples } from './localAsrAudio'
import type { Expected } from './senseVoice'
import { sequenceLength } from './sequence'
import type { AudioSource } from './source'
import { cutDetails } from './trim'

/** A speech model that tells how clearly it hears some words. Samples are
 * mono at 16 kHz. */
export type Listener = {
  /** Its own reading of the kept words, taken from the uncut recording. */
  expect(
    samples: Float32Array,
    words: { text: string; kept: boolean }[],
  ): Promise<Expected & { found: number }>
  /** Zero if it hears just the expected words. Damaged or left-over sounds add to it. */
  loss(samples: Float32Array, expected: Expected): Promise<number>
}

/** Seconds of kept speech to hear on each side of a cut. */
const REACH = 2.2
/** Of a long cut, only this much removed sound is read next to each edge. */
const SPILL = 1.5
/** A transcript the model reads this differently cannot be judged by it. */
const READABLE = 0.6
/** Suggest other edges only for a gain of this much. Of smaller gains, a second
 * model confirmed only about half. See docs/evaluate-asr.md. */
const GAIN = 2
/** While searching, a smaller difference counts as equal. */
const EQUAL = 0.3
/** The words are as clear as they can be. */
const CLEAR = 0.5
const FAR = [-40, 40, -80, 80]
const NEAR = 20

type Edges = { left: number; right: number }

/** Compare a few places for both edges, in milliseconds. Undefined if the
 * present ones are fine or nothing is clearly better. */
async function clearest(score: (edges: Edges) => Promise<number>, allowed: (edges: Edges) => boolean) {
  const start = { left: 0, right: 0 }
  const present = await score(start)
  // Nothing can be better by enough.
  if (present < GAIN) return
  let best = start
  let loss = present
  async function attempt(edges: Edges) {
    if (!allowed(edges)) return
    const next = await score(edges)
    if (next >= loss - EQUAL) return
    best = edges
    loss = next
  }
  // More than 40 ms of a removed word is likely to be heard as a remnant.
  for (const left of FAR.slice(0, 3)) await attempt({ left, right: 0 })
  const { left } = best
  for (const right of FAR) await attempt({ left, right })
  if (loss > CLEAR) {
    const { left, right } = best
    for (const step of [-NEAR, NEAR]) await attempt({ left: left + step, right })
    for (const step of [-NEAR, NEAR]) await attempt({ left, right: right + step })
  }
  return present - loss >= GAIN ? best : undefined
}

/** Tokens whose edges somebody chose, or where two recordings meet. */
const fixed = (t: Token) => !!(t.waveCut || t.trim || t.breakBefore || t.leadIn || t.mediaOnly)

/** Hear the words around every cut as they are played and exported, and
 * suggest other edges where a word is damaged or a removed one remains. */
export async function listenToCuts(
  doc: Arrangement,
  source: AudioSource,
  listener: Listener,
  signal: AbortSignal,
  progress: (done: number) => void,
) {
  const { tokens } = doc
  const duration = sequenceLength(doc.sequence)
  const cuts = cutDetails(tokens, duration)
  const suggestions: Suggestions = new Map()
  const prepare = async (data: Float32Array) => {
    signal.throwIfAborted()
    return whisperSamples(data, source.sampleRate)
  }

  async function suggest(index: number) {
    const { first, last, nominalStart, nominalEnd, minIn, maxOut, span } = cuts[index]
    // A shortened gap has no words at its edges.
    if (first === last && !tokens[first].deleted) return
    if (tokens.slice(first, last + 1).some(fixed) || (tokens[last + 1] && fixed(tokens[last + 1]))) return
    if (!oneSpan(doc, Math.max(0, nominalStart - 0.025), Math.min(duration, nominalEnd + 0.025))) return
    // Other cuts are not part of this one. Hear only what lies between them.
    // The same goes for speech without words, which the model would still hear.
    const wordless = (t: Token) => !!t.audible && !t.deleted
    const previous = cuts[index - 1]
    const from = Math.max(previous?.end ?? 0, tokens.slice(0, first).filter(wordless).at(-1)?.end ?? 0)
    const to = Math.min(
      cuts[index + 1]?.start ?? duration,
      tokens.slice(last + 1).find(wordless)?.start ?? duration,
    )
    // A word that is far away or takes too long cannot be read.
    const near = (t: Token) => t.start >= nominalStart - 2 * REACH && t.end <= nominalEnd + 2 * REACH
    const spoken = (list: Token[]) => list.filter((t) => t.kind === 'word' && !t.mediaOnly)
    const before = spoken(tokens.slice(0, first)).filter((t) => t.start >= from - 1e-7)
    const after = spoken(tokens.slice(last + 1)).filter((t) => t.end <= to + 1e-7)
    const opening = before.find((t) => t.start >= nominalStart - REACH) ?? before.slice(-1).find(near)
    const closing = after.filter((t) => t.end <= nominalEnd + REACH).at(-1) ?? after.slice(0, 1).find(near)
    if (!opening && !closing) return
    if (!opening && before.length && before.at(-1)!.end > nominalStart - 0.5) return
    if (!closing && after.length && after[0].start < nominalEnd + 0.5) return
    const start = Math.max(from, opening ? opening.start - 0.03 : nominalStart - 0.5)
    const end = Math.min(to, closing ? closing.end : nominalEnd + 0.5)

    const parts =
      nominalEnd - nominalStart <= 2 * SPILL + 1
        ? [[start, end]]
        : [
            [start, nominalStart + SPILL],
            [nominalEnd - SPILL, end],
          ]
    const expected: Expected = { ids: [] }
    for (const [a, b] of parts) {
      const words = spoken(tokens)
        .filter((t) => t.start >= a - 1e-7 && t.end <= b + 1e-7)
        .map((t) => ({ text: t.text, kept: !t.deleted }))
      if (!words.some((w) => w.kept)) continue
      const samples = await prepare(await readMono(source, { start: a, end: b, from: a, to: b }, signal))
      const { ids, language, found } = await listener.expect(samples, words)
      if (found < READABLE) return
      expected.ids.push(...ids)
      expected.language ??= language
    }
    if (!expected.ids.length) return
    // The word between two cuts must bear both suggestions.
    const shift = suggestions.get(index - 1)?.right ?? 0
    const opens = shift > 0 ? Math.max(start, previous.nominalEnd + shift / 1000) : start

    return clearest(
      async ({ left, right }) => {
        const clips = [
          { start: opens, end: nominalStart + left / 1000 },
          { start: nominalEnd + right / 1000, end },
        ].filter((clip) => clip.end > clip.start)
        const mixer = createMixer(source, clips)
        const channels = await mixer.read(0, mixer.length, signal)
        const mono = new Float32Array(mixer.length)
        for (const data of channels) data.forEach((v, i) => (mono[i] += v / channels.length))
        return listener.loss(await prepare(mono), expected)
      },
      ({ left, right }) =>
        (left === 0 || !!opening) &&
        (right === 0 || !!closing) &&
        left >= minIn &&
        right <= maxOut &&
        // Something must remain of the cut, and of the speech around it.
        left - right <= span - 40 &&
        left <= span &&
        right >= -span &&
        nominalStart + left / 1000 - opens >= (opening ? 0.1 : 0) &&
        end - nominalEnd - right / 1000 >= (closing ? 0.1 : 0),
    )
  }

  for (const index of cuts.keys()) {
    signal.throwIfAborted()
    const edges = await suggest(index)
    signal.throwIfAborted()
    if (edges) suggestions.set(index, edges)
    progress(index + 1)
  }
  return suggestions
}
