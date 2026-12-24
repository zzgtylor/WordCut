import test from 'node:test'
import assert from 'node:assert/strict'
import { expectedTokens, pathLoss } from '../src/senseVoice'
import { listenToCuts, type Listener } from '../src/cutListener'
import { applyReview } from '../src/cutReview'
import { cutDetails, tuneCut } from '../src/trim'
import { buildPlan, tokenize, type Token } from '../src/edl'
import { fromTrack } from '../src/sequence'
import type { AudioSource } from '../src/source'

const vocabulary = ['<blank>', '<|zh|>', '今', '天', '他', '她', '▁good', '▁day', '，']
/** Scores of a model that is nearly sure of one token in each frame. */
function read(...ids: number[]) {
  const frames = [1, 0, 0, 0, ...ids]
  const scores = new Float32Array(frames.length * vocabulary.length)
  frames.forEach((id, t) => (scores[t * vocabulary.length + id] = 12))
  return scores
}
const size = vocabulary.length

test('the loss is small only for the words that can be heard, in their order', () => {
  const heard = read(2, 2, 0, 3, 0, 4)
  assert.ok(pathLoss(heard, size, [2, 3, 4]) < 0.01)
  assert.ok(pathLoss(heard, size, [2, 3, 5]) > 10)
  assert.ok(pathLoss(heard, size, [2, 4]) > 10)
  assert.ok(pathLoss(heard, size, [3, 2, 4]) > 10)
  assert.ok(pathLoss(heard, size, []) > 10)
  assert.ok(pathLoss(read(0, 0, 0), size, []) < 0.01)
  // The same word twice needs a break between the two.
  assert.ok(pathLoss(read(2, 0, 2), size, [2, 2]) < 0.01)
  assert.ok(pathLoss(read(2, 2, 2), size, [2, 2]) > 10)
  assert.equal(pathLoss(read(2), size, [2, 3, 4]), Infinity)
})

test('the words around a cut are expected as the model spells them, without the removed ones', () => {
  const words = [
    { text: '今', kept: true },
    { text: '天，', kept: false },
    { text: '他', kept: true },
  ]
  assert.deepEqual(expectedTokens(read(2, 3, 8, 4), size, vocabulary, words), {
    ids: [2, 4],
    found: 1,
    language: 'zh',
  })
  // A word that sounds the same is still the word at this place.
  assert.deepEqual(expectedTokens(read(2, 3, 5), size, vocabulary, words), {
    ids: [2, 5],
    found: 0.5,
    language: 'zh',
  })
  const english = [
    { text: 'Good', kept: true },
    { text: 'day.', kept: true },
  ]
  assert.deepEqual(expectedTokens(read(6, 6, 0, 7), size, vocabulary, english).ids, [6, 7])
  assert.equal(expectedTokens(read(0, 0), size, vocabulary, english).found, 0)
})

const RATE = 16000
/** Every sample tells its own time, so a clip shows where it was cut. */
function ruler(duration: number): AudioSource & { longest: number } {
  const source = {
    numberOfChannels: 1,
    sampleRate: RATE,
    duration,
    length: Math.round(duration * RATE),
    peaks: new Float32Array(),
    longest: 0,
    read: async (a: number, b: number) => {
      source.longest = Math.max(source.longest, (b - a) / RATE)
      return [Float32Array.from({ length: b - a }, (_, i) => (a + i) / RATE / 100)]
    },
  }
  return source
}
/** Start and end of the cut in milliseconds, or undefined for an uncut clip. */
function edges(samples: Float32Array) {
  const jump = (i: number) => Math.abs(samples[i + 1] - samples[i] - 1 / RATE / 100) > 4e-6
  let from = 100
  while (from < samples.length - 100 && !jump(from)) from++
  if (from === samples.length - 100) return
  let to = samples.length - 100
  while (!jump(to)) to--
  // The crossfade reaches 15 ms into both sides.
  return [samples[from] * 1e5 + 15, samples[to + 1] * 1e5 - 15].map(Math.round)
}
/** Hears the words clearly only if the cut is at these places. */
function listener(best: (start: number) => [number, number], found = 1) {
  const log = { read: [] as { text: string; kept: boolean }[][], clips: [] as number[][], longest: 0 }
  const ears: Listener = {
    expect: async (samples, words) => {
      assert.equal(edges(samples), undefined)
      log.longest = Math.max(log.longest, samples.length / RATE)
      log.read.push(words)
      return { ids: words.flatMap((w, i) => (w.kept ? [i + 1] : [])), found }
    },
    loss: async (samples) => {
      log.longest = Math.max(log.longest, samples.length / RATE)
      const [a, b] = edges(samples)!
      log.clips.push([a, b])
      const [left, right] = best(a)
      return (Math.abs(a - left) + Math.abs(b - right)) / 10
    },
  }
  return { ears, log }
}
/** One word each second. The words of `cut` are deleted. */
function session(count: number, cut: number[], change?: (tokens: Token[]) => void) {
  const tokens = tokenize(
    Array.from({ length: count }, (_, i) => ({ text: 'w' + i, start: i, end: i + 1, speaker: 'Host' })),
    count,
  )
  for (const i of cut) tokens[i].deleted = true
  change?.(tokens)
  return { doc: fromTrack(tokens, count), source: ruler(count) }
}
const run = (s: ReturnType<typeof session>, ears: Listener, signal = new AbortController().signal) =>
  listenToCuts(s.doc, s.source, ears, signal, () => {})

test('sounds that the model writes without a letter are expected too', () => {
  const list = ['<blank>', '<|en|>', '▁I', "'", 'm', '▁', 'good', '.']
  const heard = (...ids: number[]) => {
    const frames = [1, 0, 0, 0, ...ids]
    const scores = new Float32Array(frames.length * list.length)
    frames.forEach((id, t) => (scores[t * list.length + id] = 12))
    return scores
  }
  const scores = heard(2, 3, 4, 5, 6, 7)
  const expect = (...kept: boolean[]) =>
    expectedTokens(scores, list.length, list, [
      { text: "I'm", kept: kept[0] },
      { text: 'good.', kept: kept[1] },
    ])
  assert.deepEqual(expect(true, true).ids, [2, 3, 4, 5, 6])
  assert.ok(pathLoss(heard(2, 3, 4, 5, 6), list.length, expect(true, true).ids) < 0.01)
  // They leave together with their word.
  assert.deepEqual(expect(true, false).ids, [2, 3, 4])
  assert.deepEqual(expect(false, true).ids, [5, 6])
})

test('edges move to where the words around the cut are clear, and are applied only when accepted', async () => {
  const s = session(9, [4])
  const { ears, log } = listener(() => [4040, 4940])
  const found = await run(s, ears)
  assert.deepEqual([...found], [[0, { left: 40, right: -60 }]])
  assert.deepEqual(log.read, [
    ['w2', 'w3', 'w4', 'w5', 'w6'].map((text) => ({ text, kept: text !== 'w4' })),
  ])
  assert.deepEqual(log.clips[0], [4000, 5000])
  assert.equal(applyReview(s.doc, new Map(), found), s.doc)
  const next = applyReview(s.doc, new Map([[0, 'accept']]), found)
  assert.deepEqual(buildPlan(next.tokens, 9).cuts, [{ start: 4.04, end: 4.94 }])
})

test('a cut that is clear enough is left alone after one comparison', async () => {
  for (const damage of [0, 1.9]) {
    const { ears, log } = listener(() => [4000, 5000 - 10 * damage])
    assert.equal((await run(session(9, [4]), ears)).size, 0)
    assert.equal(log.clips.length, 1)
  }
})

test('a small gain is no reason to move an edge', async () => {
  const gain = (other: number): Listener => ({
    expect: async () => ({ ids: [1], found: 1 }),
    loss: async (samples) => (edges(samples)!.join() === '4000,5000' ? 5 : other),
  })
  assert.equal((await run(session(9, [4]), gain(3.2))).size, 0)
  assert.equal((await run(session(9, [4]), gain(2.8))).size, 1)
})

test('the model never judges words that it could not read before the cut', async () => {
  const s = session(9, [4])
  const { ears, log } = listener(() => [4040, 4940], 0.4)
  assert.equal((await run(s, ears)).size, 0)
  assert.equal(log.clips.length, 0)
})

test('each cut is heard on its own, without the sound removed next to it', async () => {
  const s = session(12, [3, 5, 6])
  const { ears, log } = listener((a) => (a < 4500 ? [2960, 4000] : [5000, 7040]))
  assert.deepEqual(
    [...(await run(s, ears))].map(([i, v]) => [i, v.left, v.right]),
    [
      [0, -40, 0],
      [1, 0, 40],
    ],
  )
  assert.deepEqual(
    log.read.map((words) => words.map((w) => w.text)),
    [
      ['w1', 'w2', 'w3', 'w4'],
      ['w4', 'w5', 'w6', 'w7', 'w8'],
    ],
  )
})

test('a long cut is read only near its edges', async () => {
  const s = session(
    200,
    Array.from({ length: 150 }, (_, i) => i + 20),
  )
  const { ears, log } = listener(() => [20040, 170000])
  assert.deepEqual([...(await run(s, ears)).values()], [{ left: 40, right: 0 }])
  assert.deepEqual(
    log.read.map((words) => words.map((w) => w.text + (w.kept ? '' : '-'))),
    [
      ['w18', 'w19', 'w20-'],
      ['w169-', 'w170', 'w171'],
    ],
  )
  assert.ok(log.longest < 6, 'clip of ' + log.longest + ' s')
  assert.ok(s.source.longest < 6)
})

test('chosen edges, waveform cuts, shortened gaps and joins of two recordings stay as they are', async () => {
  const { ears, log } = listener(() => [4040, 4940])
  const tuned = session(9, [4])
  tuned.doc.tokens = tuneCut(tuned.doc.tokens, 9, 0, 21, -33)
  assert.equal((await run(tuned, ears)).size, 0)
  assert.equal(
    (
      await run(
        session(9, [4], (t) => (t[4].waveCut = true)),
        ears,
      )
    ).size,
    0,
  )
  assert.equal(
    (
      await run(
        session(9, [4], (t) => (t[4].breakBefore = true)),
        ears,
      )
    ).size,
    0,
  )
  const gap = tokenize(
    [
      { text: 'A', speaker: 'A', start: 0, end: 2 },
      { text: 'B', speaker: 'A', start: 5, end: 7 },
    ],
    7,
  )
  gap[1].keep = 0.3
  assert.equal((await run({ doc: fromTrack(gap, 7), source: ruler(7) }, ears)).size, 0)
  const all = session(4, [0, 1, 2, 3])
  assert.equal((await run(all, ears)).size, 0)
  assert.equal(log.read.length, 0)
})

test('at the beginning and the end only the edge next to speech can move, and never past its limits', async () => {
  const start = session(8, [0, 1])
  const wanted: Listener = {
    expect: async (_, words) => ({ ids: words.map((_, i) => i), found: 1 }),
    // Always prefers a clip that is shorter.
    loss: async (samples) => 100 + samples.length / 100,
  }
  const first = await run(start, wanted)
  assert.deepEqual([...first.values()], [{ left: 0, right: 100 }])
  const end = session(8, [6, 7])
  assert.deepEqual([...(await run(end, wanted)).values()], [{ left: -100, right: 0 }])
  // A short word keeps at least a part of itself.
  const tokens = tokenize(
    [0, 1, 2, 3, 3.05, 4, 5].map((at, i, all) => ({
      text: 'w' + i,
      start: at,
      end: all[i + 1] ?? 6,
      speaker: 'Host',
    })),
    6,
  )
  tokens[4].deleted = true
  const doc = fromTrack(tokens, 6)
  const [cut] = cutDetails(doc.tokens, 6)
  const [tip] = (await run({ doc, source: ruler(6) }, wanted)).values()
  assert.ok(cut.minIn > -50 && tip.left >= cut.minIn, `${tip.left} >= ${cut.minIn}`)
  applyReview(doc, new Map([[0, 'accept']]), new Map([[0, tip]]))
})

test('progress counts every cut, and cancelling stops before the next clip', async () => {
  const s = session(12, [3, 6, 9])
  const { ears, log } = listener(() => [0, 0])
  const seen: number[] = []
  await listenToCuts(s.doc, s.source, ears, new AbortController().signal, (n) => seen.push(n))
  assert.deepEqual(seen, [1, 2, 3])
  const controller = new AbortController()
  log.clips.length = 0
  const stopping: Listener = {
    ...ears,
    loss: async (samples, expected) => {
      controller.abort()
      return ears.loss(samples, expected)
    },
  }
  await assert.rejects(run(s, stopping, controller.signal), { name: 'AbortError' })
  assert.equal(log.clips.length, 1)
})

test('a word between two cuts is heard as both suggestions would leave it', async () => {
  const tokens = tokenize(
    [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 3.3],
      [3.3, 4.3],
      [4.3, 5.3],
      [5.3, 6.3],
    ].map(([start, end], i) => ({ text: 'w' + i, start, end, speaker: 'Host' })),
    6.3,
  )
  for (const i of [2, 4]) tokens[i].deleted = true
  const first: number[] = []
  let heard = 0
  const ears: Listener = {
    expect: async () => ((heard = 0), { ids: [1], found: 1 }),
    // Always better the more is removed.
    loss: async (samples) => {
      if (!heard++) first.push(samples.length / RATE)
      return samples.length / RATE / 0.01
    },
  }
  const found = await run({ doc: fromTrack(tokens, 6.3), source: ruler(6.3) }, ears)
  const [a, b] = [found.get(0)!, found.get(1)!]
  assert.ok(a.right > 0 && b.left < 0)
  assert.ok(0.3 - a.right / 1000 + b.left / 1000 >= 0.1)
  // The second cut is judged with the word as short as the first one makes it.
  assert.ok(Math.abs(first[1] - (0.3 - a.right / 1000 + 2)) < 0.002, String(first[1]))
})

test('speech without words is not part of what the model should hear', async () => {
  const s = session(9, [4], (tokens) => {
    Object.assign(tokens[3], { kind: 'pause', text: '', audible: true })
  })
  const words: string[][] = []
  const starts: number[] = []
  // After the short fade at the start of a clip.
  const hear = (samples: Float32Array) => void starts.push(samples[400] * 100)
  await run(s, {
    expect: async (samples, list) => {
      hear(samples)
      words.push(list.map((w) => w.text))
      return { ids: [1], found: 1 }
    },
    loss: async (samples) => (hear(samples), 5),
  })
  assert.deepEqual(words, [['w4', 'w5', 'w6']])
  assert.ok(starts.length > 1 && starts.every((t) => t > 3.99), String(starts))
})

test('every suggestion can be applied, however short the removed words are', async () => {
  let seed = 5
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  let short = 0
  for (let round = 0; round < 60; round++) {
    let at = 0
    const words = Array.from({ length: 9 }, (_, i) => {
      const start = at + (random() < 0.3 ? 0.05 : 0)
      at = start + (random() < 0.4 ? 0.04 + random() * 0.1 : 0.2 + random() * 0.5)
      return { text: 'w' + i, start, end: at, speaker: 'Host' }
    })
    // A recording has whole samples.
    at = Math.ceil(at * RATE) / RATE
    const tokens = tokenize(words, at)
    for (const t of tokens.slice(1, -1)) t.deleted = random() < 0.35
    const doc = fromTrack(tokens, at)
    const ears: Listener = {
      expect: async () => ({ ids: [1], found: 1 }),
      loss: async () => 3 + random() * 20,
    }
    const found = await run({ doc, source: ruler(at) }, ears)
    const spans = cutDetails(tokens, at).map((cut) => cut.span)
    short += [...found.keys()].filter((i) => spans[i] < 80).length
    const all = new Map([...found.keys()].map((i) => [i, 'accept'] as const))
    assert.doesNotThrow(() => applyReview(doc, all, found), JSON.stringify([...found]))
  }
  assert.ok(short > 5, String(short))

  // Both edges would be best before the start of a word of 60 ms.
  const tokens = tokenize(
    [
      [0, 1],
      [1, 2],
      [2, 2.06],
      [2.06, 3],
      [3, 4],
    ].map(([start, end], i) => ({ text: 'w' + i, start, end, speaker: 'Host' })),
    4,
  )
  tokens[2].deleted = true
  const doc = fromTrack(tokens, 4)
  const found = await run({ doc, source: ruler(4) }, listener(() => [1920, 1980]).ears)
  assert.ok(found.get(0)!.left < 0)
  assert.doesNotThrow(() => applyReview(doc, new Map([[0, 'accept']]), found), JSON.stringify([...found]))
})

test('a distant or endless word never brings a long stretch of sound into memory', async () => {
  const scene = (list: [number, number][], end: number) => {
    const tokens = tokenize(
      list.map(([start, end], i) => ({ text: 'w' + i, start, end, speaker: 'Host' })),
      end,
    )
    const removed = tokens.find((t) => t.start === 100)!
    removed.deleted = true
    return { doc: fromTrack(tokens, end), source: ruler(end) }
  }
  const { ears, log } = listener(() => [100, 101])
  for (const list of [
    // A long pause before the removed word, then behind it.
    [
      [0, 1],
      [100, 101],
      [101, 102],
      [102, 103],
    ],
    [
      [98, 99],
      [99, 100],
      [100, 101],
      [199, 200],
    ],
    // Subtitles without times for the single words.
    [
      [0, 100],
      [100, 101],
      [101, 102],
    ],
    [
      [99, 100],
      [100, 101],
      [101, 200],
    ],
  ] as [number, number][][]) {
    const s = scene(list, list.at(-1)![1])
    await run(s, {
      ...ears,
      loss: async (samples) => ((log.longest = Math.max(log.longest, samples.length / RATE)), 1),
    })
    assert.ok(s.source.longest <= 16, JSON.stringify([list, s.source.longest]))
  }
  assert.ok(log.longest < 14, String(log.longest))
  // The side with words nearby is still heard, but not the endless word.
  assert.deepEqual(
    log.read.map((words) => words.map((w) => w.text)),
    [
      ['w1', 'w2', 'w3'],
      ['w0', 'w1', 'w2'],
    ],
  )
})
