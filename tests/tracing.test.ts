import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { traceRun } from '../src/tracing'

const inputs = { model: 'tiny', language: 'auto', duration_s: 4 } as const

function mockPage(t: TestContext, url: string | undefined, enabled: boolean | undefined) {
  for (const [key, value] of Object.entries({
    __WORDCUT_LOCAL_METRICS__: enabled,
    location: url ? new URL(url) : undefined,
  })) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key)
    if (value === undefined) Reflect.deleteProperty(globalThis, key)
    else Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  return t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }))
}

test('no Vite environment: tracing is a no-op even on failure', async (t) => {
  const fetch = mockPage(t, 'http://localhost:5173', undefined)
  assert.equal(await traceRun(inputs, 'error', 10), false)
  assert.equal(fetch.mock.callCount(), 0)
})

test('disabled metrics do not send even on HTTP loopback', async (t) => {
  const fetch = mockPage(t, 'http://localhost:5173', false)
  assert.equal(await traceRun(inputs, 'ok', 10), false)
  assert.equal(fetch.mock.callCount(), 0)
})

for (const host of ['localhost', '127.0.0.1', '[::1]']) {
  test(`enabled metrics send only the origin as referrer on http://${host}`, async (t) => {
    const fetch = mockPage(t, `http://${host}:5173/editor?file=private`, true)
    assert.equal(await traceRun(inputs, 'ok', 10), true)
    assert.equal(fetch.mock.callCount(), 1)
    const [url, init] = fetch.mock.calls[0].arguments
    assert.equal(url, '/__wordcut/metrics')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.mode, 'same-origin')
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.referrerPolicy, 'origin')
  })
}

for (const url of [
  'https://site.invalid',
  'http://site.invalid',
  'http://localhost.other.invalid',
  'http://127.0.0.2',
  'https://localhost:5173',
  undefined,
]) {
  test(`enabled metrics do not send from ${url ?? 'a missing location'}`, async (t) => {
    const fetch = mockPage(t, url, true)
    const result = await traceRun(inputs, 'ok', 10)
    assert.equal(fetch.mock.callCount(), 0)
    assert.equal(result, false)
  })
}
