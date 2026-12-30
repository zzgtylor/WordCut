import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RenderSession, type BrowserBinding, type Socket } from '../cloud/browser'
import worker from '../cloud/worker'

test('charging starts after the allowance check, old tab loads are ignored and CDP uses arguments', async () => {
  const output: string[] = []
  const requests: any[] = []
  let loaded = false
  const events = new EventTarget()
  const message = (value: object) =>
    events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }))
  const socket = Object.assign(events, {
    accept: () => {},
    close: () => {
      output.push('closed')
    },
    send: (json: string) => {
      const { id, method, params } = JSON.parse(json)
      requests.push({ method, params })
      const result: Record<string, unknown> = {
        'Target.createTarget': { targetId: 'target' },
        'Target.attachToTarget': { sessionId: 'frame' },
        'Page.navigate': { loaderId: 'content' },
        'Runtime.evaluate': { result: loaded ? { objectId: 'engine' } : {} },
        'Runtime.callFunctionOn': { result: { value: { data: 13 } } },
      }
      if (method === 'Page.navigate') {
        message({ sessionId: 'frame', method: 'Page.loadEventFired' })
        message({
          sessionId: 'frame',
          method: 'Page.lifecycleEvent',
          params: { loaderId: 'blank', name: 'load' },
        })
        setTimeout(() => {
          loaded = true
          message({
            sessionId: 'frame',
            method: 'Page.lifecycleEvent',
            params: { loaderId: 'content', name: 'load' },
          })
        }, 5)
      }
      message({ id, result: result[method] ?? {} })
    },
  }) as unknown as Socket
  const stages: string[] = []
  const api: BrowserBinding = {
    async fetch(url, init) {
      stages.push(url.endsWith('/limits') ? 'limits' : init?.method === 'POST' ? 'create' : 'connect')
      if (url.endsWith('/limits'))
        return Response.json({
          activeSessions: [],
          usedBrowserTimeSeconds: 1,
          allowedBrowserAcquisitions: 1,
        })
      if (init?.method === 'POST') return Response.json({ sessionId: 'same' })
      return Object.assign(new Response(), { webSocket: socket })
    },
  }
  const browser = new RenderSession(api)
  await browser.open('https://work.test', 70, undefined, () => stages.push('start'))
  assert.deepEqual(stages, ['limits', 'start', 'create', 'connect'])
  const script = 'malicious test label <script>'
  assert.equal(await browser.invoke('init', { script }), 13)
  const call = requests.at(-1)!
  assert.equal(call.method, 'Runtime.callFunctionOn')
  assert.equal(call.params.functionDeclaration.includes(script), false)
  assert.equal(call.params.arguments[1].value.script, script)
  assert.equal(requests.find((r) => r.method === 'Page.navigate')!.params.url, 'https://work.test/render')
  await Promise.all([browser.close(), browser.close()])
  assert.deepEqual(output, ['closed'])
  assert.equal(requests.at(-1).method, 'Browser.close')
  await assert.rejects(browser.invoke('finish'), /closed/)
})

test('the independent host exposes neither unknown API routes nor arbitrary model relays', async () => {
  for (const path of ['/api/feedback', '/api/cloud/other', '/models/unknown', '/ort/path.wasm']) {
    const r = await worker.fetch(new Request('https://work.test' + path), {})
    assert.equal(r.status, 404)
  }
  const asset = await worker.fetch(new Request('https://work.test/'), {
    ASSETS: { fetch: async () => new Response('home') },
  })
  assert.equal(await asset.text(), 'home')
})

test('approved model assets use Worker-compatible requests without redirects or credentials', async (t) => {
  const path = '/ort/example.wasm'
  const prop = '__WORDCUT_REMOTE_FILES__'
  const saved = Object.getOwnPropertyDescriptor(globalThis, prop)
  Object.defineProperty(globalThis, prop, { configurable: true, value: { [path]: 5 } })
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, prop, saved)
    else Reflect.deleteProperty(globalThis, prop)
  })
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls++
    assert.equal(url, 'https://wordcut-studio-an7.pages.dev' + path)
    assert.equal(options.redirect, 'manual')
    assert.equal(options.headers, undefined)
    if (calls === 1) return Response.redirect('https://elsewhere.invalid/', 307)
    return new Response('model', { headers: { 'Content-Type': 'application/wasm' } })
  })
  const req = new Request('https://work.test' + path + '?private', { headers: { cookie: 'private' } })
  const denied = await worker.fetch(req, {})
  assert.equal(denied.status, 502)
  assert.equal(denied.headers.has('location'), false)
  assert.equal(calls, 1)
  const asset = await worker.fetch(req, {})
  assert.equal(await asset.text(), 'model')
  assert.equal(asset.headers.get('content-type'), 'application/wasm')
  assert.equal(calls, 2)
})
