import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { readdir, readFile } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'
import { hashWorker, mp3Worker, speechWorker, voiceWorker } from '../src/workers'

function replaceWorker(t: TestContext, value: unknown) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value })
  t.after(() => {
    if (prev) Object.defineProperty(globalThis, 'Worker', prev)
    else Reflect.deleteProperty(globalThis, 'Worker')
  })
}

function record(t: TestContext) {
  const started: { script: string; options: unknown; worker: object }[] = []
  replaceWorker(
    t,
    class {
      constructor(script: string | URL, options: unknown) {
        started.push({ script: String(script), options, worker: this })
      }
    },
  )
  return started
}

for (const [name, start] of Object.entries({
  localAsr: speechWorker,
  voicePrint: voiceWorker,
  mediaHash: hashWorker,
  mp3: mp3Worker,
}))
  test(`the ${name} task starts from memory, where it inherits the rules of the page`, async (t) => {
    const started = record(t)
    const worker = start()
    assert.equal(started.length, 1)
    assert.equal(worker, started[0].worker)
    assert.deepEqual(started[0].options, { type: 'module' })
    assert.match(started[0].script, /^blob:/)
    const loader = resolveObjectURL(started[0].script)!
    assert.equal(loader.type, 'text/javascript')
    const script = new URL(`../src/${name}.worker.ts`, import.meta.url).href
    assert.equal(await loader.text(), `import ${JSON.stringify(script)}`)
  })

test('starting a task again reuses its line in memory', (t) => {
  const started = record(t)
  speechWorker()
  mp3Worker()
  speechWorker()
  const [speech, mp3, again] = started.map((s) => s.script)
  assert.match(speech, /^blob:/)
  assert.equal(again, speech)
  assert.notEqual(mp3, speech)
})

test('a browser that refuses background tasks still says so', (t) => {
  replaceWorker(
    t,
    class {
      constructor() {
        throw new DOMException('blocked', 'SecurityError')
      }
    },
  )
  assert.throws(speechWorker, { name: 'SecurityError' })
})

test('every background task starts in one place', async () => {
  const elsewhere: string[] = []
  for (const file of await readdir('src', { recursive: true })) {
    if (!/\.tsx?$/.test(file) || file === 'workers.ts') continue
    if (/new ((globalThis|self|window)\.)?(Shared)?Worker\(/.test(await readFile('src/' + file, 'utf8')))
      elsewhere.push(file)
  }
  assert.deepEqual(elsewhere, [])
})
