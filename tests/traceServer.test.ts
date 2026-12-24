import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, resolveConfig } from 'vite'
import { sendSample } from '../scripts/checkLangsmith'

const stats = { model: 'base', language: 'zh', duration_s: 6, elapsed_ms: 350, status: 'ok', word_count: 3 }

test('only opted-in loopback development can send a closed set of transcription metrics', async (t) => {
  const local = globalThis.fetch
  const requests: Request[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init))
    return new Response(null, { status: 202 })
  })
  const key = 'fixture-only-not-a-real-key'
  process.env.WORDCUT_LANGSMITH_API_KEY = key
  process.env.VITE_LANGSMITH_API_KEY = key
  process.env.WORDCUT_LANGSMITH_REGION = 'eu'
  delete process.env.WORDCUT_LANGSMITH_TRACING
  for (const enabled of [false, true]) {
    if (enabled) process.env.WORDCUT_LANGSMITH_TRACING = 'true'
    const server = await createServer({
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      logLevel: 'silent',
    })
    try {
      await server.listen()
      const origin = new URL(server.resolvedUrls!.local[0]).origin
      const post = (payload: unknown, from = origin) =>
        local(origin + '/__wordcut/metrics', {
          method: 'POST',
          headers: { origin: from, 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
      assert.equal((await post(stats)).status, enabled ? 204 : 404)
      assert.equal(requests.length, enabled ? 1 : 0)
      assert.equal(JSON.stringify(server.config.env).includes(key), false)
      const client = await (await local(origin + '/src/tracing.ts')).text()
      assert.equal(client.includes(key), false)
      if (!enabled) continue
      assert.equal((await post(stats, 'https://other.invalid')).status, 403)
      assert.equal((await post({ ...stats, text: 'private' })).status, 400)
      assert.equal((await post({ ...stats, model: 'private' })).status, 400)
      assert.equal((await post({ ...stats, language: 'x'.repeat(1025) })).status, 413)
      assert.equal(requests.length, 1)
      const [request] = requests
      assert.equal(request.url, 'https://eu.api.smith.langchain.com/runs')
      assert.equal(request.redirect, 'error')
      assert.equal(request.headers.get('x-api-key'), key)
      const run = await request.json()
      assert.equal(run.session_name, 'wordcut')
      assert.equal(run.name, 'wordcut.transcribe_local')
      assert.equal(run.trace_id, run.id)
      assert.equal(Date.parse(run.end_time) - Date.parse(run.start_time), 350)
      assert.deepEqual(run.inputs, { model: 'base', language: 'zh', duration_s: 6 })
      assert.deepEqual(run.outputs, { status: 'ok', word_count: 3 })
    } finally {
      await server.close()
    }
  }
})

test('a production build cannot enable the local metrics relay', async () => {
  process.env.WORDCUT_LANGSMITH_TRACING = 'true'
  process.env.WORDCUT_LANGSMITH_REGION = 'eu'
  process.env.WORDCUT_LANGSMITH_API_KEY = 'trace-build-fixture'
  const config = await resolveConfig({}, 'build', 'production')
  assert.equal(config.define?.__WORDCUT_LOCAL_METRICS__, false)
  assert.ok(!config.plugins.some((p) => p.name === 'wordcut-local-metrics'))
})

test('the acceptance check sends one sample through the real relay and leaves no key behind', async (t) => {
  const local = globalThis.fetch
  const requests: Request[] = []
  // Programs that Vite starts inherit the environment.
  const seen: string[] = []
  let status = 202
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url).startsWith('http://127.0.0.1:')) return local(url, init)
    requests.push(new Request(url, init))
    seen.push(JSON.stringify(process.env))
    return new Response(null, { status })
  })
  for (const name of Object.keys(process.env))
    if (name.startsWith('WORDCUT_LANGSMITH_')) delete process.env[name]
  const key = 'another-fixture-not-a-real-key'
  const settings = { region: 'us', key, workspace: 'team' }
  assert.equal(await sendSample(settings), true)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://api.smith.langchain.com/runs')
  assert.equal(requests[0].headers.get('x-api-key'), key)
  assert.equal(requests[0].headers.get('x-tenant-id'), 'team')
  const run = await requests[0].json()
  assert.deepEqual(run.inputs, { model: 'tiny', language: 'auto', duration_s: 1 })
  assert.equal([...seen, JSON.stringify(process.env)].join().includes(key), false)
  status = 401
  assert.equal(await sendSample(settings), false)
  await assert.rejects(sendSample({ region: 'mars', key }), /region/i)
  await assert.rejects(sendSample({ region: 'us', key: ' ' }), /key/i)
  assert.equal(requests.length, 2)
})
