import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { buildPlan, edit, initial, plan, exportEdit, roughCut } from '../build/wordcut/index.js'
import example from '../examples/two-takes.json' with { type: 'json' }

test('published schemas and the SDK agree that labels require a non-whitespace character', async () => {
  const schema = JSON.parse(await readFile('build/wordcut/job-v1.schema.json', 'utf8'))
  const edl = JSON.parse(await readFile('build/wordcut/edl-v5.schema.json', 'utf8'))
  const source = schema.properties.sources.items.properties
  const word = source.words.items.properties
  const labels = [
    schema.properties.title,
    source.name,
    word.text,
    word.speaker,
    edl.properties.title,
    edl.properties.tokens.items.properties.speaker,
  ]
  for (const text of [' ', '　', '\u00a0  ', ' Hi ', '你好', 'Go now']) {
    const valid = !!text.trim()
    const job = {
      version: 1,
      sources: [{ name: 'a.wav', duration: 1, words: [{ text, start: 0, end: 1 }] }],
    }
    if (valid) assert.doesNotThrow(() => plan(job))
    else assert.throws(() => plan(job))
    for (const field of labels) assert.equal(new RegExp(field.pattern, 'u').test(text), valid, text)
  }
})
test('packaged module has no player and runs the documented example', async () => {
  const result = plan(example)
  assert.equal(result.duration, 3)
  assert.equal(result.clips.length, 2)
  assert.equal(result.text, 'Sam: Keep this.\n\nMei: 好。')
  assert.doesNotMatch(exportEdit(example, 'srt'), /um,/)
  const bundle = await readFile('build/wordcut/index.js', 'utf8')
  assert.doesNotMatch(
    bundle,
    /from ["'](react|node:|mediabunny|@google|@huggingface)|mediaHash.worker|new Worker\(/,
  )
  for (const file of ['job-v1', 'edl-v5']) {
    const schema = JSON.parse(await readFile('build/wordcut/' + file + '.schema.json', 'utf8'))
    assert.match(schema.$schema, /2020-12/)
    assert.equal(schema.additionalProperties, false)
  }
})

test('a rough cut applies only suggestions that need no review, exactly like Studio', () => {
  const at = (text, start, end) => ({ text, start, end, speaker: 'Ana' })
  const words = [
    ...[at('Um,', 0, 0.4), at('welcome', 0.5, 0.9), at('back', 0.9, 1.2), at('everyone.', 1.2, 1.8)],
    // An ordinary long pause, and one that may hide something.
    ...[at('Today', 3.4, 3.8), at('we', 3.8, 3.9), at('talk', 3.9, 4.2), at('about', 4.2, 4.5)],
    ...[at('coffee.', 4.5, 5), at('Thanks.', 15, 15.5)],
  ]
  // "init --listen" has checked the recording for voices.
  const job = { version: 1, listened: true, sources: [{ name: 'a.wav', duration: 16, words }] }
  const before = plan(job)
  const { job: cut, applied, review } = roughCut(job)
  assert.ok(applied.some((s) => s.kind === 'filler'))
  assert.ok(applied.some((s) => s.kind === 'gap'))
  assert.ok(applied.every((s) => !s.reviewFirst))
  assert.ok(review.length && review.every((s) => s.reviewFirst))
  assert.equal(applied.length + review.length, before.suggestions.length)
  // The job can be replayed, and the same selection in Studio gives the same cuts.
  const indices = applied.filter((s) => s.kind !== 'gap').flatMap((s) => [s.start])
  const gaps = applied.filter((s) => s.kind === 'gap').map((s) => s.start)
  const studio = edit(initial(before.tokens), { type: 'rough', indices, gaps, keep: 0.3 })
  const { clips } = buildPlan(studio.tokens, 16)
  assert.deepEqual(
    plan(cut).clips.map((c) => [c.start, c.end]),
    clips.map((c) => [c.start, c.end]),
  )
  // The long pause is still there, and the input was not changed.
  assert.ok(plan(cut).clips.some((c) => c.start < 6 && c.end > 14))
  assert.equal(job.edits, undefined)
  // A second pass has nothing left to do.
  assert.equal(roughCut(cut).applied.length, 0)
  assert.deepEqual(plan(roughCut(cut).job).clips, plan(cut).clips)
  // Undoing every step returns to the beginning.
  const undone = { ...cut, edits: [...cut.edits, ...cut.edits.map(() => ({ op: 'undo' }))] }
  assert.deepEqual(plan(undone).clips, before.clips)
})

test('a rough cut without the recording never shortens a pause, because nobody has listened', () => {
  const words = [
    ...[
      { text: 'Um,', start: 0, end: 0.4 },
      { text: 'hello.', start: 0.5, end: 1 },
    ],
    ...[{ text: 'Goodbye.', start: 3, end: 4 }],
  ]
  const source = { name: 'a.wav', duration: 4, sha256: 'a'.repeat(64) }
  const list = { version: 1, sources: [{ ...source, words }] }
  // A project made from a word list has not been heard either.
  const project = { version: 1, sources: [source], project: JSON.parse(exportEdit(list, 'edl')) }
  for (const unheard of [list, project]) {
    const { job, applied, review } = roughCut(unheard)
    assert.deepEqual(
      applied.map((s) => s.kind),
      ['filler'],
    )
    assert.deepEqual(
      review.map((s) => [s.kind, s.reviewFirst]),
      [['gap', true]],
    )
    assert.match(review[0].reason, /listen/i)
    assert.ok(plan(job).clips.some((c) => c.start <= 1 && c.end >= 3))
  }
})

test('the example for assistants runs as documented', () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['examples/agent-rough-cut.mjs'], {
    encoding: 'utf8',
  })
  assert.equal(status, 0, stderr)
  assert.match(stdout, /Applied: filler/)
  assert.match(stdout, /Please listen: 6 s to 16 s/)
})
