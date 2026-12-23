import assert from 'node:assert/strict'
import { test } from 'node:test'
import 'fake-indexeddb/auto'
import { buildPlan, edit, gapStatus, initial, tokenize, type Token } from '../src/edl'
import { loadDraft, saveDraft } from '../src/drafts'
import { inspectGaps } from '../src/intake'
import { partialTokens } from '../src/partial'
import type { Track } from '../src/project'
import { localRetakes, refreshSelection, roughAction, roughItems, selectRows } from '../src/rough'

const word = (text: string, start: number) => ({ text, start, end: start + 1, speaker: 'A' })
const quick = (tokens: Token[], threshold = 0.8) =>
  edit(initial(tokens), { type: 'shorten', indices: tokens.map((_, i) => i), threshold, keep: 0.3 })

test('a 180 s hole survives quick shortening, select all and stale AI suggestions until explicitly approved', () => {
  const tokens = tokenize([word('intro', 0), word('outro', 181)], 182)
  const h = initial(tokens)
  const rows = roughItems(tokens)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].reviewFirst, true)
  assert.equal(buildPlan(quick(tokens).tokens, 182).total, 182)
  assert.equal(edit(h, roughAction(rows)), h)
  assert.equal(edit(h, { type: 'shorten', indices: [1], keep: 0.3 }), h)
  assert.equal(edit(h, { type: 'rough', indices: [0, 1], gaps: [], keep: 0.3 }), h)
  const checked = selectRows(new Set(), rows, true)
  assert.equal(checked.size, 0)
  const explicit = selectRows(checked, [rows[0]], true, true)
  assert.equal(explicit.has(rows[0].id), true)
  const action = roughAction(rows, 0.3, { threshold: 0.8, confirmedGaps: [1] })
  const cut = edit(h, action)
  assert.equal(cut.tokens[1].keep, 0.3)
  assert.ok(Math.abs(buildPlan(cut.tokens, 182).total - 2.3) < 1e-7)
  assert.equal(cut.undo.length, 1)
  assert.deepEqual(edit(cut, { type: 'undo' }).tokens, tokens)
})

test('both paths honor thresholds, the five-second review boundary and partial and long tail locks', () => {
  for (const gap of [0.8, 0.81, 5, 5.01, 120, 120.01]) {
    const tokens = tokenize([word('opening', gap), word('closing', gap * 2 + 1)], gap * 3 + 2)
    const quickEdit = quick(tokens)
    const roughEdit = edit(initial(tokens), roughAction(roughItems(tokens), 0.3, { threshold: 0.8 }))
    assert.deepEqual(quickEdit.tokens, roughEdit.tokens)
    for (const i of [0, 2, 4]) {
      const protectedTail = gap > 120 && i === 4
      const status = protectedTail || gap <= 0.8 ? 'skip' : gap > 5 ? 'review' : 'ready'
      assert.equal(gapStatus(tokens[i], 0.8, 0.3), status)
      assert.equal(roughEdit.tokens[i].keep, status === 'ready' ? 0.3 : undefined)
    }
    const explicit = edit(initial(tokens), {
      type: 'rough',
      indices: [],
      gaps: [4],
      keep: 0.3,
      threshold: 0.8,
      confirmedGaps: [4],
    })
    assert.equal(explicit.tokens[4].keep, gap > 0.8 && gap <= 120 ? 0.3 : undefined)
  }
  const h = initial(partialTokens([word('start', 59)], 76, 60))
  const i = h.tokens.length - 1
  assert.equal(h.tokens[i].protected, true)
  assert.equal(edit(h, { type: 'rough', indices: [], gaps: [i], keep: 0.3, confirmedGaps: [i] }), h)
  assert.equal(quick(h.tokens).tokens[i].keep, undefined)
})

test('group and global selection, filtering and cloud reanalysis never grant approval for long gaps', () => {
  const tokens = tokenize([word('First', 0), word('second', 2), word('third', 10)], 19)
  const rows = roughItems(tokens)
  const [short, long, tail] = rows
  const selected = selectRows(new Set(), rows, true)
  assert.deepEqual([...selected], [short.id])
  assert.deepEqual(selectRows(selected, [long], true), selected)
  const next = selectRows(selected, [long], true, true)
  assert.deepEqual([...next], [short.id, long.id])
  assert.deepEqual(refreshSelection([short, long], next, rows), next)
  assert.deepEqual(refreshSelection(rows, selected, rows), selected)
  const cleared = selectRows(next, rows, false)
  assert.equal(cleared.size, 0)
  assert.deepEqual(selectRows(cleared, rows, true), selected)
  const updated = roughItems(tokens, [{ start: 2, end: 4, reason: 'AI retake across long gap' }])
  assert.deepEqual(updated, rows)
  const edited = edit(initial(tokens), roughAction(rows, 0.3, { confirmedGaps: [long.start] }))
  assert.equal(edited.tokens[long.start].keep, 0.3)
  assert.equal(edited.tokens[tail.start].keep, undefined)
})

test('older draft retains its shortened gap and history, but a reset never grants future consent', async () => {
  const file = new File(['test'], 'old.wav')
  const track = {
    duration: 10,
    demo: false,
    title: 'Old',
    hash: 'gap-review',
    name: file.name,
    file,
  } as Track
  const tokens = tokenize([word('First', 0), word('last', 9)], 10)
  // The old app could shorten an eight-second gap with one action.
  const old = initial(tokens.map((t, i) => (i === 1 ? { ...t, keep: 0.3 } : t)))
  old.undo.push({ type: 'shorten', indices: [1], keep: 0.3, prior: [null] })
  await saveDraft('gap-review', 0, track, old)
  const { history } = await loadDraft('gap-review', undefined, undefined, async () => track)
  assert.deepEqual(history, old)
  assert.deepEqual(edit(history, { type: 'undo' }).tokens, tokens)
  const reset = edit(history, { type: 'shorten', indices: [1], keep: 0 })
  assert.deepEqual(reset.tokens, tokens)
  assert.deepEqual(quick(reset.tokens).tokens, tokens)
  assert.equal(edit(reset, roughAction(roughItems(reset.tokens))), reset)
  assert.equal(gapStatus({ ...tokens[1], keep: 1 }, 0.8, 0.3), 'review')
})

test('restart cues match independently of simplified or traditional Chinese transcription', () => {
  for (const [intro, cues] of [
    ['第三个重点', ['我重说一遍', '重新来一遍', '重录一次', '我说错了']],
    ['第三個重點', ['我重說一遍', '重新來一遍', '重錄一次', '我說錯了']],
  ] as const) {
    for (const cue of cues) {
      const tokens = tokenize(
        [word(intro + '是……', 0), word(cue + '，', 1), word(intro + '其實是價格。', 2)],
        3,
      )
      assert.deepEqual(
        localRetakes(tokens).map(({ start, end }) => [start, end]),
        [[0, 1]],
        cue,
      )
    }
  }
})

test('steady room noise is not mistaken for speech, but anything clearly above it is', async () => {
  const rate = 8000
  const seconds = 60
  let x = 5
  const pcm = Float32Array.from({ length: seconds * rate }, () => {
    x = (x * 1103515245 + 12345) % 2147483648
    // About -35 dB. A fan or a cheap microphone.
    return 0.03 * ((2 * x) / 2147483648 - 1)
  })
  const say = (from: number, to: number, level: number) => {
    for (let i = from * rate; i < to * rate; i++)
      pcm[i] += level * Math.sin(i / 7) * (0.6 + 0.4 * Math.sin(i / 300))
  }
  const words = Array.from({ length: 15 }, (_, i) => ({
    text: 'w' + i,
    start: 4 * i,
    end: 4 * i + 2,
    speaker: 'A',
  }))
  for (const w of words) say(w.start, w.end, 0.3)
  // Somebody speaks quietly in the third pause.
  say(10.5, 11.5, 0.08)
  const source = (data: Float32Array) => ({
    sampleRate: rate,
    numberOfChannels: 1,
    length: data.length,
    duration: data.length / rate,
    peaks: new Float32Array(),
    read: async (a: number, b: number) => [data.slice(a, b)],
  })
  const tokens = tokenize(words, seconds)
  const flagged = async (data: Float32Array, list = tokens) =>
    (await inspectGaps(list, source(data))).filter((t) => t.audible).map((t) => t.start)
  assert.deepEqual(await flagged(pcm), [10])
  // With only one or two pauses there is nothing to compare with.
  const few = tokenize(words.slice(0, 2), 8)
  assert.deepEqual(await flagged(pcm.slice(0, 8 * rate), few), [2, 6])
  // Noise that is almost as loud as speech stays marked.
  assert.equal((await flagged(pcm.map((v) => v * 12))).length, 15)
})

/** Twenty pauses of three seconds after three seconds of speech each. */
function scene(
  noise: ((time: number) => number)[],
  replies: { pause: number; dB: number; length?: number }[],
) {
  const rate = 8000
  const count = 20
  let x = 7
  const rms = (dB: number) => 10 ** (dB / 20)
  const planes = noise.map((level) =>
    Float32Array.from({ length: count * 6 * rate }, (_, i) => {
      x = (x * 1103515245 + 12345) % 2147483648
      return rms(level(i / rate)) * Math.sqrt(3) * ((2 * x) / 2147483648 - 1)
    }),
  )
  // Four syllables per second. The volume is that of the loud parts.
  const say = (plane: Float32Array, from: number, length: number, dB: number) => {
    for (let i = 0; i < length * rate; i++)
      plane[Math.round(from * rate) + i] +=
        rms(dB) * Math.SQRT2 * Math.sin(i / 5) * Math.abs(Math.sin((4 * Math.PI * i) / rate))
  }
  const words = Array.from({ length: count }, (_, i) => ({
    ...{ text: 'w' + i, speaker: 'A' },
    ...{ start: 6 * i, end: 6 * i + 3 },
  }))
  for (const w of words) say(planes[0], w.start, 3, -20)
  for (const r of replies) say(planes.at(-1)!, 6 * r.pause + 4, r.length ?? 1.5, r.dB)
  const source = {
    ...{ sampleRate: rate, numberOfChannels: planes.length, length: planes[0].length },
    ...{ duration: count * 6, peaks: new Float32Array() },
    read: async (a: number, b: number) => planes.map((p) => p.slice(a, b)),
  }
  return async () =>
    (await inspectGaps(tokenize(words, count * 6), source))
      .filter((t) => t.audible)
      .map((t) => Math.floor(t.start / 6))
}

test('a quiet reply in a noisy recording is never taken for noise', async () => {
  const steady = (dB: number) => () => dB
  for (const noise of [-44, -40, -34])
    for (const [louder, length] of [
      [3, 1.5],
      [6, 1.5],
      [10, 0.5],
    ]) {
      const replies = [1, 5, 9, 13, 17].map((pause) => ({ pause, dB: noise + louder, length }))
      assert.deepEqual(await scene([steady(noise)], replies)(), [1, 5, 9, 13, 17], `${noise} +${louder} dB`)
    }
  // Somebody speaks in every pause.
  const always = Array.from({ length: 20 }, (_, pause) => ({ pause, dB: -34, length: 1.9 }))
  assert.equal((await scene([steady(-40)], always)()).length, 20)
})

test('noise on one microphone or in one part does not hide a voice in a clean one', async () => {
  const guest = [1, 5, 9].map((pause) => ({ pause, dB: -34 }))
  assert.deepEqual(await scene([() => -38, () => -75], guest)(), [1, 5, 9])
  // The fan is switched off near the end.
  for (const off of [108, 114])
    assert.deepEqual(await scene([(t) => (t < off ? -36 : -75)], [{ pause: 19, dB: -34 }])(), [19])
})

test('a noisy recording is read forward twice, not back and forth for every pause', async () => {
  const rate = 1000
  let x = 3
  const pcm = Float32Array.from({ length: 600 * rate }, () => {
    x = (x * 1103515245 + 12345) % 2147483648
    return 0.03 * ((2 * x) / 2147483648 - 1)
  })
  const words = Array.from({ length: 200 }, (_, i) => ({ ...word('w', 3 * i), end: 3 * i + 1 }))
  let last = 0
  let back = 0
  let total = 0
  const checked = await inspectGaps(tokenize(words, 600), {
    ...{ sampleRate: rate, numberOfChannels: 1, length: pcm.length, duration: 600 },
    peaks: new Float32Array(),
    read: async (a: number, b: number) => {
      if (a < last) back++
      last = b
      total += b - a
      return [pcm.slice(a, b)]
    },
  })
  assert.equal(checked.filter((t) => t.audible).length, 0)
  assert.ok(back <= 1, `${back} times back`)
  assert.ok(total < 2 * pcm.length, `${total / rate} s read`)
})
