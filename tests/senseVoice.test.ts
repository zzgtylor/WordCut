import test from 'node:test'
import assert from 'node:assert/strict'
import { features, readMeta, readPassage, readTokens, timedWords } from '../src/senseVoice'

const HZ = 16000
const meta = { negMean: new Float32Array(560), invStd: new Float32Array(560).fill(1) }
const vocab = [
  '<blank>',
  '你',
  '好',
  '。',
  '▁he',
  'llo',
  '▁world',
  '1',
  '5',
  '%',
  '<|zh|>',
  '<|en|>',
  '<|NEUTRAL|>',
  '<|Speech|>',
  '<|withitn|>',
  'o',
  '▁I',
  "'",
  'm',
  '▁저',
  '는',
  '▁학교',
  '▁',
  '▁interpretation',
  'So',
]
function senseWords(scores: Float32Array, size: number, tokens: string[], samples: Float32Array) {
  const { words, language } = readPassage(scores, size, tokens)
  return timedWords(words, samples, language)
}
/** One row of scores per 60 ms, the best token first. */
function logits(ids: number[]) {
  const data = new Float32Array(ids.length * vocab.length).fill(-9)
  ids.forEach((id, i) => (data[i * vocab.length + id] = 9))
  return data
}
const at = (name: string) => vocab.indexOf(name)
const head = (lang = '<|zh|>') => [lang, '<|NEUTRAL|>', '<|Speech|>', '<|withitn|>'].map(at)
const loud = (seconds: number) =>
  Float32Array.from({ length: seconds * HZ }, (_, i) => (i % 2 ? 0.1 : -0.1))
const read = (ids: number[], samples = new Float32Array(3 * HZ), lang?: string) =>
  senseWords(logits([...head(lang), ...ids]), vocab.length, vocab, samples)

test('normalization values come from the pinned model file itself', () => {
  const entry = (key: string, value: string) => {
    const k = new TextEncoder().encode(key),
      v = new TextEncoder().encode(value)
    return [10, k.length, ...k, 18, (v.length & 127) | 128, v.length >> 7, ...v]
  }
  const mean = Array.from({ length: 560 }, (_, i) => -i / 4),
    std = mean.map((x) => 1 - x)
  const file = Uint8Array.from([
    ...new Array(5000).fill(7),
    ...entry('neg_mean', mean.join()),
    ...entry('inv_stddev', std.join()),
  ])
  const got = readMeta(file)
  assert.deepEqual(
    [got.negMean.length, got.negMean[4], got.invStd[559]],
    [560, -1, 1 + 558.75 / 4 + 0.0625],
  )
  assert.throws(() => readMeta(new Uint8Array(5000)))
})

test('features stack seven 10 ms frames for every 60 ms and follow the pitch', () => {
  assert.equal(features(new Float32Array(300), meta).frames, 0)
  const tone = (hz: number) =>
    Float32Array.from({ length: HZ }, (_, i) => Math.sin((2 * Math.PI * hz * i) / HZ) / 4)
  const peak = (hz: number) => {
    const { data, frames } = features(tone(hz), meta)
    assert.equal(frames, Math.ceil(98 / 6))
    assert.equal(data.length, frames * 560)
    const row = data.slice(560, 640)
    return row.indexOf(Math.max(...row))
  }
  assert.ok(peak(300) < peak(1000) && peak(1000) < peak(4000))
  assert.ok(features(new Float32Array(HZ), meta).data.every(Number.isFinite))
  // As in training, the first and last frames repeat, so that no sound at either end is lost.
  const noise = Float32Array.from({ length: HZ }, (_, i) => Math.sin(i * i) / 4)
  const { data, frames } = features(noise, meta)
  const part = (row: number, i: number) => data.slice((row * 7 + i) * 80, (row * 7 + i + 1) * 80)
  assert.deepEqual(part(0, 0), part(0, 3))
  assert.notDeepEqual(part(0, 4), part(0, 3))
  assert.deepEqual(part(1, 0), part(0, 6))
  assert.deepEqual(part(frames - 1, 6), part(frames - 1, 4))
  assert.equal(features(new Float32Array(400), meta).frames, 1)
})

test('tokens keep their own number and an unreadable list is refused', () => {
  assert.deepEqual(readTokens('<unk> 0\n▁the 1\n  2\n'), ['<unk>', '▁the', ' '])
  assert.throws(() => readTokens(''))
})

test('repeated frames are one character, a blank between them makes two', () => {
  const r = read([at('你'), at('你'), 0, at('你'), at('好'), at('。')])
  assert.deepEqual(
    r.chunks.map((c) => c.text),
    ['你', '你', '好。'],
  )
  assert.equal(r.text, '你你好。')
  assert.equal(r.language, 'zh')
  assert.deepEqual(
    r.chunks[1].timestamp.map((x) => Math.round(x! * 100)),
    [15, 21],
  )
  // The first stack is centered on the very start of the audio, the last one near its end.
  const edges = read([at('你'), at('好')], loud(0.08)).chunks.map((c) => c.timestamp)
  assert.deepEqual(
    edges.flat().map((x) => Math.round(x! * 100)),
    [0, 3, 3, 8],
  )
})

test('word pieces and digits stay together, tags never reach the transcript', () => {
  const r = read(
    [at('▁he'), at('llo'), 0, at('▁world'), 0, at('1'), 0, at('5'), at('%'), at('。')],
    undefined,
    '<|en|>',
  )
  assert.deepEqual(
    r.chunks.map((c) => c.text.trim()),
    ['hello', 'world', '15%。'],
  )
  assert.equal(r.language, 'en')
  assert.deepEqual(
    read([at('▁I'), at("'"), at('m')]).chunks.map((c) => c.text.trim()),
    ["I'm"],
  )
})

test('a digit after a long pause is a new number', () => {
  const r = read([at('1'), ...new Array(12).fill(0), at('5')])
  assert.deepEqual(
    r.chunks.map((c) => c.text),
    ['1', '5'],
  )
})

test('a word ends with its voice, not at the next word after a pause', () => {
  const samples = new Float32Array(4 * HZ)
  samples.set(loud(0.5), 0)
  samples.set(loud(1), 3 * HZ)
  const r = read([at('你'), ...new Array(51).fill(0), at('好')], samples)
  assert.ok(Math.abs(r.chunks[0].timestamp[1]! - 0.5) < 0.05, String(r.chunks[0].timestamp[1]))
  assert.ok(r.chunks[0].timestamp[1]! <= r.chunks[1].timestamp[0])
  // Without any sound to follow, a character still has a usual length.
  const quiet = read([at('你'), ...new Array(40).fill(0)])
  assert.ok(quiet.chunks[0].timestamp[1]! <= 0.35)
})

test('a closed consonant inside a word is not its end, a short pause is', () => {
  const sound = (quietFrom: number, quietTo: number, end: number) => {
    const samples = new Float32Array(3 * HZ)
    samples.set(loud(end))
    return samples.fill(0, quietFrom * HZ, quietTo * HZ)
  }
  const end = (samples: Float32Array<ArrayBuffer>) =>
    read([at('▁world'), ...new Array(40).fill(0)], samples).chunks[0].timestamp[1]!
  // The tongue stops the air for a moment before the last sound of "world".
  assert.ok(Math.abs(end(sound(0.36, 0.42, 0.54)) - 0.54) < 0.03, String(end(sound(0.36, 0.42, 0.54))))
  assert.ok(Math.abs(end(sound(0.4, 0.52, 0.6)) - 0.4) < 0.03, String(end(sound(0.4, 0.52, 0.6))))
})

test('a long word can last longer than a character', () => {
  /** The end of the first word if there is sound for the given time. */
  const end = (sound: number, ...ids: number[]) => {
    const samples = new Float32Array(3 * HZ)
    samples.set(loud(sound))
    return read([...ids, ...new Array(40).fill(0)], samples).chunks[0].timestamp[1]!
  }
  const near = (got: number, want: number) => assert.ok(Math.abs(got - want) < 0.021, `${got} ${want}`)
  near(end(1, at('▁interpretation')), 1)
  // Voice that goes on much longer belongs to words that are missing. The limit
  // is 80 ms for each letter of the last piece, or 0.6 s if that is more.
  near(end(2, at('▁interpretation')), 14 * 0.08)
  near(end(2, at('你')), 0.6)
  near(end(2, at('▁interpretation'), 0, at('llo')), 0.09 + 0.6)
})

test('silence gives no words and no language', () => {
  assert.deepEqual(read([0, 0, 0]), { text: '', chunks: [], language: undefined })
  assert.deepEqual(senseWords(new Float32Array(0), vocab.length, vocab, new Float32Array(0)).chunks, [])
})

test('a mark without a word before it is not a word', () => {
  assert.deepEqual(read([at('。')]).chunks, [])
  assert.equal(read([at('。')]).text, '')
  const { chunks } = read([at('。'), 0, 0, at('你'), at('。')])
  assert.deepEqual(
    chunks.map((c) => c.text),
    ['你。'],
  )
})

test('Korean syllables form the words that the model marks', () => {
  const { chunks } = read([at('▁저'), at('는'), 0, at('▁학교'), at('你'), at('。')])
  assert.deepEqual(
    chunks.map((c) => c.text.trim()),
    ['저는', '학교', '你。'],
  )
})

test('a separate word boundary keeps the words on both sides apart', () => {
  const words = (...names: string[]) =>
    read(names.map(at), undefined, '<|en|>').chunks.map((c) => c.text.trim())
  assert.deepEqual(words('▁he', '▁', 'llo', 'o'), ['he', 'lloo'])
  assert.deepEqual(words('1', '▁', '5'), ['1', '5'])
  assert.deepEqual(words('▁he', '▁', '。', 'llo'), ['he。', 'llo'])
  assert.equal(read([at('▁he'), at('▁'), at('llo')], undefined, '<|en|>').text, ' he llo')
})

test('a word the model was not sure about is marked, a clear word or its punctuation is not', () => {
  const ids = [...head(), at('你'), 0, at('好'), at('。')]
  const scores = logits(ids)
  const rival = (frame: number, id: number, below: number) =>
    (scores[(4 + frame) * vocab.length + id] = 9 - below)
  // Two candidates with nearly the same score.
  rival(2, at('你'), 0.2)
  rival(3, at('5'), 0.1)
  const read = () => senseWords(scores, vocab.length, vocab, new Float32Array(3 * HZ)).chunks
  assert.deepEqual(
    read().map((c) => [c.text, c.unsure]),
    [
      ['你', undefined],
      ['好。', true],
    ],
  )
  // Doubt about the mark alone says nothing about the word.
  rival(2, at('你'), 18)
  assert.deepEqual(
    read().map((c) => c.unsure),
    [undefined, undefined],
  )
})

test('one clear frame is enough, but one doubtful piece marks the whole word', () => {
  const doubt = (ids: number[], ...frames: number[]) => {
    const scores = logits([...head(), ...ids])
    for (const f of frames) scores[(4 + f) * vocab.length + at('5')] = 8.9
    return senseWords(scores, vocab.length, vocab, new Float32Array(3 * HZ)).chunks.map((c) => !!c.unsure)
  }
  assert.deepEqual(doubt([at('你'), at('你')], 0), [false])
  assert.deepEqual(doubt([at('你'), at('你')], 0, 1), [true])
  assert.deepEqual(doubt([at('▁he'), at('llo'), at('▁world')], 1), [true, false])
})

test('English words after a pause or with a capital letter are not glued to the word before', () => {
  const pause = (n: number) => new Array(n).fill(0)
  const text = (ids: number[]) => read(ids).chunks!.map((c) => c.text.trim())
  assert.deepEqual(text([at('▁he'), ...pause(8), at('llo')]), ['hello'])
  assert.deepEqual(text([at('▁he'), ...pause(9), at('llo')]), ['he', 'llo'])
  // The model leaves out the word boundary at the start of a sentence.
  assert.deepEqual(text([at('▁world'), ...pause(3), at('So')]), ['world', 'So'])
  assert.deepEqual(text([at('▁world'), at('So')]), ['worldSo'])
  // A sound that is held is not a pause.
  const held = (name: string, n: number) => new Array(n).fill(at(name))
  assert.deepEqual(text([...held('▁he', 12), at('llo')]), ['hello'])
  assert.deepEqual(text([...held('▁world', 6), at('So')]), ['worldSo'])
})
