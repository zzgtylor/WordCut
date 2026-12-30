import { test } from 'node:test'
import assert from 'node:assert/strict'
import { previewPlan } from '../src/repair'
import { createMixer } from '../src/mix'
import { buildPlan, edit, initial, tokenize, type Arrangement, type Token } from '../src/edl'
import { fromTrack, renderTrack } from '../src/sequence'
import type { Track } from '../src/project'
import { planPauseEdit, withWordPauses } from '../src/autoPause'
import type { AudioSource } from '../src/source'
import { makeSheet } from '../src/wordFile'
import { prepareWord } from '../src/wordEdits'

function fixture(before = 1.6, after = 0) {
  const points = [
    ['Today', 0, 1],
    ['um', 1 + before, 1.3 + before],
    ['we', 1.3 + before + after, 2 + before + after],
    ['start.', 3.7 + before + after, 4 + before + after],
  ] as const
  const duration = points[3][2]
  const tokens = tokenize(
    points.map(([text, start, end]) => ({ text, speaker: 'A', start, end })),
    duration,
  )
  const doc = fromTrack(tokens, duration)
  const pcm = [new Float32Array(Math.round(duration * 8000)), new Float32Array(Math.round(duration * 8000))]
  for (const t of tokens)
    if (t.kind === 'word') pcm[0].fill(0.18, Math.round(t.start * 8000), Math.round(t.end * 8000))
  const source: AudioSource = {
    duration,
    numberOfChannels: 2,
    sampleRate: 8000,
    length: pcm[0].length,
    peaks: new Float32Array(32),
    async read(a, b) {
      return pcm.map((c) => c.slice(a, b))
    },
  }
  return { doc, tokens, source, duration, pcm, um: tokens.findIndex((t) => t.text === 'um') }
}

test('deleting a filler tightens only its quiet seam and one undo restores both changes', async () => {
  const { doc, tokens, source, duration, um } = fixture()
  const h = initial(tokens)
  const cut = edit(h, await planPauseEdit(doc, [um, um], source))
  assert.equal(cut.tokens[um].deleted, true)
  assert.equal(cut.tokens[1].keep, 0.3)
  assert.equal(cut.tokens.at(-2), tokens.at(-2))
  assert.ok(Math.abs(buildPlan(cut.tokens, duration).total - (duration - 1.6)) < 1e-7)
  assert.equal(cut.undo.length, 1)
  assert.equal(tokens[1].keep, undefined)
  const undone = edit(cut, { type: 'undo' })
  assert.deepEqual(undone.tokens, tokens)
  assert.deepEqual(edit(undone, { type: 'redo' }).tokens, cut.tokens)
})

test('gaps on either side share a decision and short pauses stay untouched', async () => {
  for (const [left, right, count] of [
    [1, 0, 1],
    [0, 1, 1],
    [0.8, 0, 0],
    [0.45, 0.5, 2],
    [0.4, 0.4, 0],
  ]) {
    const { doc, tokens, source, um } = fixture(left, right)
    const cut = edit(initial(tokens), await planPauseEdit(doc, [um], source))
    assert.equal(cut.tokens.filter((t) => t.keep === 0.3).length, count)
    assert.ok(cut.tokens[um].deleted)
  }
})

test('one syllable on the other channel, unknown samples or a failed read keep the entire gap', async () => {
  for (const mode of [
    'quiet voice',
    'spike',
    'NaN',
    'broken',
    'truncated',
    'missing',
    'downmix',
    'original',
  ]) {
    const { doc, source, um, pcm } = fixture()
    if (mode === 'quiet voice') pcm[1].fill(0.006, 13300, 13800)
    if (mode === 'spike') pcm[1][12003] = 0.2
    if (mode === 'NaN') pcm[0][12123] = NaN
    if (mode === 'broken')
      source.read = async () => {
        throw new Error('gone')
      }
    if (mode === 'truncated') source.read = async () => pcm.map(() => new Float32Array(5))
    if (mode === 'missing') source.read = async (a, b) => [pcm[0].slice(a, b)]
    if (mode === 'downmix') source.downmixed = true
    if (mode === 'original') source.original = { numberOfChannels: 6, sampleRate: 8000, open: () => source }
    assert.deepEqual(await planPauseEdit(doc, [um], source), { type: 'toggle', indices: [um] }, mode)
  }
})

test('skip review flags, deliberate pauses, locks, speaker changes, existing cuts and physical joins', async () => {
  const cases: [number, Partial<Token>][] = [
    [1, { audible: true }],
    [1, { reviewBefore: true }],
    [1, { protected: true }],
    [1, { keep: 0.5 }],
    [1, { trim: { left: 2, right: 0, keep: 0.5 } }],
    [1, { keepSide: 'end' }],
    [1, { waveCut: true }],
    [1, { mediaOnly: true }],
    [1, { deleted: true }],
    [0, { speaker: 'B' }],
    [2, { speaker: 'B' }],
    [3, { speaker: 'B' }],
    [3, { breakBefore: true }],
    [0, { protected: true }],
    [2, { unsure: true }],
    [2, { deleted: true }],
    [2, { protected: true }],
    [2, { leadIn: 0.1 }],
    [3, { reviewBefore: true }],
    [3, { deleted: true }],
  ]
  for (const [index, patch] of cases) {
    const { doc, tokens, source, um } = fixture()
    Object.assign(tokens[index], patch)
    assert.equal((await planPauseEdit(doc, [um], source)).type, 'toggle', JSON.stringify([index, patch]))
  }
  const { doc, source, um, duration } = fixture()
  doc.sequence = [
    { asset: 0, start: 0, end: 1.5 },
    { asset: 1, start: 0, end: duration - 1.5 },
  ]
  assert.equal((await planPauseEdit(doc, [um], source)).type, 'toggle')
  const long = fixture(5.1)
  assert.equal((await planPauseEdit(long.doc, [long.um], long.source)).type, 'toggle')
})

test('Word preview, timed notes and the applied cut agree, with an unmodified alternative', async () => {
  const { doc, tokens, source, um, duration } = fixture()
  const sheet = await makeSheet(doc, ['source A'])
  const rows = sheet.rows.map(({ id, text }) => ({
    id,
    text: text.replace(/\bum\b\s*/, '').trim(),
    ...(text.includes('start')
      ? {
          comments: [
            {
              offset: text
                .replace(/\bum\b\s*/, '')
                .trim()
                .indexOf('start'),
              text: 'note',
            },
          ],
        }
      : {}),
  }))
  const raw = prepareWord(doc, sheet, { key: sheet.key, rows }, [duration])
  assert.ok(raw.next.tokens[um].deleted)
  const result = await withWordPauses(doc, raw, source)
  assert.equal(result.next.tokens[1].keep, 0.3)
  assert.equal(raw.next.tokens[1].keep, undefined)
  assert.ok(Math.abs(raw.total - result.total - 1.3) < 1e-7)
  assert.ok(Math.abs(raw.comments[0].at - result.comments[0].at - 1.3) < 1e-7)
  assert.equal(result.total, buildPlan(result.next.tokens, duration).total)
  assert.deepEqual(
    edit(edit(initial(tokens), { type: 'compose', document: result.next }), { type: 'undo' }).tokens,
    tokens,
  )
  for (const change of [{ moved: true }, { removed: 0 }]) {
    const review = { ...raw, ...change }
    assert.equal(await withWordPauses(doc, review, source), review)
  }
})

test('batch cuts scan the right span, apply the selected settings, and leave the noisy seam alone', async () => {
  const words: [string, number, number][] = [
    ['A', 0, 1],
    ['um', 2, 2.5],
    ['B', 2.5, 3],
    ['oh', 3, 3.5],
    ['C', 5, 6],
    ['uh', 7, 7.5],
    ['D', 7.5, 8],
  ]
  const tokens = tokenize(
    words.map(([text, start, end]) => ({ text, start, end, speaker: 'Host' })),
    8,
  )
  const doc: Arrangement = {
    tokens,
    sequence: [
      { asset: 0, start: 0, end: 3 },
      { asset: 1, start: 8, end: 13 },
    ],
  }
  const { source } = fixture()
  const seen: [number, number][] = []
  const limited = {
    ...source,
    duration: 8,
    length: 64000,
    read: async (a: number, b: number) => {
      seen.push([a, b])
      return [new Float32Array(b - a).fill(a > 46000 ? 0.005 : 0.0006), new Float32Array(b - a)]
    },
  }
  const indices = tokens.flatMap((t, i) => (['um', 'oh', 'uh'].includes(t.text) ? [i] : []))
  const action = await planPauseEdit(doc, indices, limited, { threshold: 0.85, keep: 0.25 })
  const result = edit({ ...initial(tokens), sequence: doc.sequence }, action)
  // Inspect through the word edge. At the kept edge leave 125 - 80 ms (360 frames).
  assert.deepEqual(seen, [
    [8360, 16000],
    [48360, 56000],
  ])
  assert.equal(edit(result, { type: 'undo' }).sequence, doc.sequence)
  assert.deepEqual(
    result.tokens.filter((t) => t.keep).map((t) => [t.start, t.keep]),
    [[1, 0.25]],
  )
  assert.equal(result.tokens.filter((t) => t.deleted).length, 3)
  assert.deepEqual(edit(result, { type: 'undo' }).tokens, tokens)
  assert.equal((await planPauseEdit(doc, indices, limited, { threshold: 1.5, keep: 0.25 })).type, 'toggle')
})

test('explicit edits, old cuts and interrupted reads never trigger surprise changes', async () => {
  const { doc, source, um, tokens, pcm } = fixture(1.1, 0.8)
  pcm[1][21000] = 0.35
  assert.equal((await planPauseEdit(doc, [um], source)).type, 'toggle')
  for (const selection of [[], [0], [1], [um - 1, um, um + 1], [99]]) {
    assert.deepEqual(await planPauseEdit(doc, selection, source), { type: 'toggle', indices: selection })
  }
  assert.equal((await planPauseEdit(doc, [um], source, { threshold: 0.5, keep: 1 })).type, 'toggle')
  const abort = new AbortController()
  const waiting = planPauseEdit(
    doc,
    [um],
    { ...source, read: () => new Promise(() => {}) },
    undefined,
    abort.signal,
  )
  abort.abort()
  await assert.rejects(Promise.resolve(waiting), { name: 'AbortError' })
  assert.equal(
    tokens.some((t) => t.deleted || t.keep),
    false,
  )
})

test('protect quiet speech tails within the full pause crossfade on either edge', async () => {
  for (const time of [1.075, 2.525]) {
    const { doc, source, pcm, um } = fixture()
    const at = Math.round(time * 8000)
    pcm[1].fill(0.011, at - 8, at + 8)
    assert.equal((await planPauseEdit(doc, [um], source)).type, 'toggle')
  }
})

test('the removed word cannot leak through the 15ms mixer handles into an optimized gap', async () => {
  for (const [a, b] of [
    [0, 1.3],
    [1.3, 0],
    [1.3, 1.3],
  ]) {
    const { doc, tokens, um, source, pcm, duration } = fixture(a, b)
    const t = tokens[um]
    // Put a loud, distinctive take hard against the annotated word edges.
    pcm[0].fill(0)
    pcm[1].fill(0.7, Math.round(t.start * 8000), Math.round(t.end * 8000))
    const result = edit(initial(tokens), await planPauseEdit(doc, [um], source))
    const plan = buildPlan(result.tokens, duration)
    const mixer = createMixer(source, plan.clips)
    const [_, right] = await mixer.read(0, mixer.length)
    assert.ok(
      right.every((v) => v === 0),
      'no samples from the deleted take',
    )
    assert.equal(plan.cuts.length, 1)
    const region = previewPlan(plan, 0.7, 1.9)
    const audition = createMixer(source, region.clips)
    assert.ok((await audition.read(0, audition.length))[1].every((v) => v === 0))
    assert.equal(result.undo.length, 1)
    if (a) assert.equal(result.tokens[um - 1].keepSide, 'start')
    if (b) assert.equal(result.tokens[um + 1].keepSide, 'end')
    assert.deepEqual(edit(result, { type: 'undo' }).tokens, tokens)
  }
})

test('newly exposed edges must be quiet right up to the dropped word', async () => {
  for (const [left, right] of [
    [0, 1.3],
    [1.3, 0],
  ]) {
    const { doc, source, um, tokens, pcm } = fixture(left, right)
    const t = tokens[um]
    const when = left ? t.start - 0.024 : t.end + 0.024
    pcm[1][Math.round(when * 8000)] = 0.03
    assert.equal((await planPauseEdit(doc, [um], source)).type, 'toggle')
  }
})

test('ignore sub-millisecond decoder ringing next to removed speech, not activity inside the gap', async () => {
  const { doc, source, um, tokens, pcm } = fixture()
  const end = Math.round(tokens[um].start * source.sampleRate)
  pcm[0][end - 1] = 0.005
  assert.equal((await planPauseEdit(doc, [um], source)).type, 'compose')
  pcm[0][end - 1] = 0.025
  assert.equal((await planPauseEdit(doc, [um], source)).type, 'toggle')
  pcm[0][end - 1] = 0.005
  pcm[0][end - 10] = 0.008
  assert.equal((await planPauseEdit(doc, [um], source)).type, 'toggle')
})

test('isolated resampling overshoot at 3ms is safe, ongoing or internal sound is not', async () => {
  for (const before of [true, false]) {
    const { doc, source, um, tokens, pcm } = before ? fixture() : fixture(0, 1.6)
    const edge = Math.round((before ? tokens[um].start : tokens[um].end) * source.sampleRate)
    const index = (n: number) => (before ? edge - n - 1 : edge + n)
    const action = async () => (await planPauseEdit(doc, [um], source)).type
    pcm[1][index(24)] = 0.00307
    assert.equal(await action(), 'compose')
    pcm[1][index(32)] = 0.00301
    assert.equal(await action(), 'toggle')
    pcm[1][index(32)] = 0
    pcm[1][index(24)] = 0.0035
    assert.equal(await action(), 'toggle')
    pcm[1][index(24)] = 0
    pcm[1][index(40)] = 0.00307
    assert.equal(await action(), 'toggle')
  }
})

test('a pause between two separately dropped fillers must not borrow either filler', async () => {
  const { source, pcm } = fixture()
  const tokens = tokenize(
    [
      { text: 'Today', start: 0, end: 1, speaker: 'A' },
      { text: 'um', start: 1, end: 1.5, speaker: 'A' },
      { text: 'uh', start: 2.6, end: 3.1, speaker: 'A' },
      { text: 'yes', start: 3.1, end: source.duration, speaker: 'A' },
    ],
    source.duration,
  )
  pcm[0].fill(0)
  pcm[1].fill(0.7, 8000, 12000)
  pcm[1].fill(0.7, 20800, 24800)
  const doc = fromTrack(tokens, source.duration)
  const action = await planPauseEdit(doc, [1, 3], source)
  assert.equal(action.type, 'compose')
  const cut = edit(initial(tokens), action)
  assert.equal(cut.tokens[2].keep, 0.3)
  const plan = buildPlan(cut.tokens, source.duration)
  for (const p of [plan, previewPlan(plan, 0.9, 1.4)]) {
    const m = createMixer(source, p.clips)
    const [, right] = await m.read(0, m.length)
    assert.equal(right.filter((v) => v !== 0).length, 0)
  }
})

test('hour-long downmixed stereo preview inspects original stereo channels on demand without full decode, and notifies when verification is impossible', async () => {
  const duration = 3605
  const rate = 8000
  const words = [
    { text: '开场', start: 0, end: 1, speaker: 'A' },
    { text: '刚才', start: 3599, end: 3600, speaker: 'A' },
    { text: '嗯', start: 3600, end: 3600.4, speaker: 'A' },
    { text: '继续', start: 3601.6, end: 3605, speaker: 'A' },
  ]
  const tokens = tokenize(words, duration)
  const doc = fromTrack(tokens, duration)
  const umIdx = tokens.findIndex((t) => t.text === '嗯')
  const gapIdx = tokens.findIndex((t) => t.kind === 'pause' && t.start === 3600.4)
  assert.ok(umIdx > 0 && gapIdx > 0)

  let maxFramesRead = 0
  let openedCount = 0
  let disposedCount = 0
  let rightChannelNoise = 0

  const makeDownmixedStereo = (withOriginal: boolean): AudioSource => ({
    duration,
    sampleRate: rate,
    numberOfChannels: 1,
    length: duration * rate,
    downmixed: true,
    peaks: new Float32Array(256),
    async read(a, b) {
      return [new Float32Array(b - a)]
    },
    ...(withOriginal
      ? {
          original: {
            sampleRate: 16000,
            numberOfChannels: 2,
            open() {
              openedCount++
              return {
                duration,
                sampleRate: 16000,
                numberOfChannels: 2,
                length: duration * 16000,
                peaks: new Float32Array(256),
                dispose() {
                  disposedCount++
                },
                async read(a, b) {
                  maxFramesRead = Math.max(maxFramesRead, b - a)
                  const ch0 = new Float32Array(b - a)
                  const ch1 = new Float32Array(b - a)
                  if (rightChannelNoise) {
                    // Out-of-phase stereo speech (+v / -v) that would cancel in a mono downmix
                    ch0.fill(rightChannelNoise)
                    ch1.fill(-rightChannelNoise)
                  }
                  return [ch0, ch1]
                },
              }
            },
          },
        }
      : {}),
  })

  // 1. Quiet stereo pause on >=1h recording (including through renderTrack audioView) tightens and disposes reader
  const baseTrack = {
    title: 'Long Stereo',
    name: 'long.wav',
    demo: false,
    file: new File([], 'long.wav'),
    duration,
    hash: 'a'.repeat(64),
    buffer: makeDownmixedStereo(true),
    sequence: doc.sequence,
  } as Track
  const rendered = renderTrack([baseTrack], doc.sequence)
  let unverifiedCalls = 0
  const quietAction = await planPauseEdit(doc, [umIdx], rendered.buffer, undefined, undefined, () => {
    unverifiedCalls++
  })
  assert.equal(quietAction.type, 'compose')
  assert.equal(edit(initial(tokens), quietAction).tokens[gapIdx].keep, 0.3)
  assert.equal(unverifiedCalls, 0)
  assert.ok(openedCount >= 1)
  assert.equal(disposedCount, openedCount)
  assert.ok(maxFramesRead > 0 && maxFramesRead <= 3 * 16000, `bounded read: ${maxFramesRead} frames`)

  // 2. Out-of-phase speech on original stereo channels vetoes shortening WITHOUT firing unverified warning
  rightChannelNoise = 0.04
  const noisyAction = await planPauseEdit(doc, [umIdx], rendered.buffer, undefined, undefined, () => {
    unverifiedCalls++
  })
  assert.equal(noisyAction.type, 'toggle')
  assert.equal(unverifiedCalls, 0)
  assert.equal(disposedCount, openedCount)

  // 3. Genuinely unverifiable downmix (no original reader) conservatively keeps pause AND notifies caller
  const unverifiable = makeDownmixedStereo(false)
  const fallbackAction = await planPauseEdit(doc, [umIdx], unverifiable, undefined, undefined, () => {
    unverifiedCalls++
  })
  assert.deepEqual(fallbackAction, { type: 'toggle', indices: [umIdx] })
  assert.equal(unverifiedCalls, 1)
})
