import {
  heardUntil,
  STEP_SAMPLES,
  timedWords,
  type Frame,
  type Heard,
  type Passage,
  type SenseDecoded,
} from './senseVoice'
import { quietLimit } from './wordSound'

/** SenseVoice picks one language for a passage. In Mandarin with some English it
 * spells English words badly, and told to hear English it loses the Chinese. So
 * phrases that contain English are read a second time in English, and only the
 * unclear words are replaced. Chinese without English is read once. All times
 * are in steps. See docs/evaluate-asr.md. */

/** Reads a passage in the given language, or in the one the model hears. */
export type Hear = (samples: Float32Array, language: string) => Promise<Passage>

/** A pause between two phrases. In a long passage the second reading is poor. */
const PAUSE = 8
/** Sound before and after the words of a phrase. */
const BEFORE = 5
const AFTER = 9
/** A character this clear is never replaced by an English word. */
const CLEAR = 0.6
/** How much clearer the second reading must be. */
const CLEARER = 0.5
/** Both readings place the same word within this distance. */
const NEAR = 3
/** An English word covers unclear words that start this long before or after it. */
const EARLIER = 2
const LATER = 3
/** A word and the marks after it. An apostrophe, the # of C# and the last point
 * of U.S. belong to the word. */
function marks(text: string) {
  const [, word, after] = /^(.*?(?:\.\p{L}\.)?)([,.!?;:，。！？；：、…]*)$/su.exec(text)!
  return { word, after }
}

const latin = (word: Heard) => /\p{Script=Latin}/u.test(word.text)
const spelling = (word: Heard) => word.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const same = (a: Heard, b: Heard) =>
  spelling(a) === spelling(b) && a.from <= b.to + NEAR && b.from <= a.to + NEAR

export async function readMixed(
  samples: Float32Array,
  language: string,
  hear: Hear,
): Promise<SenseDecoded> {
  const first = await hear(samples, language)
  const { frames, words } = first
  const mixed =
    ['auto', 'zh'].includes(language) &&
    ['zh', 'en'].includes(first.language ?? '') &&
    words.some((w) => /\p{Script=Han}/u.test(w.text))
  if (!mixed) return timedWords(words, samples, first.language)

  const phrases: Heard[][] = []
  for (const word of words) {
    const phrase = phrases.at(-1)
    if (phrase && word.from - phrase.at(-1)!.to <= PAUSE) phrase.push(word)
    else phrases.push([word])
  }
  const limit = quietLimit(samples)
  const out: Heard[] = []
  for (const [i, phrase] of phrases.entries()) {
    if (!phrase.some(latin)) {
      out.push(...phrase)
      continue
    }
    const start = phrase[0].from
    const end = phrase.at(-1)!.to
    const before = i ? Math.ceil((phrases[i - 1].at(-1)!.to + start) / 2) : 0
    const after = phrases[i + 1] ? Math.floor((end + phrases[i + 1][0].from) / 2) : frames.length
    const from = Math.max(before, start - BEFORE)
    // A long word can be a single piece, so its sound may go on for longer.
    const sound = Math.ceil(heardUntil(phrase.at(-1)!, samples, limit)) + 1
    const to = Math.min(after, Math.max(end + AFTER, sound))
    // The first reading is complete. Losing it to a failed second one helps nobody.
    const english = await hear(samples.subarray(from * STEP_SAMPLES, to * STEP_SAMPLES), 'en').catch(
      () => undefined,
    )
    if (!english) {
      out.push(...phrase)
      continue
    }
    const moved = english.words.map((w) => ({
      ...w,
      from: w.from + from,
      to: w.to + from,
      last: w.last + from,
    }))
    out.push(
      ...replaceUnclear(
        phrase,
        moved,
        frames.slice(from, from + english.frames.length),
        english.frames,
        from,
      ),
    )
  }
  return timedWords(out, samples, first.language)
}

/** The longest list of words that both readings have in common. */
function shared(a: Heard[], b: Heard[]) {
  const length = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      length[i][j] = same(a[i], b[j])
        ? length[i + 1][j + 1] + 1
        : Math.max(length[i + 1][j], length[i][j + 1])
  const found = new Set<Heard>()
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (same(a[i], b[j])) {
      found.add(a[i++])
      found.add(b[j++])
    } else if (length[i + 1][j] >= length[i][j + 1]) i++
    else j++
  }
  return found
}

/** `was` and `now` are the steps of both readings from the step `origin` on. */
function replaceUnclear(words: Heard[], english: Heard[], was: Frame[], now: Frame[], origin: number) {
  const both = shared(words, english)
  const stays = (w: Heard) => both.has(w) || (!latin(w) && w.share >= CLEAR)
  const fixed = words.filter(stays)
  const unclear = words.filter((w) => !stays(w))
  const groups: { now: Heard[]; was: Heard[] }[] = []
  for (const word of english) {
    if (!latin(word) || both.has(word)) continue
    if (fixed.some((w) => w.from <= word.to && w.to >= word.from)) continue
    // Timing tolerance must not reach past a word we are keeping.
    let start = word.from - EARLIER
    let end = word.to + LATER
    for (const kept of fixed) {
      if (kept.to < word.from) start = Math.max(start, kept.to + 1)
      if (kept.from > word.to) end = Math.min(end, kept.from - 1)
    }
    const covered = unclear.filter((w) => w.from <= end && w.to >= start)
    const group = groups.at(-1)
    if (group && covered.some((w) => group.was.includes(w))) {
      group.now.push(word)
      group.was.push(...covered.filter((w) => !group.was.includes(w)))
    } else groups.push({ now: [word], was: covered })
  }
  /** Grows with every step in which the model was not sure. */
  const doubt = (frames: Frame[], from: number, to: number) =>
    frames.slice(from - origin, to + 1 - origin).reduce((sum, f) => sum - Math.log(f.share), 0)
  let out = words
  for (const group of groups) {
    // Told to hear English, the model finds some in Chinese as well.
    if (group.was.length && !group.was.some(latin)) continue
    const all = [...group.now, ...group.was]
    const from = Math.max(origin, Math.min(...all.map((w) => w.from)))
    const to = Math.max(...all.map((w) => w.to))
    if (doubt(was, from, to) - doubt(now, from, to) <= CLEARER) continue
    const { after } = marks(group.was.at(-1)?.text ?? '')
    const added = group.now.map((word, i): Heard => {
      // The marks of the first reading know the whole sentence.
      let text = marks(word.text).word
      if (i === group.now.length - 1) text += after
      // The first word of every reading gets a capital letter.
      if (word === english[0] && /^\s*\p{Ll}/u.test(group.was[0]?.text ?? ''))
        text = text.replace(/^\s*\p{Lu}(?=\p{Ll})/u, (x) => x.toLowerCase())
      // The two readings differ, so somebody should look at the word.
      return { ...word, text, unsure: true }
    })
    out = out.filter((w) => !group.was.includes(w)).concat(added)
  }
  return out.sort((a, b) => a.from - b.from)
}
