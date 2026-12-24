import test from 'node:test'
import assert from 'node:assert/strict'
import * as background from '../src/backgroundVoices'
import { hideWords } from '../src/backgroundVoices'
import { buildPlan, edit, initial, tokenize, type Arrangement, type Token } from '../src/edl'
import { cutDetails, tuneCut } from '../src/trim'
import { fromTrack, sequenceLength, validateArrangement } from '../src/sequence'
import type { AudioSource } from '../src/source'

type Line = { voice: number; db: number; text?: string }
const RATE = 16000
/** One line every two seconds, 1.5 s long. The pitch stands for the voice. */
function recording(lines: Line[]) {
  const duration = lines.length * 2
  const at = (i: number) => {
    const t = i / RATE
    const line = lines[Math.floor(t / 2)]
    if (!line || t % 2 >= 1.5) return 0
    return 0.4 * 10 ** (line.db / 20) * Math.sin(2 * Math.PI * (200 + 100 * line.voice) * t)
  }
  const peaks = new Float32Array(duration * 200)
  for (let i = 0; i < duration * RATE; i++) {
    const bin = Math.floor((i * 200) / RATE)
    peaks[bin] = Math.max(peaks[bin], Math.abs(at(i)))
  }
  const source: AudioSource = {
    sampleRate: RATE,
    numberOfChannels: 1,
    length: duration * RATE,
    duration,
    peaks,
    read: async (a, b) => [Float32Array.from({ length: b - a }, (_, i) => at(a + i))],
  }
  const tokens = tokenize(
    lines.flatMap((line, i) =>
      (line.text ?? `Line ${i}.`).split(' ').map((text, j, all) => ({
        text,
        start: i * 2 + (1.5 * j) / all.length,
        end: i * 2 + (1.5 * (j + 1)) / all.length,
        speaker: 'Host',
      })),
    ),
    duration,
  )
  return { source, tokens }
}
/** A short sound of the same person can have a very different voice print. */
const short = (tokens: Token[], start: number, seconds: number) =>
  tokens.map((t) => (t.kind === 'word' && t.start === start ? { ...t, end: start + seconds } : t))
/** Tells voices apart by their pitch only, whatever the volume. */
const embed = async (samples: Float32Array) => {
  let crossings = 0
  let first = -1
  let last = 0
  for (let i = 1; i < samples.length; i++)
    if (samples[i - 1] <= 0 && samples[i] > 0) {
      if (first < 0) first = i
      else crossings++
      last = i
    }
  const vector = new Float32Array(16)
  vector[Math.max(0, Math.min(15, Math.round(((crossings * RATE) / (last - first) - 200) / 100)))] = 1
  return vector
}
const findBackground = (source: AudioSource, tokens: Token[], ...rest: [typeof embed, AbortSignal?]) =>
  background.findBackground(source, fromTrack(tokens, source.duration), ...rest)
const quietPassages = (tokens: Token[], peaks: Float32Array, duration: number) =>
  background.quietPassages(fromTrack(tokens, duration), peaks)
const main = (n: number, db = 0): Line[] => Array.from({ length: n }, () => ({ voice: 0, db }))
const texts = (found: { text: string }[]) => found.map((p) => p.text)

test('a quieter stranger is found, the speaker who only lowers the voice is not', async () => {
  const { source, tokens } = recording([
    ...main(4),
    { voice: 5, db: -14, text: 'From the television.' },
    { voice: 0, db: -14, text: 'A quiet aside.' },
    ...main(3, -4),
    { voice: 7, db: -11, text: 'Another room.' },
  ])
  const found = await findBackground(source, tokens, embed)
  assert.deepEqual(texts(found), ['From the television.', 'Another room.'])
  assert.ok(Math.abs(found[0].quieter - 14) < 1.5 && Math.abs(found[1].quieter - 11) < 1.5)
  assert.equal(tokens[found[0].first].text, 'From')
  assert.equal(tokens[found[0].last].text, 'television.')
})

test('a guest at a normal volume keeps every line, also the quiet ones', async () => {
  const { source, tokens } = recording([
    ...main(3),
    { voice: 4, db: -3 },
    { voice: 4, db: -5 },
    { voice: 4, db: -4 },
    ...main(2),
    { voice: 4, db: -13, text: 'Guest leans back.' },
  ])
  assert.deepEqual(await findBackground(source, tokens, embed), [])
})

test('in a long talk between two people both are known, however regularly they take turns', async () => {
  const lines: Line[] = Array.from({ length: 800 }, (_, i) => ({ voice: i % 2 ? 4 : 0, db: 0 }))
  lines.push(
    { voice: 4, db: -13, text: 'Guest leans back.' },
    { voice: 0, db: -13, text: 'So does the host.' },
  )
  lines.push({ voice: 9, db: -13, text: 'From the television.' })
  const { source, tokens } = recording(lines)
  assert.deepEqual(texts(await findBackground(source, tokens, embed)), ['From the television.'])
})

test('each recording is compared with its own volume', async () => {
  const lines: Line[] = [
    ...main(5),
    // The second recording is softer as a whole, and somebody else speaks in it.
    ...Array.from({ length: 5 }, () => ({ voice: 4, db: -10 })),
    { voice: 9, db: -22, text: 'From the television.' },
  ]
  const { source, tokens } = recording(lines)
  const doc: Arrangement = {
    tokens: tokens.map((t) => (t.start === 10 ? { ...t, breakBefore: true } : t)),
    sequence: [
      { asset: 0, start: 0, end: 10 },
      { asset: 1, start: 0, end: 12 },
    ],
  }
  assert.equal(sequenceLength(doc.sequence), source.duration)
  assert.deepEqual(texts(background.quietPassages(doc, source.peaks)), ['From the television.'])
  const found = await background.findBackground(source, doc, embed)
  assert.deepEqual(texts(found), ['From the television.'])
  assert.ok(Math.abs(found[0].quieter - 12) < 1.5)
})

test('a short quiet hum on its own is no evidence of another person', async () => {
  const { source, tokens } = recording([
    ...main(4),
    { voice: 5, db: -14, text: 'Um,' },
    ...main(2),
    { voice: 6, db: -12, text: 'Uh' },
    ...main(1),
  ])
  const hums = short(short(tokens, 8, 0.3), 14, 0.4)
  assert.deepEqual(quietPassages(hums, source.peaks, source.duration), [])
  assert.deepEqual(await findBackground(source, hums, embed), [])
})

test('short words next to a longer background passage belong to it', async () => {
  const { source, tokens } = recording([
    ...main(4),
    { voice: 5, db: -14, text: 'Evening.' },
    { voice: 5, db: -14, text: 'And now the weather.' },
    ...main(3),
    { voice: 5, db: -14, text: 'Rain.' },
    { voice: 5, db: -14, text: 'Wind.' },
    { voice: 5, db: -14, text: 'Snow.' },
    ...main(1),
  ])
  let t = short(tokens, 8, 0.4)
  for (const at of [18, 20, 22]) t = short(t, at, 0.5)
  assert.deepEqual(texts(await findBackground(source, t, embed)), [
    'Evening.',
    'And now the weather.',
    'Rain.',
    'Wind.',
    'Snow.',
  ])
})

test('nothing is loaded or compared when every line is about as loud', async () => {
  const { source, tokens } = recording([...main(3), { voice: 3, db: -6 }, ...main(2)])
  assert.deepEqual(quietPassages(tokens, source.peaks, source.duration), [])
  let asked = 0
  const found = await findBackground(source, tokens, () => (asked++, embed(new Float32Array(1))))
  assert.deepEqual(found, [])
  assert.equal(asked, 0)
})

test('silence, missing peaks and locked or removed words give no result', () => {
  const { source, tokens } = recording([...main(3), { voice: 5, db: -15 }, { voice: 0, db: -Infinity }])
  const quiet = quietPassages(tokens, source.peaks, source.duration)
  assert.deepEqual(texts(quiet), ['Line 3.'])
  const change = (patch: Partial<Token>) =>
    tokens.map((t) => (t.start >= 6 && t.start < 8 && t.kind === 'word' ? { ...t, ...patch } : t))
  for (const patch of [{ deleted: true }, { protected: true }])
    assert.deepEqual(quietPassages(change(patch), source.peaks, source.duration), [])
  assert.deepEqual(quietPassages(tokens, new Float32Array(0), source.duration), [])
  assert.deepEqual(quietPassages([], source.peaks, source.duration), [])
})

test('cancelling stops before the next voice is compared', async () => {
  const { source, tokens } = recording([...main(4), { voice: 5, db: -14 }])
  const controller = new AbortController()
  let asked = 0
  await assert.rejects(
    findBackground(
      source,
      tokens,
      (samples) => {
        asked++
        controller.abort()
        return embed(samples)
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  )
  assert.equal(asked, 1)
})

test('words can go while their sound and the timing stay, in one step that can be undone', async () => {
  const { source, tokens } = recording([
    ...main(2),
    { voice: 5, db: -14, text: 'From the television.' },
    ...main(2),
  ])
  const found = await findBackground(source, tokens, embed)
  const doc = fromTrack(tokens, source.duration)
  const next = hideWords(doc, found)
  validateArrangement(next, [source.duration])
  assert.ok(!next.tokens.some((t) => /television/.test(t.text)))
  assert.equal(
    next.tokens.filter((t) => t.kind === 'word').length,
    tokens.filter((t) => t.kind === 'word').length - 3,
  )
  assert.equal(buildPlan(next.tokens, source.duration).total, source.duration)
  const sound = next.tokens.find((t) => t.start === 4)!
  // The sound is still a voice, so later pause edits must not swallow it unheard.
  assert.deepEqual([sound.kind, sound.audible, sound.end, sound.deleted], ['pause', true, 5.5, false])
  const h = edit(initial(doc.tokens), { type: 'compose', document: next })
  assert.deepEqual(edit(h, { type: 'undo' }).tokens, tokens)
  assert.equal(hideWords(doc, []), doc)
})

test('removing only words never moves a cut that was made before', () => {
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  let touching = 0
  const plan = (list: Token[], duration: number) =>
    buildPlan(list, duration).cuts.flatMap((c) => [c.start, c.end].map((v) => Math.round(v * 1e5) / 1e5))
  for (let round = 0; round < +(process.env.ROUNDS ?? 1500); round++) {
    let at = random() < 0.5 ? 0 : random()
    const words = Array.from({ length: 12 }, (_, i) => {
      const start = at + [0, 0.02, 0.1, 0.5][Math.floor(random() * 4)]
      at = start + 0.2 + random() * 0.4
      return { text: 'w' + i, start, end: at, speaker: 'Host' }
    })
    const duration = at + random()
    let tokens: Token[] = tokenize(words, duration).map((t) => {
      if (random() < 0.35) return { ...t, deleted: true }
      return t.kind === 'pause' && random() < 0.5 ? { ...t, keep: (t.end - t.start) / 2 } : t
    })
    // Handles as somebody could have set them, outwards and inwards.
    for (let i = 0; i < cutDetails(tokens, duration).length; i++) {
      const { minIn, maxOut, span } = cutDetails(tokens, duration)[i]
      const room = Math.floor(Math.min(span, 60) / 2)
      const pick = (low: number, high: number) => Math.round(low + (high - low) * random())
      if (random() < 0.6) tokens = tuneCut(tokens, duration, i, pick(minIn, room), pick(-room, maxOut))
    }
    const kept = tokens.flatMap((t, i) => (t.kind === 'word' && !t.deleted ? [i] : []))
    if (!kept.length) continue
    const first = kept[Math.floor(random() * kept.length)]
    let last = first
    while (tokens[last + 1]?.kind === 'word' && !tokens[last + 1].deleted && random() < 0.6) last++
    if (tokens[first - 1]?.deleted || tokens[last + 1]?.deleted) touching++
    const passage = { first, last, start: tokens[first].start, end: tokens[last].end, text: '', quieter: 9 }
    const doc = fromTrack(tokens, duration)
    const next = hideWords(doc, [passage as Parameters<typeof hideWords>[1][number]])
    validateArrangement(next, [duration])
    assert.deepEqual(
      plan(next.tokens, duration),
      plan(tokens, duration),
      JSON.stringify({ round, first, last, tokens }),
    )
  }
  assert.ok(touching > 300)

  // Two long handles that reach towards each other, over a shortened pause.
  const near: Token[] = [
    { kind: 'pause', text: '', start: 0, end: 0.5, keep: 0.25, deleted: false },
    { kind: 'word', text: 'a', start: 0.5, end: 0.875, deleted: false },
    { kind: 'word', text: 'b', start: 0.895, end: 1.437, deleted: true },
    { kind: 'word', text: 'c', start: 1.437, end: 2, deleted: false },
  ].map((t) => ({ speaker: 'Host', ...t }) as Token)
  const tuned = tuneCut(tuneCut(near, 2, 1, -241, 0), 2, 0, 0, 206)
  const passage = { first: 1, last: 1, start: 0.5, end: 0.875, text: 'a' }
  assert.deepEqual(plan(hideWords(fromTrack(tuned, 2), [passage]).tokens, 2), plan(tuned, 2))
})
