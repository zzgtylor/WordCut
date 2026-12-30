import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPlan, edit, initial, paragraphs, tokenize, transcript, type Token } from '../src/edl'
import {
  capture,
  place,
  relocate,
  removeSelection,
  join,
  fromTrack,
  sequenceLength,
  renderTrack,
  splitPlan,
  validateArrangement,
  rangeOf,
  mappedTime,
} from '../src/sequence'
import type { Track } from '../src/project'
import { captions } from '../src/exports'
import { encodeWav } from '../src/wav'

export function material(id = 0, duration = 3, rate = 8000, channels = 1): Track {
  const hash = String(id + 1).repeat(64),
    name = 'recording' + id + '.wav',
    size = duration * rate
  return {
    name,
    title: name,
    hash,
    duration,
    demo: false,
    file: new File(['audio' + id], name),
    buffer: {
      sampleRate: rate,
      length: size,
      duration,
      numberOfChannels: channels,
      peaks: new Float32Array([0.1, 0.3, 0.6]),
      async read(a, b) {
        assert.ok(a >= 0 && a < b && b <= size, 'read past input')
        return Array.from({ length: channels }, (_, ch) =>
          Float32Array.from(
            { length: b - a },
            (_, i) => (1 + Math.floor((a + i) / rate) + id * 4 + ch) * 0.1,
          ),
        )
      },
    },
  }
}
function doc() {
  return fromTrack(
    tokenize(
      ['Alpha.', 'Beta.', 'Gamma.'].map((text, i) => ({ text, speaker: String(i), start: i, end: i + 1 })),
      3,
    ),
    3,
  )
}
test('moving the last paragraph to the front edits PCM, captions, waveform and script together without touching the original', async () => {
  const original = doc()
  const x = relocate(original, 2, 2, 0)
  assert.deepEqual(
    x.tokens.map((t) => [t.text, t.start]),
    [
      ['Gamma.', 0],
      ['Alpha.', 1],
      ['Beta.', 2],
    ],
  )
  assert.equal(paragraphs(x.tokens).length, 3)
  assert.equal(original.tokens[0].text, 'Alpha.')
  const t = renderTrack([material()], x.sequence)
  assert.equal(t.duration, 3)
  const plan = buildPlan(x.tokens, 3)
  assert.match(captions(x.tokens, plan, 'srt'), /00:00:00,000 --> 00:00:01,000\n\[2\] Gamma./)
  assert.deepEqual(
    splitPlan(x.sequence, plan).map((s) => [s.asset, s.start, s.end, s.offset]),
    [
      [0, 2, 3, 0],
      [0, 0, 2, 1],
    ],
  )
  const samples = (await t.buffer.read(0, 24000))[0]
  assert.deepEqual(
    [4000, 12000, 20000].map((i) => Math.round(samples[i] * 10)),
    [3, 1, 2],
  )
  assert.ok(t.buffer.peaks[2] > t.buffer.peaks[Math.floor(t.buffer.peaks.length * 0.5)])
  assert.equal(mappedTime(x.sequence, 0.25).time, 2.25)
  const wav = await encodeWav(t.buffer, plan.clips)
  const data = new DataView(await wav.arrayBuffer())
  assert.equal(data.byteLength, 48044)
  assert.ok(Math.abs(data.getInt16(44 + 8000, true) / 32768 - 0.3) < 0.001)
})
test('cut, paste, repeat, and undo maintain clip origins, edited gaps and original spelling', () => {
  const start = doc()
  const history = edit(initial(start.tokens), { type: 'correct', index: 1, to: 'Second.' })
  const d = fromTrack(history.tokens, 3)
  const part = capture(d, 1, 1)
  const cut = removeSelection(d, 1, 1)
  assert.deepEqual(
    cut.tokens.map((t) => t.text),
    ['Alpha.', 'Gamma.'],
  )
  const pasted = place(cut, 0, part)
  const twice = place(pasted, pasted.tokens.length, part)
  assert.equal(sequenceLength(twice.sequence), 4)
  assert.deepEqual(
    twice.tokens.map((t) => [t.start, t.text]),
    [
      [0, 'Second.'],
      [1, 'Alpha.'],
      [2, 'Gamma.'],
      [3, 'Second.'],
    ],
  )
  const past = edit(history, { type: 'compose', document: twice })
  const deleted = edit(past, { type: 'toggle', indices: [0] })
  assert.ok(deleted.tokens[0].deleted && !deleted.tokens[3].deleted)
  assert.deepEqual(deleted.sequence, twice.sequence)
  assert.equal(deleted.tokens[3].originalText, 'Beta.')
  const undone = edit(edit(deleted, { type: 'undo' }), { type: 'undo' })
  assert.deepEqual(undone.tokens, history.tokens)
  assert.equal(undone.sequence, undefined)
  assert.equal(edit(undone, { type: 'undo' }).tokens[1].text, 'Beta.')
  assert.deepEqual(edit(undone, { type: 'redo' }).tokens, twice.tokens)
  assert.equal(transcript(twice.tokens).includes('Second.'), true)
})
test('source intervals partition sub-threshold leading/trailing sound, no-op moves do nothing and locked boundaries cannot be split', () => {
  const script = fromTrack(
    tokenize(
      [
        { text: 'A', start: 0.2, end: 0.9, speaker: 'A' },
        { text: 'B', start: 1.1, end: 2.7, speaker: 'A' },
      ],
      3,
    ),
    3,
  )
  assert.deepEqual(rangeOf(script, 0, 0), { start: 0, end: 1.1 })
  assert.deepEqual(rangeOf(script, 1, 1), { start: 1.1, end: 3 })
  assert.equal(relocate(script, 0, 0, 1), script)
  const x = relocate(script, 0, 0, 2)
  assert.ok(Math.abs(sequenceLength(x.sequence) - 3) < 1e-9)
  assert.equal(paragraphs(x.tokens).length, 2)
  assert.throws(() => capture(script, -1, 2))
  assert.throws(() => removeSelection(script, 0, 1))
  const locked = fromTrack(
    tokenize(
      [
        { start: 0, end: 2, text: 'aa', speaker: 'a' },
        { start: 1, end: 1.5, text: 'b', speaker: 'b' },
      ],
      3,
    ),
    3,
  )
  assert.throws(() => capture(locked, 0, 0))
  assert.throws(() => place(locked, 1, script))
  assert.throws(() => place(script, 4, script))
})
test('multiple rates, mono/stereo and overlapping output reads yield identical samples and correct asset ids', async () => {
  const base = material()
  const next = material(1, 3, 16000, 2)
  const both = join([doc(), fromTrack(doc().tokens, 3, 1)])
  const result = renderTrack([base, next], both.sequence)
  assert.equal(result.duration, 6)
  const { buffer } = result
  assert.equal(buffer.numberOfChannels, 2)
  assert.equal(buffer.sampleRate, 16000)
  const split = await buffer.read(46500, 49800)
  const rest = await buffer.read(47900, 49000)
  assert.deepEqual(rest[0], split[0].slice(1400, 2500))
  assert.ok(Math.abs(split[0][30] - 0.3) < 0.001 && Math.abs(split[1][30] - 0.3) < 0.001)
  assert.ok(Math.abs(split[1][2700] - 0.6) < 0.001)
  const edited = both.tokens.slice()
  edited[2] = { ...edited[2], deleted: true }
  const resultPlan = splitPlan(both.sequence, buildPlan(edited, 6))
  assert.deepEqual(
    resultPlan.map((s) => [s.asset, s.start, s.end, s.offset]),
    [
      [0, 0, 2, 0],
      [1, 0, 3, 2],
    ],
  )
  assert.deepEqual(mappedTime(both.sequence, 3), { asset: 1, time: 0, index: 1 })
  assert.ok(mappedTime(both.sequence, 6).time <= 3)
  await assert.rejects(buffer.read(-1, 1))
})
test('a malformed saved sequence cannot select an unknown source or forge ranges or locked cuts', () => {
  const a = doc()
  for (const parts of [
    [],
    [{ asset: 1, start: 0, end: 3 }],
    [{ asset: 0, start: 0, end: 4 }],
    [{ asset: 0, start: 0, end: NaN }],
    [{ asset: 0, start: -1, end: 1 }],
    [{ asset: 0, start: 1, end: 1 }],
  ]) {
    assert.throws(() => validateArrangement({ ...a, sequence: parts }, [3]))
  }
  for (const patch of [
    { protected: true, deleted: true },
    { start: 2 },
    { end: 4 },
    { text: '' },
    { speaker: 3 },
    { kind: 'other' },
    { keep: 2 },
    { deleted: 'true' },
  ]) {
    assert.throws(() =>
      validateArrangement(
        { ...a, tokens: [{ ...a.tokens[0], ...patch } as Token, ...a.tokens.slice(1)] },
        [3],
      ),
    )
  }
  assert.doesNotThrow(() => validateArrangement(a, [3]))
})
test('duplicated sections keep internal removals and map already edited clips across repeats', () => {
  const d = doc()
  d.tokens[1].deleted = true
  const x = place(d, 3, capture(d, 0, 1))
  const plan = buildPlan(x.tokens, 5)
  assert.equal(plan.total, 3)
  assert.deepEqual(
    splitPlan(x.sequence, plan).map((s) => [s.start, s.end]),
    [
      [0, 1],
      [2, 3],
      [0, 1],
    ],
  )
  assert.throws(() => capture(d, 1, 1))
})

import 'fake-indexeddb/auto'
import { projectData, openDocument } from '../src/project'
import { loadDraft, saveDraft, deleteDraft, listDrafts } from '../src/drafts'
import type { History } from '../src/edl'

test('a v5 multi-source project reopens only with verified files, preserves edits and never embeds media', () => {
  const assets = [material(), material(1)]
  const x = join([doc(), fromTrack(doc().tokens, 3, 1)])
  const track = renderTrack(assets, x.sequence)
  const data = JSON.parse(projectData(track, x.tokens))
  assert.equal(data.version, 5)
  assert.equal(data.audio.duration, 3)
  assert.deepEqual(
    data.assets.map((s: { sha256: string }) => s.sha256),
    assets.map((t) => t.hash),
  )
  assert.doesNotMatch(JSON.stringify(data), /\"buffer\"|\"file\"|\"peaks\"/)
  const opened = openDocument(data, assets[0], [assets[1]])
  assert.deepEqual(opened.sequence, x.sequence)
  assert.deepEqual(opened.tokens, x.tokens)
  assert.throws(() => openDocument(data, assets[0]))
  assert.throws(() => openDocument(data, assets[0], [material(2)]))
  assert.throws(() =>
    openDocument({ ...data, sequence: [{ asset: 2, start: 0, end: 6 }] }, assets[0], [assets[1]]),
  )
  assert.throws(() => openDocument({ ...data, sequence: [] }, assets[0], [assets[1]]))
  assert.throws(() => openDocument({ ...data, assets: [] }, assets[0], [assets[1]]))
  assert.throws(() =>
    openDocument({ ...data, assets: [{ ...data.assets[0], duration: 8 }, data.assets[1]] }, assets[0], [
      assets[1],
    ]),
  )
  assert.throws(() =>
    openDocument({ ...data, tokens: [{ ...x.tokens[0], deleted: true, protected: true }] }, assets[0], [
      assets[1],
    ]),
  )
})

test('draft reload preserves structural history in both directions, including pre-move corrections, clip files and stale-write protection', async () => {
  const id = 'document-mix'
  const assets = [material(), material(1)]
  const first = edit(initial(doc().tokens), { type: 'correct', index: 2, to: 'Third.' })
  await saveDraft(id, 0, assets[0], first)
  const left = fromTrack(first.tokens, 3)
  const x = join([relocate(left, 2, 2, 0), fromTrack(doc().tokens, 3, 1)])
  const appended = edit(first, { type: 'compose', document: x })
  const short = edit(appended, { type: 'compose', document: removeSelection(x, 1, 4) })
  const final = edit(short, { type: 'toggle', indices: [1] })
  const save = (r: number, h: History) => saveDraft(id, r, renderTrack(assets, h.sequence), h)
  await save(1, final)
  const load = () =>
    loadDraft(id, undefined, undefined, async (file, _demo, _signal, _progress, hash) => {
      const source = assets.find((t) => t.hash === hash)!
      assert.equal(await file.text(), await source.file.text())
      return { ...source, file }
    })
  const current = await load()
  assert.deepEqual(current.history, final)
  assert.equal(current.track.duration, 3)
  assert.equal(current.extras?.[0].hash, assets[1].hash)
  assert.deepEqual(edit(current.history, { type: 'undo' }).tokens, short.tokens)
  const before = edit(edit(edit(current.history, { type: 'undo' }), { type: 'undo' }), { type: 'undo' })
  assert.deepEqual(before.tokens, first.tokens)
  assert.equal(before.sequence, undefined)
  await save(2, before)
  const prior = await load()
  assert.deepEqual(prior.history, before)
  const next = edit(prior.history, { type: 'redo' })
  assert.deepEqual(next.tokens, x.tokens)
  assert.deepEqual(next.sequence, x.sequence)
  await assert.rejects(save(2, next))
  assert.equal((await listDrafts()).find((d) => d.id === id)?.duration, 3)
  await deleteDraft(id, 3)
  await assert.rejects(load())
})
test('same-length reorder rewrites stored word geometry and restores identity on undo', async () => {
  const base = material(),
    d = doc(),
    x = relocate(d, 2, 2, 0)
  const h = edit(initial(d.tokens), { type: 'compose', document: x })
  await saveDraft('equal', 0, base, initial(d.tokens))
  await saveDraft('equal', 1, renderTrack([base], h.sequence), h)
  const read = () => loadDraft('equal', undefined, undefined, async () => base)
  const loaded = await read()
  assert.deepEqual(loaded.history.tokens, x.tokens)
  const back = edit(loaded.history, { type: 'undo' })
  await saveDraft('equal', 2, base, back)
  assert.deepEqual((await read()).history, back)
  await deleteDraft('equal', 3)
})

import { timelineXml, cues } from '../src/exports'
import { mappedCue } from '../src/videoSync'
import { sourceFrames, videoSettings } from '../src/videoSettings'
import { linesForCaption, activeCues, defaultStyle } from '../src/captionStyle'
test('composition clock samples each output frame once, skipping deletions and jumping backwards for repeats', () => {
  const t = material()
  t.video = { width: 1920, height: 1080, fps: 25 }
  const x = place(doc(), 0, capture(doc(), 2, 2))
  const mix = renderTrack([t], x.sequence)
  const plan = buildPlan(x.tokens, 4)
  const clock = sourceFrames(mix, plan, videoSettings(t.video))
  assert.equal(clock.length, 100)
  assert.deepEqual(
    clock.runs.map((r) => [r.asset, r.source, r.length, r.offset]),
    [
      [0, 50, 25, 0],
      [0, 0, 75, 25],
    ],
  )
  assert.equal(mappedCue(mix, plan, 0.5)?.target, 2.5)
  assert.equal(mappedCue(mix, plan, 1)?.target, 0)
  assert.equal(mappedCue(mix, plan, 1.5)?.target, 0.5)
  assert.equal(mappedCue(mix, plan, 4)?.target, 2.999)
  const xml = timelineXml(mix, plan, 'fcpxml')
  assert.ok(xml.includes('offset="0s" start="2s" duration="1s"'))
  assert.ok(xml.includes('offset="1s" start="0s" duration="3s"'))
  assert.ok(xml.includes('name="recording0.wav" start="0s" duration="3s"'))
})
test('a mixed-media timeline references each original, with no invented video links for sound-only sections', () => {
  const t = material(1, 3, 16000, 2)
  t.video = { width: 640, height: 360, fps: 25 }
  const x = join([doc(), fromTrack(doc().tokens, 3, 1)])
  const mix = renderTrack([material(), t], x.sequence)
  const plan = buildPlan(x.tokens, 6)
  const fcp = timelineXml(mix, plan, 'fcpxml')
  assert.equal(fcp.match(/<asset id=/g)?.length, 2)
  assert.ok(fcp.includes('file:///recording0.wav') && fcp.includes('file:///recording1.wav'))
  assert.equal(fcp.match(/<asset-clip /g)?.length, 2)
  const xml = timelineXml(mix, plan, 'xml')
  assert.equal(xml.match(/<pathurl>/g)?.length, 2)
  assert.equal(xml.match(/<clipitem /g)?.length, 4)
  const ids = new Set([...xml.matchAll(/<clipitem id="(.*?)">/g)].map((m) => m[1]))
  const links = [...xml.matchAll(/<linkclipref>(.*?)<\/linkclipref>/g)].map((m) => m[1])
  assert.ok(links.length >= 9 && links.every((x) => ids.has(x)))
  assert.equal(mappedCue(mix, plan, 2)?.audioOnly, true)
  assert.equal(mappedCue(mix, plan, 3.32)?.asset, 1)
  const cut = buildPlan(
    x.tokens.map((v, i) => (i === 0 ? { ...v, deleted: true } : v)),
    6,
  )
  assert.equal(mappedCue(mix, cut, 0)?.target, 1)
  assert.equal(mappedCue(mix, { total: 0, clips: [], cuts: [] }, 1), null)
  t.picture = { start: 0.2, end: 2.9 }
  assert.throws(() => timelineXml(mix, plan, 'xml'), /黑帧|without picture/)
})
test('caption composition uses edited time, skips clip markers, wraps real glyphs and hides names on request', () => {
  const x = doc()
  x.tokens[0].deleted = true
  x.tokens[2].mediaOnly = true
  const rows = cues(x.tokens, buildPlan(x.tokens, 3))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].start, 0)
  assert.equal(rows[0].end, 1000)
  assert.equal(activeCues(rows, 500, false), 'Beta.')
  assert.equal(activeCues(rows, 500, true), '[1] Beta.')
  assert.equal(activeCues(rows, 1000, true), '')
  const pair = [
    { speaker: 'Host', text: 'Yes', start: 0, end: 4000 },
    { speaker: 'B', text: 'Hi', start: 1200, end: 1800 },
  ]
  assert.equal(activeCues(pair, 2000, true), '[Host] Yes')
  assert.equal(activeCues(pair, 1300, false), 'Yes\nHi')
  const measure = (s: string) => Array.from(s).length
  assert.deepEqual(linesForCaption('甲乙丙丁戊己', 3, measure), ['甲乙丙', '丁戊己'])
  assert.deepEqual(linesForCaption('one two three', 7, measure), ['one two', 'three'])
  assert.deepEqual(linesForCaption('🎵🎵🎵', 2, measure), ['🎵🎵', '🎵'])
  assert.equal(defaultStyle.names, false)
})

import { reorderParagraphs, groupImports, resolveAssets, marker } from '../src/materials'
test('paragraph rearrangement is an exact permutation with stable boundaries even without a speaker change', () => {
  const d = doc()
  const x = reorderParagraphs(d, [2, 0, 1])
  assert.deepEqual(
    x.tokens.map((t) => t.text),
    ['Gamma.', 'Alpha.', 'Beta.'],
  )
  assert.equal(reorderParagraphs(d, [0, 1, 2]), d)
  assert.throws(() => reorderParagraphs(d, [1, 0, 1]))
  assert.throws(() => reorderParagraphs(d, [2, 2]))
  d.tokens[2].protected = true
  assert.throws(() => reorderParagraphs(d, [2, 1, 0]))
})
test('file grouping pairs the correct sidecar, refuses ambiguous scripts and keeps clip placeholders out of subtitles', () => {
  const f = (name: string) => new File(['audio'], name)
  const a = f('A.mp4'),
    s = f('A.srt'),
    b = f('B.wav'),
    v = f('b.VTT')
  assert.deepEqual(groupImports([a, b, v, s]), [
    { file: a, data: s },
    { file: b, data: v },
  ])
  assert.deepEqual(groupImports([a, v]), [{ file: a, data: v }])
  assert.deepEqual(groupImports([b]), [{ file: b }])
  assert.throws(() => groupImports([a, b, f('none.json')]))
  assert.throws(() => groupImports([a, b, s, s]))
  assert.throws(() => groupImports([s]))
  const t = marker(material())
  assert.equal(t.mediaOnly, true)
  assert.equal(t.end, 3)
  assert.equal(cues([t], buildPlan([t], 3)).length, 0)
  assert.equal(transcript([t]), '')
})
test('relinking resolves by verified bytes, can reuse active sources and refuses partial recovery', async () => {
  const a = material(),
    b = material(1)
  const refs = [a, b].map((t) => ({ sha256: t.hash, name: t.name }))
  const options = {
    identify: async (f: File) => (f === a.file ? a.hash : b.hash),
    decode: async (f: File) => (f === a.file ? a : b),
  }
  const ordered = await resolveAssets(refs, [b.file, a.file], [], new AbortController().signal, options)
  assert.deepEqual(
    ordered.map((t) => t.name),
    [a.name, b.name],
  )
  const repeated = await resolveAssets(refs, [], [b, a], new AbortController().signal, options)
  assert.equal(repeated[0], a)
  await assert.rejects(
    resolveAssets(refs, [a.file], [], new AbortController().signal, options),
    /recording1.wav/,
  )
  await assert.rejects(resolveAssets([], [], [], new AbortController().signal, options))
  await assert.rejects(resolveAssets(refs, [a.file], [], AbortSignal.abort(), options), {
    name: 'AbortError',
  })
  await assert.rejects(
    resolveAssets([{ name: 'bad', sha256: 'no' }], [], [], new AbortController().signal, options),
  )
})

test('rearranging a safe suffix preserves two locked paragraphs as a single uninterrupted run', () => {
  const d = fromTrack(
    tokenize(
      [
        { text: 'one', speaker: 'A', start: 0, end: 1.5 },
        { text: 'yes', speaker: 'B', start: 0.7, end: 1 },
        { text: 'two', speaker: 'C', start: 1.5, end: 2.5 },
        { text: 'end', speaker: 'D', start: 2.5, end: 3 },
      ],
      3,
    ),
    3,
  )
  assert.throws(() => reorderParagraphs(d, [1, 0, 2, 3]))
  const result = reorderParagraphs(d, [0, 1, 3, 2])
  assert.deepEqual(result.tokens.slice(0, 2), d.tokens.slice(0, 2))
  assert.ok(result.tokens[0].protected && result.tokens[1].protected)
  assert.deepEqual(
    result.tokens.map((t) => t.text),
    ['one', 'yes', 'end', 'two'],
  )
})

test('structural edits can remember a later focus than the first changed token across both stacks', () => {
  const d = doc()
  const later = removeSelection(d, 2, 2)
  later.tokens[0] = { ...later.tokens[0] }
  const next = edit(initial(d.tokens), { type: 'compose', document: later, focus: 2 })
  const patch = next.undo.at(-1)
  assert.ok(patch?.type === 'splice')
  assert.equal(patch.at, 0)
  assert.equal(patch.focus, 2)
  assert.deepEqual(edit(next, { type: 'undo' }).redo.at(-1), patch)
  const other = edit(initial(d.tokens), { type: 'compose', document: later, focus: -1 }).undo.at(-1)
  assert.ok(other?.type === 'splice')
  assert.equal(other.focus, undefined)
})
test('a reviewed gap keeps both audible ends when clipped, pasted or saved at a document edge', async () => {
  const base = material(0, 8)
  base.buffer.read = async (a, b) => [
    Float32Array.from({ length: b - a }, (_, i) => {
      const t = (a + i) / 8000
      return t >= 6.74 && t < 6.82 ? 0.6 * Math.sin(2 * Math.PI * 440 * t) : 0
    }),
  ]
  const words = tokenize(
    [
      { text: 'A', speaker: 'A', start: 0, end: 1 },
      { text: 'B', speaker: 'A', start: 7, end: 8 },
    ],
    8,
  )
  words[1] = { ...words[1], audible: true, reviewBefore: true }
  const h = edit(initial(words), { type: 'rough', indices: [], gaps: [1], confirmedGaps: [1], keep: 0.3 })
  const doc = fromTrack(h.tokens, 8)
  const ranges = (d: typeof doc) =>
    splitPlan(d.sequence, buildPlan(d.tokens, sequenceLength(d.sequence))).map((s) => [
      Math.round(s.start * 1000),
      Math.round(s.end * 1000),
    ])
  assert.deepEqual(ranges(doc), [
    [0, 1150],
    [6850, 8000],
  ])
  const leading = removeSelection(doc, 0, 0)
  const trailing = removeSelection(doc, 2, 2)
  assert.deepEqual(ranges(leading), [
    [1000, 1150],
    [6850, 8000],
  ])
  assert.deepEqual(ranges(trailing), [
    [0, 1150],
    [6850, 7000],
  ])
  const part = capture(doc, 1, 1)
  assert.deepEqual(ranges(part), [
    [1000, 1150],
    [6850, 7000],
  ])
  assert.deepEqual(ranges(place(leading, 0, part)).slice(0, 2), ranges(part))
  const rendered = renderTrack([base], leading.sequence)
  const wav = await encodeWav(rendered.buffer, buildPlan(leading.tokens, 7).clips)
  assert.ok(new Int16Array(await wav.arrayBuffer(), 44).every((v) => Math.abs(v) < 2))
  const saved = JSON.parse(projectData(rendered, leading.tokens))
  const opened = openDocument(saved, base)
  assert.deepEqual(ranges({ tokens: opened.tokens, sequence: opened.sequence! }), ranges(leading))
  const state = edit(h, { type: 'compose', document: leading })
  await saveDraft('anchored', 0, rendered, state)
  const restored = await loadDraft('anchored', undefined, undefined, async () => base)
  assert.deepEqual(restored.history.tokens, leading.tokens)
  const reset = edit(restored.history, { type: 'shorten', indices: [0], keep: 0 })
  assert.equal(buildPlan(reset.tokens, 7).total, 7)
  assert.deepEqual(edit(reset, { type: 'undo' }).tokens, leading.tokens)
  await deleteDraft('anchored', 1)
})
test('joining independently shortened head and tail gaps never redistributes retained sound', () => {
  const a = fromTrack(tokenize([{ text: 'A', speaker: 'A', start: 0, end: 1 }], 4), 4)
  const b = fromTrack(tokenize([{ text: 'B', speaker: 'B', start: 3, end: 4 }], 4), 4, 1)
  a.tokens[1].keep = 0.4
  b.tokens[0].keep = 0.4
  const joined = join([a, b])
  const clips = splitPlan(joined.sequence, buildPlan(joined.tokens, 8))
  assert.deepEqual(
    clips.map((s) => [s.asset, Math.round(s.start * 1000), Math.round(s.end * 1000)]),
    [
      [0, 0, 1400],
      [1, 2600, 4000],
    ],
  )
})
test('an internal reviewed pause that becomes the last entry is not the original protected tail', async () => {
  const base = material(0, 152)
  const doc = fromTrack(
    tokenize(
      [
        { text: 'A', start: 0, end: 1, speaker: 'A' },
        { text: 'B', start: 151, end: 152, speaker: 'B' },
      ],
      152,
    ),
    152,
  )
  const h = edit(initial(doc.tokens), {
    type: 'rough',
    indices: [],
    gaps: [1],
    confirmedGaps: [1],
    keep: 0.25,
  })
  const d = removeSelection({ ...doc, tokens: h.tokens }, 2, 2)
  const after = edit(h, { type: 'compose', document: d })
  await saveDraft('internal-long', 0, renderTrack([base], d.sequence), after)
  const restored = await loadDraft('internal-long', undefined, undefined, async () => base)
  assert.deepEqual(restored.history.tokens, after.tokens)
  assert.equal(buildPlan(restored.history.tokens, 151).total, 1.25)
  await deleteDraft('internal-long', 1)
})
test('real long untranscribed source tails stay locked even if a v5 file tries to remove the flag', () => {
  const tail = fromTrack(tokenize([{ text: 'A', start: 0, end: 1, speaker: 'A' }], 152), 152)
  assert.doesNotThrow(() => validateArrangement(tail, [152]))
  tail.tokens[1] = { ...tail.tokens[1], deleted: true, protected: false }
  assert.throws(() => validateArrangement(tail, [152]))
  const x = join([tail, doc()])
  assert.throws(() => validateArrangement(x, [152]))
})

test('small roundoff at a non-terminal overlapping word does not invalidate a pasted draft', async () => {
  const original = material(0, 1.2)
  const d = fromTrack(
    tokenize(
      [
        [0, 0.3],
        [0.3, 0.9],
        [0.9, 1.2],
        [0.95, 1],
      ].map(([start, end], i) => ({ start, end, text: 's' + i, speaker: 'A' })),
      1.2,
    ),
    1.2,
  )
  const arrangement = place(d, 1, capture(d, 1, 1))
  const h = edit(initial(d.tokens), { type: 'compose', document: arrangement })
  await saveDraft('decimal-clips', 0, renderTrack([original], arrangement.sequence), h)
  const restored = await loadDraft('decimal-clips', undefined, undefined, async () => original)
  assert.deepEqual(restored.history.tokens, h.tokens)
  await deleteDraft('decimal-clips', 1)
})
test('a missing long pause or a damaged redo side of a splice cannot bypass overlap guards', async () => {
  const d = fromTrack(
    tokenize(
      [
        { start: 0, end: 1, text: 'A', speaker: 'A' },
        { start: 1, end: 2, text: 'B', speaker: 'A' },
      ],
      152,
    ),
    152,
  )
  d.tokens.pop()
  d.tokens[1].deleted = true
  assert.throws(() => validateArrangement(d, [152]))
  d.tokens[1] = { ...d.tokens[1], start: 151, end: 152 }
  assert.throws(() => validateArrangement(d, [152]))
  const source = material(0, 4)
  const overlap = fromTrack(
    tokenize(
      [
        { start: 0, end: 3, text: 'one', speaker: 'A' },
        { start: 1, end: 2, text: 'two', speaker: 'B' },
        { start: 3, end: 4, text: 'last', speaker: 'A' },
      ],
      4,
    ),
    4,
  )
  const arranged = place(overlap, 0, capture(overlap, 2, 2))
  const h = edit(initial(overlap.tokens), { type: 'compose', document: arranged })
  const patch = h.undo[0]
  if (patch.type !== 'splice') assert.fail()
  patch.after = structuredClone(patch.after)
  patch.after[1].deleted = true
  delete patch.after[1].protected
  await saveDraft('broken-splice', 0, renderTrack([source], arranged.sequence), h)
  await assert.rejects(loadDraft('broken-splice', undefined, undefined, async () => source))
  await deleteDraft('broken-splice', 1)
})

test('rounding a repeated complete file never asks MP4 or either XML format for a frame after EOF', () => {
  for (const fps of [23.976, 25, 30, 59.94]) {
    const t = material(0, 1.01)
    t.video = { fps, width: 640, height: 360 }
    const settings = videoSettings(t.video)
    const sequence = Array.from({ length: 25 }, () => ({ asset: 0, start: 0, end: 1.01 }))
    const mix = renderTrack([t], sequence)
    const plan = buildPlan([], mix.duration)
    const clock = sourceFrames(mix, plan, settings)
    const limit = Math.round(t.duration * settings.fps)
    let cursor = 0
    for (const run of clock.runs) {
      assert.equal(run.offset, cursor)
      assert.ok(run.source >= 0 && run.source + run.length <= limit, JSON.stringify(run))
      cursor += run.length
    }
    assert.equal(cursor, Math.round(25 * 1.01 * settings.fps))
    assert.doesNotThrow(() => timelineXml(mix, plan, 'fcpxml', { fps }))
    assert.doesNotThrow(() => timelineXml(mix, plan, 'xml', { fps }))
  }
})
test('a fractional picture-only selection can fill the cumulative frame without pulling from its audio-only lead', () => {
  const t = material(0, 2)
  t.video = { fps: 30, width: 1280, height: 720 }
  t.picture = { start: 0.3, end: 1.31 }
  const mix = renderTrack(
    [t],
    [
      { asset: 0, start: 0.3, end: 1.31 },
      { asset: 0, start: 0.3, end: 1.31 },
    ],
  )
  const plan = buildPlan([], mix.duration)
  const clock = sourceFrames(mix, plan, videoSettings(t.video))
  assert.equal(clock.length, 61)
  assert.ok(clock.runs.every((r) => r.source >= 9 && r.source + r.length <= 39))
  assert.doesNotThrow(() => timelineXml(mix, plan, 'xml'))
  const real = renderTrack([t], [{ asset: 0, start: 0.1, end: 1.31 }])
  assert.throws(() => timelineXml(real, buildPlan([], real.duration), 'xml'), /黑帧|without picture/)
})

test('a sub-threshold lead-in belongs to its own asset through rearrangement, capture, deletion and draft restore', async () => {
  const first = material(0, 3),
    second = material(1, 3)
  const a = fromTrack(tokenize([{ speaker: 'A', start: 0, end: 2.9, text: 'A.' }], 3), 3)
  const b = fromTrack(tokenize([{ speaker: 'B', start: 0.25, end: 3, text: 'B.' }], 3), 3, 1)
  const x = join([a, b])
  assert.equal(x.tokens[1].start, 3.25)
  assert.deepEqual(rangeOf(x, 0, 0), { start: 0, end: 3 })
  assert.deepEqual(capture(x, 1, 1).sequence, b.sequence)
  assert.deepEqual(removeSelection(x, 1, 1).sequence, a.sequence)
  assert.deepEqual(reorderParagraphs(x, [1, 0]).sequence, [...b.sequence, ...a.sequence])
  assert.deepEqual(buildPlan(edit(initial(x.tokens), { type: 'toggle', indices: [0] }).tokens, 6).cuts, [
    { start: 0, end: 3 },
  ])
  assert.deepEqual(buildPlan(edit(initial(x.tokens), { type: 'toggle', indices: [1] }).tokens, 6).cuts, [
    { start: 3, end: 6 },
  ])
  const h = edit(initial(a.tokens), { type: 'compose', document: x })
  const track = renderTrack([first, second], x.sequence)
  const json = openDocument(JSON.parse(projectData(track, x.tokens)), first, [second])
  assert.deepEqual(rangeOf({ ...x, tokens: json.tokens }, 0, 0), { start: 0, end: 3 })
  await saveDraft('head', 0, track, h)
  const loaded = await loadDraft('head', undefined, undefined, async (file) =>
    file.name === first.name ? first : second,
  )
  assert.deepEqual(rangeOf({ ...x, tokens: loaded.history.tokens }, 1, 1), { start: 3, end: 6 })
  await deleteDraft('head', 1)
})

test('a deleted paragraph opener cannot bridge two source recordings in plain text and captions', () => {
  const a = fromTrack(tokenize([{ speaker: 'Alice', text: 'One', start: 0, end: 1 }], 1), 1)
  const b = fromTrack(
    tokenize(
      [
        { speaker: 'Alice', text: 'Cut', start: 0, end: 1 },
        { speaker: 'Alice', text: 'Two', start: 1, end: 2 },
      ],
      2,
    ),
    2,
    1,
  )
  const d = join([a, b])
  d.tokens[1].deleted = true
  const p = buildPlan(d.tokens, 3)
  assert.equal(transcript(d.tokens).split('\n\n').length, 2)
  assert.deepEqual(
    cues(d.tokens, p).map((c) => c.text),
    ['One', 'Two'],
  )
})

test('a v5 draft retains each verified source clock through another edit, save, undo and JSON backup', async () => {
  const id = 'v5-clock-drift'
  const original = [material(), material(1)]
  const merged = join([doc(), fromTrack(doc().tokens, 3, 1)])
  const history = { ...initial(merged.tokens), sequence: merged.sequence }
  await saveDraft(id, 0, renderTrack(original, merged.sequence), history)
  const shorter = material(0, 2.99),
    longer = material(1, 3.01)
  const read = () =>
    loadDraft(id, undefined, undefined, async (file) => (file.name === shorter.name ? shorter : longer))
  try {
    const loaded = await read()
    const sources = [loaded.track, ...loaded.extras!]
    assert.deepEqual(
      sources.map((t) => t.duration),
      [3, 3],
    )
    assert.deepEqual(
      sources.map((t) => t.buffer.duration),
      [2.99, 3.01],
    )
    const edited = edit(loaded.history, { type: 'toggle', indices: [1] })
    const view = renderTrack(sources, edited.sequence)
    const backup = JSON.parse(projectData(view, edited.tokens))
    assert.deepEqual(
      backup.assets.map((a: Track) => a.duration),
      [3, 3],
    )
    assert.deepEqual(openDocument(backup, shorter, [longer]).assetDurations, [3, 3])
    await saveDraft(id, 1, view, edited)
    const again = await read()
    assert.deepEqual(edit(again.history, { type: 'undo' }).tokens, history.tokens)
    await assert.rejects(
      loadDraft(id, undefined, undefined, async (file) =>
        file.name === shorter.name ? material(0, 2.88) : longer,
      ),
    )
  } finally {
    await deleteDraft(id, (await listDrafts()).find((r) => r.id === id)!.revision)
  }
})

test('decoder padding past EOF is silent, including reads which straddle the last sample', async () => {
  for (const sampleRate of [8000, 16000]) {
    const a = material(0, 2.99, 8000)
    const view = renderTrack(
      [a, material(1, 1, sampleRate)],
      [
        { asset: 1, start: 0, end: 1 },
        { asset: 0, start: 0, end: 3 },
      ],
    )
    const first = Math.round(3.98 * sampleRate),
      end = 4 * sampleRate,
      actualEnd = Math.round(3.99 * sampleRate)
    const [combined] = await view.buffer.read(first, end)
    const [padding] = await view.buffer.read(actualEnd, end)
    assert.ok(combined[0] > 0)
    assert.ok(padding.every((s) => s === 0))
    assert.deepEqual(combined.slice(actualEnd - first), padding)
  }
})

test('quota on a new clip only requires relinking that clip and preserves the cached original', async (t) => {
  const { fingerprint } = await import('../src/project')
  const assets = [material(), material(1)]
  for (const a of assets) a.hash = await fingerprint(a.file)
  const id = 'add-at-quota'
  const first = initial(doc().tokens)
  await saveDraft(id, 0, assets[0], first)
  const x = join([fromTrack(first.tokens, 3), fromTrack(doc().tokens, 3, 1)])
  const h = edit(first, { type: 'compose', document: x })
  const put = IDBObjectStore.prototype.put
  let attempts = 0
  t.mock.method(
    IDBObjectStore.prototype,
    'put',
    function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name === 'media') {
        attempts++
        throw new DOMException('full', 'QuotaExceededError')
      }
      return put.apply(this, args)
    },
  )
  const track = renderTrack(assets, h.sequence)
  await saveDraft(id, 1, track, h)
  await saveDraft(id, 2, track, h)
  assert.equal(attempts, 1)
  assert.deepEqual((await listDrafts()).find((row) => row.id === id)?.external, [1])
  const loaded = await loadDraft(
    id,
    undefined,
    undefined,
    async (file) => {
      const hash = await fingerprint(file)
      const original = assets.find((a) => a.hash === hash)!
      return { ...original, file }
    },
    true,
    [assets[1].file],
  )
  assert.deepEqual(loaded.history, h)
  assert.equal(loaded.extras?.length, 1)
  assert.deepEqual(edit(loaded.history, { type: 'undo' }).tokens, first.tokens)
  await deleteDraft(id, 3)
})

test('a new multi-source draft reuses a shared primary even when its second file exceeds quota', async (t) => {
  const { fingerprint } = await import('../src/project')
  const assets = [material(), material(1)]
  for (const a of assets) a.hash = await fingerprint(a.file)
  const first = initial(doc().tokens)
  await saveDraft('shared-main', 0, assets[0], first)
  const x = join([fromTrack(first.tokens, 3), fromTrack(doc().tokens, 3, 1)])
  const h = edit(first, { type: 'compose', document: x })
  const put = IDBObjectStore.prototype.put
  t.mock.method(
    IDBObjectStore.prototype,
    'put',
    function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name === 'media') throw new DOMException('full', 'QuotaExceededError')
      return put.apply(this, args)
    },
  )
  const id = 'more-than-space'
  await saveDraft(id, 0, renderTrack(assets, h.sequence), h)
  assert.deepEqual((await listDrafts()).find((r) => r.id === id)?.external, [1])
  await deleteDraft('shared-main', 1)
  const restored = await loadDraft(
    id,
    undefined,
    undefined,
    async (file) => {
      const hash = await fingerprint(file)
      return { ...assets.find((a) => a.hash === hash)!, file }
    },
    false,
    [assets[1].file],
  )
  assert.deepEqual(restored.history, h)
  await deleteDraft(id, 1)
})

test('MP4 preflight follows rendered frames, excluding removed pictures and duplicate and audio-only sources', async () => {
  const { exportVideoFiles } = await import('../src/videoCheck')
  const video = { width: 1280, height: 720, fps: 30 }
  const a = { ...material(0, 2), video },
    b = { ...material(1, 2), video },
    voice = material(2, 2)
  const sequence = [0, 1, 2, 1].map((asset) => ({ asset, start: 0, end: 2 }))
  const track = renderTrack([a, b, voice], sequence)
  const words = tokenize(
    sequence.map(({ asset }, i) => ({ text: 'clip' + asset, start: i * 2, end: i * 2 + 2, speaker: 'A' })),
    8,
  )
  const plan = (omit: number[]) =>
    buildPlan(
      words.map((t, i) => ({ ...t, deleted: omit.includes(i) })),
      8,
    )
  assert.deepEqual(exportVideoFiles(track, plan([])), [a.file, b.file])
  assert.deepEqual(exportVideoFiles(track, plan([0])), [b.file])
  assert.deepEqual(exportVideoFiles(track, plan([0, 1, 3])), [])
  assert.equal(exportVideoFiles(track, plan([0, 1, 2, 3])), undefined)
  assert.equal(exportVideoFiles(voice, plan([])), undefined)
  assert.deepEqual(
    exportVideoFiles(a, buildPlan(tokenize([{ text: 'hello', start: 0, end: 2, speaker: 'A' }], 2), 2)),
    [a.file],
  )
  const sliver = renderTrack(
    [a, b],
    [
      { asset: 0, start: 0, end: 0.001 },
      { asset: 1, start: 0, end: 2 },
    ],
  )
  assert.deepEqual(
    exportVideoFiles(
      sliver,
      buildPlan(tokenize([{ text: 'all', speaker: 'A', start: 0, end: 2.001 }], 2.001), 2.001),
    ),
    [b.file],
  )
})

test('a half-frame tail left by a cut never crashes export preflight', async () => {
  const { exportVideoFiles } = await import('../src/videoCheck')
  const a = { ...material(0, 2), video: { width: 1280, height: 720, fps: 25 } }
  const track = renderTrack([a], [{ asset: 0, start: 0, end: 2 }])
  const plan = (time: number) => ({
    clips: [{ start: 0, end: time, offset: 0 }],
    cuts: [{ start: time, end: 2 }],
    total: time,
  })
  for (const source of [track, a]) {
    assert.deepEqual(exportVideoFiles(source, plan(0.02)), [])
    assert.deepEqual(exportVideoFiles(source, plan(0.02001)), [a.file])
  }
})

test('capture, cut and relocate keep sub-threshold reviewBefore gaps with the following word', () => {
  const doc = fromTrack(
    tokenize(
      [
        { text: 'First', start: 0, end: 0.6, speaker: 'A' },
        { text: 'Second', start: 0.9, end: 1.5, speaker: 'A', reviewBefore: true },
        { text: 'Third', start: 1.5, end: 2, speaker: 'A' },
      ],
      2,
    ),
    2,
  )
  const copied = capture(doc, 0, 0)
  const kept = removeSelection(doc, 0, 0)
  assert.deepEqual(copied.sequence, [{ asset: 0, start: 0, end: 0.6 }])
  assert.deepEqual(kept.sequence, [{ asset: 0, start: 0.6, end: 2 }])
  assert.deepEqual(
    kept.tokens.map((t) => t.text),
    ['Second', 'Third'],
  )
  assert.ok(Math.abs((kept.tokens[0].leadIn ?? 0) - 0.3) < 1e-7)
  assert.doesNotThrow(() => validateArrangement(kept, [2]))

  const moved = relocate(doc, 1, 1, 0)
  assert.deepEqual(moved.sequence, [
    { asset: 0, start: 0.6, end: 1.5 },
    { asset: 0, start: 0, end: 0.6 },
    { asset: 0, start: 1.5, end: 2 },
  ])
  assert.doesNotThrow(() => validateArrangement(moved, [2]))

  const base = material(0, 2)
  const rendered = renderTrack([base], kept.sequence)
  const reopened = openDocument(JSON.parse(projectData(rendered, kept.tokens)), base)
  assert.deepEqual(reopened.sequence, kept.sequence)
})

test('sub-threshold head and tail review pauses stay out of cut clipboard and survive V5 reopen', () => {
  const head = fromTrack(
    tokenize(
      [
        { text: 'stop', start: 0.25, end: 1.05, speaker: 'A', reviewBefore: true },
        { text: 'here', start: 1.05, end: 2, speaker: 'A' },
      ],
      2,
    ),
    2,
  )
  assert.equal(head.tokens[0].kind, 'pause')
  assert.deepEqual(capture(head, 1, 1).sequence, [{ asset: 0, start: 0.25, end: 1.05 }])
  const headKept = removeSelection(head, 1, 1)
  assert.deepEqual(headKept.sequence, [
    { asset: 0, start: 0, end: 0.25 },
    { asset: 0, start: 1.05, end: 2 },
  ])
  assert.doesNotThrow(() => validateArrangement(headKept, [2]))

  const tail = fromTrack(
    tokenize(
      [
        { text: 'keep', start: 0, end: 1, speaker: 'A' },
        { text: 'stop', start: 1, end: 1.75, speaker: 'A', reviewAfter: true },
      ],
      2,
    ),
    2,
  )
  assert.equal(tail.tokens.at(-1)?.kind, 'pause')
  assert.deepEqual(capture(tail, 1, 1).sequence, [{ asset: 0, start: 1, end: 1.75 }])
  const tailKept = removeSelection(tail, 1, 1)
  assert.deepEqual(tailKept.sequence, [
    { asset: 0, start: 0, end: 1 },
    { asset: 0, start: 1.75, end: 2 },
  ])
  assert.doesNotThrow(() => validateArrangement(tailKept, [2]))
})
