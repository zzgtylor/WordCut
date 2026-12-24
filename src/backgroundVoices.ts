import { cutDetails, mediaStart } from './cutRanges'
import { lastBefore, type Arrangement, type Token } from './edl'
import { sequenceLength, timed } from './sequence'
import type { AudioSource } from './source'
import { speechPassages, type Passage } from './speakers'
import { likeness, spread, voiceClip, type Embed, type VoicePrint } from './voicePrints'

/** `quieter` is in decibels, compared with the clearly audible speech. */
export type QuietPassage = Passage & { quieter: number }

// Chosen on mixed LibriSpeech scenes and AISHELL-4 meetings. See docs/evaluate-asr.md.
const QUIETER = 8
/** Speech this close to the usual volume shows who really talks here. */
const NEAR = 6
/** Shorter passages say too little about a voice to judge it on their own. */
const ENOUGH = 1
/** Quiet passages this close to each other are probably one voice. */
const TOGETHER = 3
/** Below this similarity to every main voice, somebody else is talking. */
const STRANGER = 0.4
/** More passages do not describe the main voices any better. */
const MOST = 200

type Heard = {
  passage: Passage
  seconds: number
  /** Decibels above the usual volume of the same recording. */
  level: number
  asset: number
}

/** The volume of each passage, without its short gaps. Leaves out silence. */
function volumes({ tokens, sequence }: Arrangement, peaks: Float32Array): Heard[] {
  const spans = timed(sequence)
  const rate = peaks.length / sequenceLength(sequence)
  const heard = speechPassages(tokens).flatMap((passage) => {
    const from = Math.floor(passage.start * rate)
    const levels = peaks.slice(from, Math.max(from + 1, Math.ceil(passage.end * rate))).sort()
    const level = levels[Math.floor(levels.length * 0.8)] ?? 0
    if (!(level > 0)) return []
    const middle = (passage.start + passage.end) / 2
    const { asset } =
      spans[
        Math.max(
          0,
          lastBefore(spans, (s) => s.offset <= middle),
        )
      ]
    return [{ passage, seconds: passage.end - passage.start, level: 20 * Math.log10(level), asset }]
  })
  // Louder than most of the speech, but not its loudest moment. A background
  // that talks for half of the recording cannot pull this down. Every recording
  // has its own volume, and perhaps another person.
  const usual = new Map<number, number>()
  for (const asset of new Set(heard.map((v) => v.asset))) {
    const own = heard.filter((v) => v.asset === asset).sort((a, b) => b.level - a.level)
    let left = own.reduce((sum, v) => sum + v.seconds, 0) / 4
    usual.set(asset, own.find((v) => (left -= v.seconds) <= 0)?.level ?? 0)
  }
  return heard.map((v) => ({ ...v, level: v.level - usual.get(v.asset)! }))
}

type Run = { passage: QuietPassage; seconds: number }[]

function split(doc: Arrangement, peaks: Float32Array) {
  const heard = volumes(doc, peaks)
  // A hum or a single word can look like anybody. Judge it with its neighbors.
  const runs: Run[] = []
  let last: Heard | undefined
  for (const v of heard) {
    const { passage, seconds, level, asset } = v
    if (level <= -QUIETER) {
      if (!last || last.asset !== asset || passage.start - last.passage.end >= TOGETHER) runs.push([])
      runs.at(-1)!.push({ passage: { ...passage, quieter: -level }, seconds })
      last = v
    } else last = undefined
  }
  return {
    clear: heard.filter((v) => v.level >= -NEAR),
    runs: runs.filter((run) => run.reduce((sum, v) => sum + v.seconds, 0) >= ENOUGH),
  }
}

/** Passages that are much quieter than the rest. They may be a background voice. */
export function quietPassages(doc: Arrangement, peaks: Float32Array) {
  return split(doc, peaks).runs.flatMap((run) => run.map((v) => v.passage))
}

/** Much quieter passages in a voice that never speaks at the usual volume.
 * Needs the whole overview of the source. */
export async function findBackground(
  source: AudioSource,
  doc: Arrangement,
  embed: Embed,
  signal?: AbortSignal,
  progress?: (ratio: number) => void,
): Promise<QuietPassage[]> {
  signal?.throwIfAborted()
  const { clear, runs } = split(doc, source.peaks)
  if (!runs.length) return []
  const long = clear.filter((v) => v.seconds >= ENOUGH)
  const known = spread(long.length ? long : clear, MOST)
  const work = known.length + runs.reduce((sum, run) => sum + run.length, 0)
  let done = 0
  async function print({ start, end }: Passage) {
    const vector = await embed(await voiceClip(source, start, end, signal))
    signal?.throwIfAborted()
    progress?.(++done / work)
    return vector
  }
  const prints: VoicePrint[] = []
  for (const { passage, seconds } of known)
    prints.push({ vector: await print(passage), weight: Math.min(4, seconds) })
  const similarity = likeness(prints)
  const found: QuietPassage[] = []
  for (const run of runs) {
    const scores: number[] = []
    for (const { passage } of run) scores.push(similarity(await print(passage)))
    const stranger = run.map((v, i) => v.seconds >= ENOUGH && scores[i] < STRANGER)
    const seconds = run.reduce((sum, v) => sum + v.seconds, 0)
    const average = run.reduce((sum, v, i) => sum + scores[i] * v.seconds, 0) / seconds
    const company = stranger.includes(true) || average < STRANGER
    run.forEach((v, i) => {
      if (stranger[i] || (v.seconds < ENOUGH && company)) found.push(v.passage)
    })
  }
  return found
}

/** Without the handle on one side of a token. */
function settled({ trim, ...token }: Token, side: 'left' | 'right'): Token {
  const rest = trim && { ...trim, [side]: 0 }
  return rest && (rest.left || rest.right) ? { ...token, trim: rest } : token
}

/** Take words out of the transcript and the captions. Their sound stays, and so
 * does every cut. Only if somebody pulled the handles of two cuts far towards
 * each other can one of them give way by a few hundredths of a second. */
export function hideWords(doc: Arrangement, passages: readonly Passage[]): Arrangement {
  if (!passages.length) return doc
  const duration = sequenceLength(doc.sequence)
  const tokens = doc.tokens.slice()
  for (const { first, last } of [...passages].sort((a, b) => b.first - a.first)) {
    const { speaker, breakBefore } = tokens[first]
    let { start, leadIn } = tokens[first]
    let { end } = tokens[last]
    // The edges of a cut depend on the words next to it. Without them the
    // sound has to begin and end just where the neighboring cuts are now.
    const cuts = cutDetails(tokens, duration)
    const before = cuts.find((cut) => cut.last === first - 1)
    const after = cuts.find((cut) => cut.first === last + 1)
    let moved = false
    if (before && tokens[first - 1].deleted) {
      moved = before.right > 0
      const edge = moved ? before.end : before.nominalEnd
      const previous = tokens[first - 1]
      if (Math.abs(edge - mediaStart(tokens[first])) > 1e-7 && edge > previous.start + 1e-3) {
        start = edge
        leadIn = undefined
        tokens[first - 1] = { ...previous, end: Math.min(previous.end, edge) }
      }
      if (moved) tokens[first - 1] = settled(tokens[first - 1], 'right')
    }
    if (after && after.left < 0) {
      // Two handles share the room between them. If one has become an edge, so must the other.
      const next = settled(tokens[last + 1], 'left')
      if (next.deleted) {
        end = Math.min(end, after.start)
        if (moved) tokens[last + 1] = { ...next, leadIn: next.start - after.start }
      } else if (moved) {
        // What a shortened pause keeps before its cut belongs to this sound now.
        end = after.start
        const { trim, keep: _keep, keepSide: _side, ...gap } = next
        const keep = Math.max(0, gap.end - after.nominalEnd)
        const some = keep > 1e-7
        tokens[last + 1] = {
          ...gap,
          start: end,
          ...(some ? { keep, keepSide: 'end' } : { deleted: true }),
          ...(trim ? { trim: { ...trim, keep: some ? keep : 0 } } : {}),
        }
      }
    }
    tokens.splice(first, last - first + 1, {
      kind: 'pause',
      text: '',
      speaker,
      start,
      end,
      deleted: false,
      // Somebody can still be heard here, so no pause edit may remove it unheard.
      audible: true,
      ...(breakBefore ? { breakBefore } : {}),
      ...(leadIn ? { leadIn } : {}),
    })
  }
  return { ...doc, tokens }
}
