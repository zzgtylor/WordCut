import { test } from 'node:test'
import assert from 'node:assert/strict'
import { plan, exportEdit, roughCut, type Job, type Operation } from '../src/sdk'
import { buildPlan, edit, initial, tokenize } from '../src/edl'
import { captions } from '../src/exports'
import { language } from '../src/i18n'

const words = ['Start.', 'um,', 'Finish.'].map((text, i) => ({
  text,
  start: i,
  end: i + 1,
  speaker: 'Sam',
}))
const source = { name: 'Sample.wav', duration: 3, words, sha256: 'a'.repeat(64) }
const request = (edits: Operation[] = []): Job => ({ version: 1, sources: [source], edits })
const cut: Operation = { op: 'cut', indices: [1] }

test('library, Studio and captions agree exactly on cuts, and inspection does not change the draft', () => {
  const job = request([cut])
  const before = structuredClone(job)
  const lang = language()
  const manual = edit(initial(tokenize(words, 3)), { type: 'toggle', indices: [1] })
  const result = plan(job)
  assert.deepEqual(result.tokens, manual.tokens)
  assert.deepEqual(
    result.clips,
    buildPlan(manual.tokens, 3).clips.map((c) => ({ ...c, asset: 0 })),
  )
  assert.equal(result.duration, 2)
  assert.equal(result.version, 1)
  assert.equal(result.format, 'wordcut-plan')
  assert.equal(result.text, 'Sam: Start. Finish.')
  assert.equal(exportEdit(job, 'srt'), captions(manual.tokens, buildPlan(manual.tokens, 3), 'srt'))
  assert.match(exportEdit(job, 'vtt'), /^WEBVTT/)
  assert.deepEqual(JSON.parse(exportEdit(job, 'plan')), result)
  assert.equal(exportEdit(job, 'txt'), result.text)
  assert.deepEqual(job, before)
  assert.equal(lang, language())
})

test('operations use explicit token IDs including pauses, support undo, redo and non-destructive corrections', () => {
  const edits: Operation[] = [
    cut,
    { op: 'correct', index: 0, to: 'Hello.' },
    { op: 'rename', from: 'Sam', to: 'Guest' },
    { op: 'undo' },
    { op: 'redo' },
  ]
  assert.equal(plan(request(edits)).text, 'Guest: Hello. Finish.')
  assert.equal(plan(request([cut, { op: 'undo' }])).duration, 3)
  assert.equal(plan(request([cut, { op: 'restore', indices: [1] }])).duration, 3)
  assert.equal(plan(request()).suggestions.filter((r) => r.kind === 'filler').length, 1)
  const paused: Job = {
    version: 1,
    sources: [{ ...source, words: [words[0], words[2]] }],
    edits: [{ op: 'shorten', index: 1, keep: 0.25 }],
  }
  assert.equal(plan(paused).duration, 2.25)
  assert.equal(plan(paused).tokens[1].keep, 0.25)
})

test('SRT / VTT cues, multiple sources, paragraph movement, XML and v5 project re-open without a player', () => {
  const captions = '00:00:00.000 --> 00:00:02.000\n<v Guest>再见'
  const second = {
    name: 'Talk & notes.wav',
    duration: 2,
    sha256: 'b'.repeat(64),
    captions: 'WEBVTT\n\n' + captions,
  }
  const job: Job = {
    version: 1,
    title: 'First & second',
    sources: [source, second],
    edits: [{ op: 'reorder', order: [1, 0] }],
  }
  const result = plan(job)
  assert.equal(result.clips[0].asset, 1)
  assert.equal(result.clips[1].offset, 2)
  assert.equal(result.duration, 5)
  assert.equal(result.tokens[0].text, '再见')
  const project = JSON.parse(exportEdit(job, 'edl'))
  assert.equal(project.version, 5)
  const sources = job.sources.map(({ name, sha256, duration }) => ({ name, sha256, duration }))
  const reopened: Job = { version: 1, project, sources }
  assert.deepEqual(plan(reopened).tokens, result.tokens)
  assert.deepEqual(plan(reopened).clips, result.clips)
  assert.throws(() => plan({ ...reopened, sources: [sources[0], sources[0]] }))
  assert.match(exportEdit(job, 'fcpxml', { fps: 25 }), /<fcpxml/)
  assert.match(exportEdit(job, 'xml', { fps: 25 }), /<xmeml/)
  const single: Job = {
    version: 1,
    sources: [{ ...second, captions: '1\n' + captions.replaceAll('.', ',') }],
  }
  assert.equal(plan(single).tokens[0].text, '再见')
})

test('v2 backup is read with matching metadata and can be exchanged as v5', () => {
  const { name, sha256, duration } = source
  const tokens = plan(request([cut])).tokens
  const job: Job = {
    version: 1,
    sources: [{ name, sha256, duration }],
    project: { format: 'wordcut-edl', version: 2, title: 'Old', audio: { name, sha256, duration }, tokens },
  }
  assert.deepEqual(plan(job).tokens, tokens)
  assert.equal(JSON.parse(exportEdit(job, 'edl')).version, 5)
  assert.throws(
    () => exportEdit({ version: 1, sources: [{ ...source, sha256: undefined }] }, 'edl'),
    /sha256/i,
  )
})

test('rejects bad inputs and stale edits instead of silently applying a partial request', () => {
  for (const invalid of [
    {},
    { ...request(), version: 2 },
    { ...request(), unknown: 'no' },
    ...[
      {},
      { ...source, duration: -1 },
      { ...source, words: words.slice().reverse() },
      { ...source, duration: 2 },
      { ...source, words: [{ text: 'bad', start: 0, end: 0 }] },
      { ...source, captions: 'also' },
    ].map((s) => ({ version: 1, sources: [s] })),
    ...[
      { op: 'cut', indices: [-1] },
      { op: 'cut', indices: [0, 3] },
      { op: 'cut', indices: [0, 1, 2] },
      { op: 'shorten', index: 1, keep: 0.3 },
      { op: 'restore', indices: [1] },
      { op: 'undo' },
      { op: 'unknown' },
    ].map((op) => ({ ...request(), edits: [op] })),
  ])
    assert.throws(() => plan(invalid as Job))
  assert.throws(() => plan(request([cut, cut])))
  const overlap = [{ ...words[0], end: 1.5 }, words[1], words[2]]
  assert.throws(() => plan({ ...request([cut]), sources: [{ ...source, words: overlap }] }), /protected/i)
  const gap = { ...source, duration: 12, words: [words[0], { ...words[2], start: 11, end: 12 }] }
  assert.throws(() => plan({ ...request([cut]), sources: [gap] }), /review/i)
  assert.throws(
    () => plan({ ...request([{ op: 'shorten', index: 1, keep: 0.1 }]), sources: [gap] }),
    /review/i,
  )
  assert.equal(
    plan({ ...request([{ op: 'shorten', index: 1, keep: 0.5, reviewed: true }]), sources: [gap] }).duration,
    2.5,
  )
})

test('plan and caption cues use the same seconds and millisecond rounding', () => {
  const result = plan(request([cut]))
  assert.deepEqual(
    result.cues.map((c) => [c.start, c.end]),
    [
      [0, 1],
      [1, 2],
    ],
  )
  assert.match(exportEdit(request([cut]), 'srt'), /00:00:01,000 --> 00:00:02,000/)
  assert.equal(plan({ ...request(), locale: 'zh' }).text, 'Sam　Start. um, Finish.')
})

test('an edited gap can be put back by undo, invalid metadata cannot be made into a backup', () => {
  const doc = { ...source, words: [words[0], words[2]] }
  assert.equal(
    plan({ ...request([{ op: 'shorten', index: 1, keep: 0.2 }, { op: 'undo' }]), sources: [doc] }).duration,
    3,
  )
  assert.throws(() => exportEdit(request(), 'xml', { paths: [] }), /path/)
  assert.throws(() => plan({ version: 1, sources: [{ ...doc, picture: { start: 0, end: 2 } }] }))
  // The Studio subtitle reader permits decoder padding up to 250 ms.
  const subtitles = (ms: number): Job => ({
    version: 1,
    sources: [{ ...doc, words: undefined, captions: '1\n00:00:00,000 --> 00:00:03,' + ms + '\nend' }],
  })
  assert.equal(plan(subtitles(200)).tokens[0].end, 3)
  assert.throws(() => plan(subtitles(251)))
  assert.throws(() => plan({ ...request(), project: { format: 'wordcut-edl', version: 3 } }))
})

test('a linked v5 project retains the saved clock with shorter and longer decoders', () => {
  const project = JSON.parse(exportEdit(request(), 'edl'))
  for (const delta of [-0.01, 0.01, -0.099, 0.099]) {
    const job: Job = {
      version: 1,
      project,
      sources: [{ name: 'renamed.wav', duration: source.duration + delta, sha256: source.sha256 }],
    }
    assert.equal(plan(job).duration, 3)
    assert.equal(JSON.parse(exportEdit(job, 'edl')).assets[0].duration, 3)
    assert.equal(job.sources[0].duration, source.duration + delta)
  }
  for (const delta of [-0.11, 0.11]) {
    assert.throws(() =>
      plan({
        version: 1,
        project,
        sources: [{ name: source.name, duration: source.duration + delta, sha256: source.sha256 }],
      }),
    )
  }
})

test('export frame rates are only accepted for timeline XML', () => {
  for (const format of ['txt', 'srt', 'vtt', 'edl', 'plan'] as const)
    assert.throws(() => exportEdit(request(), format, { fps: 25 }), /fps/i)
  assert.throws(() => exportEdit(request(), 'xml', { fps: 241 }), /fps/i)
  assert.match(exportEdit(request(), 'fcpxml', { fps: 25 }), /<fcpxml/)
})

test('Chapter labels and review flags survive a Studio v5 round trip through the SDK', () => {
  const { name, sha256, duration } = source
  const project = JSON.parse(exportEdit(request([cut]), 'edl'))
  const input: Job = { version: 1, sources: [{ name, sha256, duration }], project }
  project.tokens[0].chapter = '第 1 章 · Intro'
  project.tokens[0].reviewAfter = true
  assert.equal(plan(input).tokens[0].chapter, project.tokens[0].chapter)
  assert.deepEqual(JSON.parse(exportEdit(input, 'edl')).tokens, project.tokens)
  for (const bad of [' ', ' x', 'a'.repeat(121), '\nx', 4]) {
    project.tokens[0].chapter = bad
    assert.throws(() => plan(input))
  }
})

test('source words accept optional boolean reviewAfter and keep the trailing audio protected through plan, roughCut, and v5 reopen', () => {
  const shortTail: Job = {
    version: 1,
    sources: [
      {
        name: 'tail.wav',
        duration: 1.2,
        sha256: 'c'.repeat(64),
        words: [
          { text: 'Keep', start: 0, end: 0.4, speaker: 'Sam' },
          { text: 'um', start: 0.4, end: 1, speaker: 'Sam', reviewAfter: true },
        ],
      },
    ],
  }
  const planned = plan(shortTail)
  assert.equal(planned.tokens[1].reviewAfter, true)
  assert.equal(planned.tokens[2].kind, 'pause')
  assert.equal(planned.tokens[2].reviewBefore, true)

  const cutTail = plan({ ...shortTail, edits: [{ op: 'cut', indices: [1] }] })
  assert.deepEqual(
    cutTail.clips.map((c) => [c.start, c.end]),
    [
      [0, 0.4],
      [1, 1.2],
    ],
  )

  const rough = roughCut(shortTail)
  const roughPlan = plan(rough.job)
  assert.deepEqual(
    roughPlan.clips.map((c) => [c.start, c.end]),
    [
      [0, 0.4],
      [1, 1.2],
    ],
  )

  const edl = JSON.parse(exportEdit(rough.job, 'edl'))
  const reopened = plan({
    version: 1,
    project: edl,
    sources: [{ name: 'tail.wav', duration: 1.2, sha256: 'c'.repeat(64) }],
  })
  assert.deepEqual(reopened.tokens, roughPlan.tokens)
  assert.deepEqual(reopened.clips, roughPlan.clips)

  const longTail: Job = {
    version: 1,
    listened: true,
    sources: [
      {
        name: 'long-tail.wav',
        duration: 3,
        sha256: 'd'.repeat(64),
        words: [
          { text: 'Keep', start: 0, end: 0.4, speaker: 'Sam' },
          { text: 'stop', start: 0.4, end: 1, speaker: 'Sam', reviewAfter: true },
        ],
      },
    ],
  }
  const longRough = roughCut(longTail)
  assert.deepEqual(longRough.applied, [])
  assert.equal(longRough.review.some((r) => r.kind === 'gap' && r.reviewFirst), true)
  assert.equal(plan(longRough.job).duration, 3)

  assert.equal(
    plan({
      version: 1,
      sources: [
        {
          name: 'false-flag.wav',
          duration: 1.2,
          words: [{ text: 'Keep', start: 0, end: 1, speaker: 'Sam', reviewAfter: false }],
        },
      ],
    }).tokens.length,
    1,
  )

  for (const bad of ['true', 1, null, {}]) {
    assert.throws(() =>
      plan({
        version: 1,
        sources: [
          {
            name: 'bad.wav',
            duration: 1.2,
            words: [{ text: 'Keep', start: 0, end: 1, reviewAfter: bad as unknown as boolean }],
          },
        ],
      }),
    )
  }
  assert.throws(() =>
    roughCut({
      version: 1,
      sources: [
        {
          name: 'extra.wav',
          duration: 1.2,
          words: [{ text: 'Keep', start: 0, end: 1, extraFlag: true } as unknown as (typeof words)[number]],
        },
      ],
    }),
  )
})
