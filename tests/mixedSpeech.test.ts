import test from 'node:test'
import assert from 'node:assert/strict'
import { readMixed } from '../src/mixedSpeech'
import { STEP_SAMPLES, type Passage } from '../src/senseVoice'

/** A word, its first and last step and how sure the model is. */
type Said = [text: string, from: number, to: number, share?: number]
/** `steps` is the length of the passage. A word is as sure as its steps. */
function passage(steps: number, said: Said[], language = 'zh'): Passage {
  const frames = Array.from({ length: steps }, () => ({ id: 0, share: 1 }))
  const words = said.map(([text, from, to, share = 0.99]) => {
    for (let t = from; t <= to; t++) frames[t] = { id: 1, share }
    return { text, from, to, last: to, piece: text, share }
  })
  return { frames, words, language }
}
/** Reads `first`, then the English passages in turn. */
async function read(first: Passage, english: Said[][] = [], language = 'auto') {
  const samples = new Float32Array(first.frames.length * STEP_SAMPLES)
  const calls: { language: string; from: number; steps: number }[] = []
  const result = await readMixed(samples, language, async (part, language) => {
    const from = (part.byteOffset - samples.byteOffset) / 4 / STEP_SAMPLES
    const steps = part.length / STEP_SAMPLES
    calls.push({ language, from, steps })
    return calls.length === 1 ? first : passage(steps, english[calls.length - 2] ?? [], 'en')
  })
  return { calls, chunks: result.chunks!, text: result.text }
}

test('an unclear English word is read again and the Chinese around it stays', async () => {
  const first = passage(34, [
    ['我', 0, 0],
    ['们', 3, 3],
    ['用', 6, 6],
    [' systemtem', 10, 16, 0.5],
    ['很', 22, 22],
    ['好', 25, 25],
  ])
  // Told to hear English, the model also finds some in the Chinese.
  const english: Said[] = [
    [' We', 0, 1, 0.9],
    [' system', 11, 11, 0.95],
    [' very', 22, 23, 0.9],
  ]
  const { calls, chunks, text } = await read(first, [english])
  assert.deepEqual(
    calls.map((c) => c.language),
    ['auto', 'en'],
  )
  assert.equal(text, '我们用 system很好')
  // The two readings differ, so the word is marked however clear the second is.
  assert.deepEqual(
    chunks.map((c) => !!c.unsure),
    [false, false, false, true, false, false],
  )
  assert.ok(chunks.every((c, i) => !i || c.timestamp[0] >= chunks[i - 1].timestamp[1]! - 1e-9))
})

test('a passage in one language or in another pair of languages is read once', async () => {
  const doubtful: Said = ['摸', 4, 4, 0.2]
  const once = async (first: Passage, language?: string) => {
    const { calls, text } = await read(first, [[[' more', 4, 4]]], language)
    assert.equal(calls.length, 1)
    assert.equal(text, first.words.map((w) => w.text).join(''))
  }
  await once(passage(20, [['多', 0, 0], doubtful, ['细', 8, 8, 0.2]]))
  await once(
    passage(
      20,
      [
        [' too', 0, 0],
        [' mor', 4, 4, 0.2],
      ],
      'en',
    ),
  )
  await once(
    passage(
      20,
      [
        ['多', 0, 0],
        [' mor', 4, 4, 0.2],
      ],
      'ja',
    ),
  )
  await once(
    passage(
      20,
      [
        ['多', 0, 0],
        [' mor', 4, 4, 0.2],
      ],
      'yue',
    ),
  )
  await once(
    passage(20, [
      ['多', 0, 0],
      [' mor', 4, 4, 0.2],
    ]),
    'ko',
  )
  await once(passage(20, []))
})

test('only the phrase with the English word is read again, at its own place', async () => {
  const first = passage(100, [
    ['好', 2, 2],
    ['的', 5, 5],
    ['我', 40, 40],
    [' hu', 44, 46, 0.3],
    ['很', 90, 90],
  ])
  const { calls, chunks, text } = await read(first, [[[' have', 8, 9, 0.95]]])
  // Half of a pause belongs to the phrase, but not more than 0.3 s before it.
  assert.deepEqual(calls[1], { language: 'en', from: 35, steps: 20 })
  assert.equal(text, '好的我 have很')
  assert.ok(Math.abs(chunks[3].timestamp[0] - 42.5 * 0.06) < 1e-6)
})

test('the clearer reading wins', async () => {
  const first = (share: number) =>
    passage(30, [
      ['用', 2, 2],
      [' local', 6, 8, share],
    ])
  assert.equal((await read(first(0.9), [[[' logo', 6, 8, 0.6]]])).text, '用 local')
  assert.equal((await read(first(0.6), [[[' logo', 6, 8, 0.9]]])).text, '用 logo')
  // About the same is no reason to change anything.
  assert.equal((await read(first(0.88), [[[' logo', 6, 8, 0.9]]])).text, '用 local')
})

test('an unclear character that was part of the word goes with it, a clear one stays', async () => {
  const first = (share: number) =>
    passage(30, [
      ['家', 2, 2],
      [' s', 6, 6, 0.5],
      ['业', 9, 9, share],
      ['那', 16, 16],
    ])
  const english: Said[][] = [[[' scientist', 7, 7, 0.9]]]
  assert.equal((await read(first(0.2), english)).text, '家 scientist那')
  assert.equal((await read(first(0.95), english)).text, '家 scientist业那')
})

test('a word both readings share stays, a missing one is added', async () => {
  const first = passage(40, [
    ['说', 2, 2],
    [' free', 8, 8, 0.6],
    ['更', 24, 24],
  ])
  const english: Said[] = [
    [' Free', 9, 9, 0.9],
    [' will', 14, 14, 0.9],
  ]
  first.frames[14] = { id: 0, share: 0.5 }
  assert.equal((await read(first, [english])).text, '说 free will更')
})

test('punctuation and small letters of the first reading are kept', async () => {
  const first = (word: string) =>
    passage(30, [
      ['用', 2, 2],
      [word, 6, 10, 0.5],
      ['好', 20, 20],
    ])
  assert.equal((await read(first(' mobilobile，'), [[[' Mobile.', 6, 8]]])).text, '用 mobile，好')
  assert.equal((await read(first(' Huawe'), [[[' Huawei', 6, 8]]])).text, '用 Huawei好')
  assert.equal((await read(first(' ai'), [[[" I'm", 6, 8]]])).text, "用 I'm好")
})

test('marks that belong to a word are neither copied nor removed', async () => {
  const replaced = async (was: string, now: string) =>
    (
      await read(
        passage(30, [
          ['用', 2, 2],
          [was, 6, 10, 0.5],
          ['好', 20, 20],
        ]),
        [[[now, 6, 8]]],
      )
    ).text
  assert.equal(await replaced(" it'", " It's"), "用 it's好")
  assert.equal(await replaced(' it’，', ' it’s'), '用 it’s，好')
  assert.equal(await replaced(' see', ' C#'), '用 C#好')
  assert.equal(await replaced(' yes', ' U.S.'), '用 U.S.好')
  assert.equal(await replaced(' yes。', ' U.S.'), '用 U.S.。好')
  assert.equal(await replaced(' U.S.', ' U.K.'), '用 U.K.好')
  assert.equal(await replaced(' U.S.，', ' U.K.'), '用 U.K.，好')
  assert.equal(await replaced(' U.S.', ' yes'), '用 yes好')
  // A comma after two words in one stays after the second.
  const two = passage(30, [
    [' formore，', 6, 12, 0.5],
    ['好', 20, 20],
  ])
  const english: Said[] = [
    [' for', 6, 7],
    [' more.', 10, 11],
  ]
  assert.equal((await read(two, [english])).text, ' for more，好')
})

test('the first reading is used if the second one fails', async () => {
  const first = passage(30, [
    ['用', 2, 2],
    [' mor', 6, 10, 0.5],
  ])
  const result = await readMixed(new Float32Array(30 * STEP_SAMPLES), 'auto', async (_, language) => {
    if (language === 'en') throw new Error('memory')
    return first
  })
  assert.equal(result.text, '用 mor')
  await assert.rejects(
    readMixed(new Float32Array(30 * STEP_SAMPLES), 'auto', () => Promise.reject(new Error('x'))),
  )
})

test('a phrase ends at a pause, and its sound at the middle of that pause', async () => {
  // Nine steps apart are two phrases, eight are one.
  const first = (gap: number) =>
    passage(60, [
      [' mor', 20, 20, 0.5],
      ['好', 20 + gap, 20 + gap],
    ])
  assert.deepEqual((await read(first(8))).calls[1], { language: 'en', from: 15, steps: 22 })
  assert.deepEqual((await read(first(9))).calls[1], { language: 'en', from: 15, steps: 9 })
  const second = passage(60, [
    ['好', 20, 20],
    [' mor', 29, 29, 0.5],
  ])
  assert.deepEqual((await read(second)).calls[1], { language: 'en', from: 25, steps: 13 })
})

test('the second reading gets all the sound of a long last word', async () => {
  const window = async (to: number, sound: number) => {
    // One piece from step 10 on. The model may hold it or hear it only once.
    const word = { text: ' interpretation', from: 10, to, last: 10, piece: ' interpretation', share: 0.5 }
    const first: Passage = { ...passage(80, [['好', 2, 2]]), language: 'zh' }
    first.words.push(word)
    const samples = new Float32Array(80 * STEP_SAMPLES)
    for (let i = 0; i < sound * STEP_SAMPLES; i++) samples[i] = i % 2 ? 0.1 : -0.1
    let steps = 0
    await readMixed(samples, 'auto', async (part, language) => {
      if (language !== 'en') return first
      steps = (part.byteOffset - samples.byteOffset) / 4 / STEP_SAMPLES + part.length / STEP_SAMPLES
      return passage(part.length / STEP_SAMPLES, [], 'en')
    })
    return steps
  }
  assert.equal(await window(10, 12), 19)
  assert.equal(await window(25, 12), 34)
  const end = await window(10, 25)
  assert.ok(end >= 25 && end <= 28, String(end))
})

test('a held word lasts until its last step', async () => {
  const first = passage(60, [
    [' mor', 10, 24, 0.5],
    ['好', 30, 30],
  ])
  first.words[0].last = 10
  assert.deepEqual((await read(first)).calls[1], { language: 'en', from: 5, steps: 34 })
  // A word heard anywhere in a held one replaces it.
  assert.equal((await read(first, [[[' more', 15, 15]]])).text, ' more好')
})

test('a character is unclear below 60 percent', async () => {
  const first = (share: number) =>
    passage(30, [
      [' s', 6, 6, 0.3],
      ['业', 9, 9, share],
    ])
  const english: Said[][] = [[[' scientist', 7, 7, 0.95]]]
  assert.equal((await read(first(0.55), english)).text, ' scientist')
  assert.equal((await read(first(0.65), english)).text, ' scientist业')
})

test('an unclear word that both readings hear is not part of a change next to it', async () => {
  const first = passage(40, [
    ['用', 2, 2],
    [' free', 8, 8, 0.4],
    [' wl', 11, 11, 0.4],
  ])
  const english: Said[] = [
    [' free', 8, 8, 0.9],
    [' will', 10, 11, 0.9],
  ]
  assert.equal((await read(first, [english])).text, '用 free will')
})

test('unclear Chinese is not replaced by a word that only the second reading hears', async () => {
  const first = passage(40, [
    [' so', 2, 2],
    ['就', 8, 8, 0.4],
    ['是', 10, 10, 0.5],
    ['你', 16, 16],
  ])
  const english: Said[] = [
    [' so', 2, 2],
    [' just', 9, 9, 0.95],
  ]
  assert.equal((await read(first, [english])).text, ' so就是你')
})

test('a word that both readings place a little apart is not written twice', async () => {
  const first = passage(40, [
    ['用', 2, 2],
    [' free', 8, 8, 0.6],
  ])
  first.frames[11] = { id: 0, share: 0.5 }
  assert.equal((await read(first, [[[' free', 11, 11, 0.99]]])).text, '用 free')
  // Much later it is another word.
  first.frames[20] = { id: 0, share: 0.5 }
  assert.equal((await read(first, [[[' free', 20, 20, 0.99]]])).text, '用 free free')
})

test('an English word on top of a clear character is ignored', async () => {
  const first = passage(40, [
    [' so', 2, 2],
    ['你', 10, 10, 0.7],
  ])
  assert.equal(
    (
      await read(first, [
        [
          [' so', 2, 2],
          [' need', 10, 10, 0.99],
        ],
      ])
    ).text,
    ' so你',
  )
  first.frames[9] = { id: 0, share: 0.4 }
  assert.equal(
    (
      await read(first, [
        [
          [' so', 2, 2],
          [' need', 9, 10, 0.99],
        ],
      ])
    ).text,
    ' so你',
  )
})

test('a repeated name is corrected only at the misheard occurrence', async () => {
  const first = passage(30, [
    ['叫', 2, 2],
    [' Alex，', 7, 8],
    [' Alix！', 11, 12, 0.4],
  ])
  const english: Said[] = [
    [' Alex', 7, 8],
    [' Alex.', 11, 12],
  ]
  const { text, chunks } = await read(first, [english])
  assert.equal(text, '叫 Alex， Alex！')
  assert.deepEqual(
    chunks.map((c) => !!c.unsure),
    [false, false, true],
  )
})

test('an English correction does not swallow unclear Chinese across a clear character', async () => {
  const first = passage(30, [
    ['用', 2, 2],
    [' wfi', 7, 9, 0.4],
    ['就', 10, 10],
    ['好', 12, 12, 0.5],
  ])
  const { text } = await read(first, [[[' wifi', 7, 9]]])
  assert.equal(text, '用 wifi就好')
})

test('a name inside a phrase keeps its capital letter', async () => {
  const first = passage(40, [
    [' use', 2, 2],
    [' androi', 10, 14, 0.5],
    ['的', 24, 24],
  ])
  const english: Said[] = [
    [' Use', 2, 2],
    [' Android', 10, 12],
  ]
  assert.equal((await read(first, [english])).text, ' use Android的')
})
