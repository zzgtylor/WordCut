import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as loader from '../src/modelParts'
const bytes = ['first', 'next', 'tail']
const list = bytes.map((value) => ({
  size: value.length,
  hash: createHash('sha256').update(value).digest('hex'),
}))
const url = 'https://local.test/editor/models/demo/x.onnx'
test('an interrupted model resumes from verified pieces, never from the incomplete file', async (t) => {
  const store = new Map<string, Response>()
  const cache = {
    match: async (u: string) => store.get(u)?.clone(),
    put: async (u: string, r: Response) => {
      store.set(u, r)
    },
    delete: async (u: string) => store.delete(u),
  }
  const old = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'caches', old)
    else Reflect.deleteProperty(globalThis, 'caches')
  })
  Object.defineProperty(globalThis, 'caches', { value: { open: async () => cache }, configurable: true })
  const requests: number[] = []
  let fail = true
  t.mock.method(globalThis, 'fetch', async (u: string) => {
    const index = list.findIndex((p) => u.endsWith('/' + p.hash))
    requests.push(index)
    return new Response(index === 1 && fail ? 'oops' : bytes[index])
  })
  const start = () => loader.partResponse(url, list)
  await assert.rejects(start().arrayBuffer(), /integrity/)
  assert.deepEqual(requests, [0, 1])
  assert.ok(!store.has(url))
  fail = false
  const resumed = start()
  assert.equal(resumed.headers.get('content-length'), '13')
  assert.equal(await resumed.text(), 'firstnexttail')
  assert.deepEqual(requests, [0, 1, 1, 2])
  await loader.releaseParts(url, list)
  assert.equal(store.size, 0)
})
test('a failed segment request, truncated body or cancellation cannot produce a valid model', async (t) => {
  let bad = new Response('first', { status: 503 })
  t.mock.method(globalThis, 'fetch', async () => bad)
  await assert.rejects(loader.partResponse(url, list).arrayBuffer())
  bad = new Response('f')
  await assert.rejects(loader.partResponse(url, list).arrayBuffer())
  await assert.rejects(loader.partResponse(url, list, AbortSignal.abort()).arrayBuffer(), {
    name: 'AbortError',
  })
  const good = loader.partResponse(url, list.slice(0, 1))
  bad = new Response('first')
  assert.equal(await good.text(), 'first')
})
test('a slow part reports each packet before the integrity check, without exposing unverified bytes', async (t) => {
  const activity: number[] = []
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          start(c) {
            for (const x of ['fi', 'rs', 't']) c.enqueue(new TextEncoder().encode(x))
            c.close()
          },
        }),
      ),
  )
  assert.equal(
    await loader.partResponse(url, list.slice(0, 1), undefined, () => activity.push(1)).text(),
    'first',
  )
  assert.equal(activity.length, 3)
})
test('mobile model preflight needs a complete set of part addresses and never reads the contents', async (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'caches', old)
    else Reflect.deleteProperty(globalThis, 'caches')
  })
  const keys = list.map((x) => ({ url: url + '.parts/' + x.hash }))
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { open: async () => ({ keys: async () => keys }) },
  })
  assert.ok(await loader.partsCached(url, list))
  keys.pop()
  assert.equal(await loader.partsCached(url, list), false)
})
