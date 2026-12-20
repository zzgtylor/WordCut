import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { plan, exportEdit } from '../build/wordcut/index.js'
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
