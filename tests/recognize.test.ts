import test from 'node:test'
import assert from 'node:assert/strict'
import { audible, recognizeSpeech, recognizeWindow, type Decoded } from '../src/recognize'

const HZ = 16000
/** Voice with short breaks between the given seconds, silence elsewhere. */
function voice(seconds: number, spans: [number, number][], level = 0.1) {
  const s = new Float32Array(seconds * HZ)
  for (const [a, b] of spans)
    for (let i = a * HZ; i < b * HZ; i++) s[i] = (i % 2 ? level : -level) / (i % 8000 < 6400 ? 1 : 20)
  return s
}
const said = (...rows: [string, number, number][]): Decoded => ({
  text: rows.map((r) => r[0]).join(''),
  chunks: rows.map(([text, a, b]) => ({ text, timestamp: [a, b] })),
})
const loop = (): Decoded => said(['再次'.repeat(60), 0, 5])
const text = (r: { chunks: { text: string }[] }) => r.chunks.map((c) => c.text).join('')

test('a retry that loops keeps the usable first pass instead of failing the recording', async () => {
  let calls = 0
  const r = await recognizeWindow(voice(20, [[0, 20]]), undefined, async () =>
    calls++ ? loop() : said(['今天', 0, 1], ['开会', 1, 2]),
  )
  assert.equal(text(r), '今天开会')
  assert.deepEqual(r.unread, [[2, 20]])
})

test('when the first pass loops, the half that can be read is kept at its own time', async () => {
  let calls = 0
  const r = await recognizeWindow(
    voice(20, [[0, 20]]),
    undefined,
    async () => [loop(), loop(), said(['下半段', 1, 3])][calls++] ?? said(),
  )
  assert.equal(text(r), '下半段')
  assert.ok(r.chunks[0].timestamp[0] > 9)
  // The first half, and the voice after the last word.
  assert.deepEqual(
    r.unread.map((s) => s.map(Math.round)),
    [
      [0, 9],
      [12, 20],
    ],
  )
})

test('nothing usable is reported as skipped, never as decoded text', async () => {
  const r = await recognizeWindow(voice(20, [[0, 20]]), undefined, async () => loop())
  assert.deepEqual(r, { chunks: [], skipped: true, unread: [[0, 20]] })
})

test('words timed after the end of the audio are read again, never silently dropped', async () => {
  // Seen with Whisper Base: a 15 s sentence with every word at 29.98 s.
  const late = () => said(['大坝', 29.98, 29.98], ['建成', 29.98, 29.98], ['后', 29.98, 29.98])
  let calls = 0
  const samples = voice(15, [[0, 15]])
  const r = await recognizeWindow(
    samples,
    undefined,
    async () =>
      [late(), said(['大坝', 0, 4], ['建成', 4, 7]), said(['后', 0, 2], ['沉积', 2, 5], ['物', 5, 7])][
        calls++
      ] ?? said(),
  )
  assert.equal(text(r), '大坝建成后沉积物')
  assert.ok(r.chunks.every((c) => c.timestamp[0] < 15))
  assert.deepEqual(r.unread, [])
  const none = await recognizeWindow(samples, undefined, async () => late())
  assert.deepEqual(none, { chunks: [], skipped: true, unread: [[0, 15]] })
  // A few late words are lost as well. Their place is marked for listening.
  const some = await recognizeWindow(samples, undefined, async () =>
    said(['大坝', 0, 4], ['建成', 4, 8], ['后', 8, 9.5], ['沉积物', 29.98, 29.98]),
  )
  assert.equal(text(some), '大坝建成后')
  assert.deepEqual(some.unread, [[9.5, 15]])
})

test('voice missed in the middle is read once more without touching its neighbors', async () => {
  const lengths: number[] = []
  const r = await recognizeWindow(voice(20, [[0, 14]]), undefined, async (s) => {
    lengths.push(s.length / HZ)
    return lengths.length === 1
      ? said(['开头', 0, 2], ['结尾', 12, 14])
      : said(['中间', 1, 4], ['内容', 4, 7.5])
  })
  assert.equal(text(r), '开头中间内容结尾')
  assert.equal(lengths.length, 2)
  assert.ok(lengths[1] < 11)
  const times = r.chunks.map((c) => c.timestamp)
  for (let i = 1; i < times.length; i++) assert.ok(times[i][0] >= times[i - 1][1]!)
  assert.deepEqual(r.unread, [])
})

test('a voiced gap that stays empty is marked', async () => {
  let calls = 0
  const samples = voice(20, [[0, 14]])
  const empty = await recognizeWindow(samples, undefined, async () =>
    calls++ ? said() : said(['开头', 0, 2], ['结尾', 12, 14]),
  )
  assert.equal(text(empty), '开头结尾')
  assert.deepEqual(empty.unread, [[2, 12]])
})

test('voice at the end without words is marked for listening', async () => {
  const r = await recognizeWindow(voice(20, [[0, 20]]), undefined, async (s) =>
    s.length === 20 * HZ ? said(['开头', 0, 2]) : said(),
  )
  assert.equal(text(r), '开头')
  assert.deepEqual(r.unread, [[2, 20]])
})

test('silence is never decoded again and a second look cannot add a loop', async () => {
  let calls = 0
  const quiet = voice(20, [
    [0, 2],
    [18, 20],
  ])
  const first = said(['开头', 0, 2], ['结尾', 18, 20])
  assert.equal(text(await recognizeWindow(quiet, undefined, async () => (calls++, first))), '开头结尾')
  assert.equal(calls, 1)
  calls = 0
  const r = await recognizeWindow(voice(20, [[0, 20]]), undefined, async () => (calls++ ? loop() : first))
  assert.equal(text(r), '开头结尾')
  assert.deepEqual(r.unread, [[2, 18]])
})

test('a quiet recording is raised to a usable level, but silence and normal speech are untouched', () => {
  const peak = (s: Float32Array) => s.reduce((n, x) => Math.max(n, Math.abs(x)), 0)
  const quiet = voice(3, [[0, 2]], 0.005)
  assert.ok(peak(audible(quiet)) > 0.05)
  assert.ok(Math.abs(peak(quiet) - 0.005) < 1e-6)
  const normal = voice(2, [[0, 2]], 0.2)
  assert.ok(audible(normal) === normal)
  const hiss = voice(2, [[0, 2]], 0.0005)
  assert.ok(audible(hiss) === hiss)
  // A steady fan is not speech, however quiet the room is.
  let seed = 1
  const fan = Float32Array.from({ length: 3 * HZ }, () => {
    seed = (seed * 16807) % 2147483647
    return 0.02 * (seed / 1073741823.5 - 1)
  })
  assert.ok(audible(fan) === fan)
  // A short loud answer in a quiet window must not be clipped to noise.
  const answer = voice(22, [[0, 22]], 0.007)
  for (let i = 0; i < answer.length; i++) if (Math.floor(i / 1600) % 2) answer[i] /= 4
  answer.set(voice(2, [[0, 2]], 0.1), 10 * HZ)
  assert.ok(peak(audible(answer).subarray(10 * HZ, 12 * HZ)) <= 0.5)
  // Even one second of speech with the usual short breaks in it.
  const brief = voice(22, [[0, 22]], 0.007)
  for (let i = 0; i < brief.length; i++) if (Math.floor(i / 1600) % 2) brief[i] /= 4
  for (const at of [10, 10.25, 10.5, 10.75]) brief.set(voice(0.2, [[0, 0.2]], 0.3), at * HZ)
  assert.ok(peak(audible(brief).subarray(10 * HZ, 11 * HZ)) < 1)
  const knock = quiet.slice()
  knock[100] = 0.9
  assert.ok(peak(audible(knock)) <= 1)
})

test('text without word times is unusable, and its place is marked for review', async () => {
  let calls = 0
  const untimed = { text: '有字', chunks: [] }
  assert.deepEqual(await recognizeWindow(voice(3, [[0, 3]]), undefined, async () => untimed), {
    chunks: [],
    skipped: true,
    unread: [[0, 3]],
  })
  const r = await recognizeWindow(
    voice(20, [[0, 20]]),
    undefined,
    async () =>
      [loop(), untimed, said(['后面', 0, 1], ['的话', 1, 4], ['呢', 4, 7], ['吧', 7, 9])][calls++] ??
      said(),
  )
  assert.equal(text(r), '后面的话呢吧')
  assert.deepEqual(
    r.unread.map((s) => s.map(Math.round)),
    [[0, 9]],
  )
})

test('a raised recording that cannot be read in full is tried once at its own volume', async () => {
  const quiet = voice(12, [[0, 9]], 0.02)
  const raised = (s: Float32Array) => s.some((x) => Math.abs(x) > 0.03)
  const whole = said(['大坝', 0, 4], ['建成', 4, 7], ['后', 7, 9])
  const plain = await recognizeSpeech(quiet, undefined, async (s) => (raised(s) ? loop() : whole))
  assert.equal(text(plain), '大坝建成后')
  assert.deepEqual(plain.unread, [])

  // A second reading that also fails must not replace the words already found.
  let calls = 0
  const partial = await recognizeSpeech(quiet, undefined, async (s) =>
    raised(s) && calls++ === 1 ? said(['大坝', 0, 4]) : loop(),
  )
  assert.equal(text(partial), '大坝')
  assert.ok(partial.unread.length)

  // Readable speech is decoded once.
  calls = 0
  await recognizeSpeech(quiet, undefined, async () => (calls++, whole))
  assert.equal(calls, 1)
})

test('a failed second look never discards the words of the first', async () => {
  // Too short for the tail check, and too quiet and steady for the voice check.
  for (const [seconds, level, count] of [
    [3, 0.1, 1],
    [20, 0.008, 9],
  ]) {
    const samples = new Float32Array(seconds * HZ).fill(level)
    const words = Array.from({ length: count }, (_, i): [string, number, number] => ['字' + i, i, i + 1])
    const first = said(...words, ['丢', 29.98, 29.98])
    for (const later of count === 1 ? [said()] : [said(), said(['字', 0, 1])]) {
      const r = await recognizeSpeech(samples, undefined, async (s) =>
        s.length === samples.length ? first : later,
      )
      assert.equal(r.chunks.length, count)
      assert.deepEqual(r.unread, [[count, seconds]])
    }
  }
})

test('a word stretched over missed voice is read again together with that voice', async () => {
  const samples = voice(20, [[0, 20]])
  const whole = (s: Float32Array) => s.length === samples.length
  const first = said(['开头', 0, 1], ['结尾', 1, 20])
  const steps = Array.from({ length: 5 }, (_, i): [string, number, number] => [
    '后' + i,
    4 + 3 * i,
    7 + 3 * i,
  ])
  // The second look finds the same word again. It must not appear twice.
  const found = await recognizeWindow(samples, undefined, async (s) =>
    whole(s) ? first : said(['结尾', 2, 4], ...steps),
  )
  assert.equal(text(found), '开头结尾后0后1后2后3后4')
  assert.deepEqual(found.chunks[1].timestamp, [3, 5])
  assert.deepEqual(found.unread, [])
  // Otherwise nobody knows which reading is right: keep the first and mark it.
  for (const other of [said(), said(['别的', 0, 2]), loop()]) {
    const kept = await recognizeWindow(samples, undefined, async (s) => (whole(s) ? first : other))
    assert.deepEqual(kept.chunks, first.chunks)
    assert.deepEqual(kept.unread, [[1, 20]])
  }
  // A letter inside another word is not the word, but it may be split up.
  const short = said(['so', 0, 1], [' a', 1, 20])
  const other = await recognizeWindow(samples, undefined, async (s) =>
    whole(s) ? short : said([' Thanks', 0, 3], [' for', 3, 6]),
  )
  assert.deepEqual(other.chunks, short.chunks)
  const split = await recognizeWindow(samples, undefined, async (s) =>
    whole(s) ? first : said(['先', 0, 1], ['结', 1, 2], ['尾。', 2, 3]),
  )
  assert.equal(text(split), '开头先结尾。')
  const middle = await recognizeWindow(samples, undefined, async (s) =>
    whole(s) ? said(['开头', 0, 12], ['结尾', 18, 20]) : said(['开头', 0, 2], ['中间', 3, 17]),
  )
  assert.equal(text(middle), '开头中间结尾')
})

test('a pause filled with steady noise is not read as speech', async () => {
  const samples = voice(
    20,
    [
      [0, 5],
      [15, 20],
    ],
    0.2,
  )
  let seed = 1
  for (let i = 0; i < samples.length; i++) {
    seed = (seed * 48271) % 2147483647
    samples[i] += 0.05 * (seed / 1073741823.5 - 1)
  }
  let calls = 0
  // Whisper often adds the pause to the next word.
  const r = await recognizeWindow(samples, undefined, async () => {
    calls++
    return said(['好', 0, 3], ['吧', 3, 5], ['那么', 5, 15.6], ['开始', 15.6, 20])
  })
  assert.equal(calls, 1)
  assert.deepEqual(r.unread, [])
})

test('a second look adds neither sound effects nor the words around the gap', async () => {
  const samples = voice(20, [[0, 14]])
  const look = (found: Decoded) =>
    recognizeWindow(samples, undefined, async (s) =>
      s.length === samples.length ? said(['开头', 0, 2], ['结尾', 12, 14]) : found,
    )
  const edges = await look(said(['开头。', 0, 0.3], ['中间', 2, 5], ['内容', 5, 8], ['结尾', 9.6, 10]))
  assert.equal(text(edges), '开头中间内容结尾')
  // The same word after a pause is a second take, not an echo.
  assert.equal(text(await look(said(['开头', 2, 5], ['内容', 5, 8]))), '开头开头内容结尾')
  for (const noise of [
    said(['[water', 0, 4], [' running]', 4, 9]),
    said(['(音乐)', 0, 9]),
    said(['♪♪', 0, 9]),
  ]) {
    const r = await look(noise)
    assert.equal(text(r), '开头结尾')
    assert.deepEqual(r.unread, [[2, 12]])
  }
})

test('voice that a second look still leaves out is marked', async () => {
  const samples = voice(20, [[0, 20]])
  const r = await recognizeWindow(samples, undefined, async (s) =>
    s.length === samples.length ? said(['开头', 0, 1], ['结尾', 18, 20]) : said(['中间', 0, 1]),
  )
  assert.equal(text(r), '开头中间结尾')
  assert.deepEqual(r.unread, [[2, 18]])
})

test('halves that cover the recording replace a crowded first pass', async () => {
  const samples = voice(20, [[0, 20]])
  const junk = Array.from({ length: 20 }, (_, i): [string, number, number] => [
    '乱' + i,
    i / 5,
    (i + 1) / 5,
  ])
  const half = said(['一', 0, 2.5], ['二', 2.5, 5], ['三', 5, 7.5], ['四', 7.5, 10])
  const r = await recognizeWindow(samples, undefined, async (s) =>
    s.length === samples.length ? said(...junk) : half,
  )
  assert.equal(text(r), '一二三四一二三四')
})

test('the original volume wins only if it reads more of the same voice', async () => {
  // At its own volume this voice is below the activity threshold.
  const quiet = voice(20, [[0, 17]], 0.008)
  const raised = (s: Float32Array) => s.some((x) => Math.abs(x) > 0.03)
  const r = await recognizeSpeech(quiet, undefined, async (s) =>
    raised(s)
      ? s.length === 20 * HZ
        ? said(['一', 0, 2], ['二', 2, 4], ['三', 4, 6])
        : said()
      : s.length === 20 * HZ
        ? said(['一', 0, 2])
        : said(),
  )
  assert.equal(text(r), '一二三')
  assert.ok(r.unread.length)
})

/** Speech probability for every 32 ms, as the voice detector reports it. */
const activity = (seconds: number, spans: [number, number][]) =>
  Float32Array.from({ length: Math.floor((seconds * HZ) / 512) }, (_, i) =>
    spans.some(([a, b]) => i * 0.032 >= a && i * 0.032 < b) ? 0.9 : 0.02,
  )

test('the voice detector marks a missed passage of one second', async () => {
  const first = said(['开头', 0, 2], ['中间', 3.5, 5], ['结尾', 7, 9])
  const samples = voice(10, [[0, 9]])
  let calls = 0
  const decode = async () => (calls++, first)
  // Voice from 2 to 3.5 s has no words. From 5 to 7 s there is only noise.
  const heard = activity(10, [
    [0, 5],
    [7, 9],
  ])
  const r = await recognizeWindow(samples, undefined, decode, heard)
  assert.deepEqual(r.unread, [[2, 3.5]])
  assert.equal(calls, 1)
  assert.equal(text(r), '开头中间结尾')
  // Without a detector only longer passages can be judged by their volume.
  assert.deepEqual((await recognizeWindow(samples, undefined, async () => first)).unread, [])
})

test('the voice detector finds speech that loud noise hides, also at the end', async () => {
  // Constant noise: the volume alone never shows a voice.
  const samples = Float32Array.from({ length: 20 * HZ }, (_, i) => (i % 2 ? 0.1 : -0.1))
  const first = said(['开头', 0, 2], ['中间', 12, 14])
  let calls = 0
  const r = await recognizeWindow(
    samples,
    undefined,
    async () => (calls++ ? said() : first),
    activity(20, [
      [0, 8],
      [12, 14],
      [16, 18],
    ]),
  )
  assert.equal(text(r), '开头中间')
  assert.deepEqual(r.unread, [
    [2, 12],
    [14, 20],
  ])
})

test('a breath or the edge of a word is not a missed passage', async () => {
  const first = said(['开头', 0, 2], ['结尾', 3.2, 5])
  const heard = activity(6, [
    [0, 2.35],
    [2.6, 2.75],
    [3, 5.4],
  ])
  const r = await recognizeWindow(voice(6, [[0, 5]]), undefined, async () => first, heard)
  assert.deepEqual(r.unread, [])
})

test('recognition continues without a working voice detector', async () => {
  const decode = async () => said(['开头', 0, 2])
  const r = await recognizeSpeech(voice(3, [[0, 2]]), undefined, decode, async () => {
    throw new Error('no detector')
  })
  assert.equal(text(r), '开头')
})
