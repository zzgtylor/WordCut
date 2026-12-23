import assert from 'node:assert/strict'
import { test, beforeEach, type TestContext } from 'node:test'
import { downloadEnd, downloadModel, mayDownloadEarly } from '../src/earlyDownload'
import { setLanguage } from '../src/i18n'
import { isModelCached, modelPath, runtimeUrl } from '../src/localModel'
import manifest from '../src/localModels.json' with { type: 'json' }

const base = 'https://editor.example/WordCut/'
const { models, runtime } = manifest
const files = Object.keys(models.tiny.files)
const url = (name: string) => modelPath('tiny', base) + models.tiny.name + '/' + name
const all = [runtimeUrl(base), ...files.map(url)]

function replace(t: TestContext, name: string, value: unknown) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, name, old)
    else Reflect.deleteProperty(globalThis, name)
  })
}
/** Sizes stay small. Only the runtime has a size that must match exactly. */
function browser(
  t: TestContext,
  respond?: (address: string, signal?: AbortSignal) => Response | undefined,
) {
  const stored = new Map<string, Response>()
  const cache = {
    keys: async () => [...stored.keys()].map((address) => ({ url: address })),
    match: async (address: string) => stored.get(address)?.clone(),
    put: async (address: string, response: Response) => {
      stored.set(address, new Response(await response.arrayBuffer(), { headers: response.headers }))
    },
  }
  replace(t, 'caches', { has: async () => true, open: async () => cache })
  const asked: string[] = []
  replace(t, 'fetch', async (address: string, { signal }: { signal?: AbortSignal } = {}) => {
    asked.push(address)
    signal?.throwIfAborted()
    return (
      respond?.(address, signal) ??
      new Response(new Uint8Array(address === runtimeUrl(base) ? runtime.bytes : 1000))
    )
  })
  return { stored, asked }
}
beforeEach(() => setLanguage('en', false))

test('a model is complete in the cache of the browser before anybody starts a transcription', async (t) => {
  const { stored, asked } = browser(t)
  const status: string[] = []
  assert.equal(await isModelCached('tiny', base), false)
  assert.equal(await downloadModel('tiny', (s) => status.push(s), new AbortController().signal, base), true)
  assert.deepEqual([...stored.keys()].sort(), [...all].sort())
  assert.equal(await isModelCached('tiny', base), true)
  // The recognizer allocates its memory from this header.
  assert.equal(stored.get(all[0])!.headers.get('content-length'), String(runtime.bytes))
  assert.equal(stored.get(all[1])!.headers.get('content-length'), '1000')
  assert.match(status[0], /Whisper Tiny.*0%/)
  // Nothing is requested a second time.
  asked.length = 0
  assert.equal(await downloadModel('tiny', () => {}, new AbortController().signal, base), true)
  assert.deepEqual(asked, [])
})

test('stopping leaves no partial file behind, and the next attempt continues with the missing ones', async (t) => {
  const controller = new AbortController()
  const last = url('onnx/encoder_model_quantized.onnx')
  const { stored, asked } = browser(t, (address, signal) =>
    address === last && !controller.signal.aborted
      ? new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(new Uint8Array(500))
              signal?.addEventListener('abort', () => stream.error(signal.reason))
              setTimeout(() => controller.abort(), 5)
            },
          }),
        )
      : undefined,
  )
  assert.equal(await downloadModel('tiny', () => {}, controller.signal, base), false)
  assert.equal(stored.has(last), false)
  assert.ok(stored.size > 0)
  const complete = [...stored.keys()]
  asked.length = 0
  assert.equal(await downloadModel('tiny', () => {}, new AbortController().signal, base), true)
  assert.deepEqual(
    asked.filter((address) => complete.includes(address)),
    [],
  )
  assert.equal(await isModelCached('tiny', base), true)
})

test('a missing or truncated file is never stored and never reported as ready', async (t) => {
  const broken = runtimeUrl(base)
  for (const bad of [new Response('', { status: 404 }), new Response(new Uint8Array(12))]) {
    const { stored } = browser(t, (address) => (address === broken ? bad : undefined))
    assert.equal(await downloadModel('tiny', () => {}, new AbortController().signal, base), false)
    assert.equal(stored.has(broken), false)
  }
})

test('a download that stops delivering ends, so the recognizer can try it on its own', async (t) => {
  for (const headers of [true, false]) {
    const { stored } = browser(t, () => undefined)
    replace(t, 'fetch', (_: string, { signal }: { signal: AbortSignal }) => {
      const stalled = new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      )
      if (!headers) return stalled
      const body = new ReadableStream({
        start: (stream) => stream.enqueue(new Uint8Array(5)),
        pull: () => stalled,
      })
      return Promise.resolve(new Response(body))
    })
    const user = new AbortController()
    // End the test also if nothing else does.
    const limit = setTimeout(() => user.abort(), 1000)
    const started = performance.now()
    assert.equal(await downloadModel('tiny', () => {}, user.signal, base, 30), false)
    clearTimeout(limit)
    assert.ok(performance.now() - started < 500, 'It waited for the user')
    assert.equal(stored.size, 0)
  }
})

test('without a usable cache nothing is downloaded early', async (t) => {
  const { asked } = browser(t)
  replace(t, 'caches', {
    open: async () => {
      throw new Error('denied')
    },
  })
  assert.equal(await downloadModel('tiny', () => {}, new AbortController().signal, base), false)
  assert.deepEqual(asked, [])
})

test('an early download respects data saving, mobile networks and phones', (t) => {
  const device = (connection: unknown, phone = false) => {
    replace(t, 'navigator', { connection })
    replace(t, 'matchMedia', () => ({ matches: phone }))
    return mayDownloadEarly()
  }
  assert.equal(device(undefined), true)
  assert.equal(device({ saveData: false, type: 'wifi' }), true)
  assert.equal(device({ saveData: true }), false)
  assert.equal(device({ type: 'cellular' }), false)
  assert.equal(device({ effectiveType: '2g' }), false)
  assert.equal(device(undefined, true), false)
})

test('waiting for a running download shows its progress and ends when it is cancelled, also before it starts', async () => {
  const seen: string[] = []
  const show = (text: string) => seen.push(text)
  const finished = { ready: Promise.resolve(true), text: '40%' }
  await downloadEnd(finished, show, new AbortController().signal)
  assert.deepEqual(seen, ['40%'])
  const running = { ready: new Promise<boolean>(() => {}), text: '50%' }
  const later = new AbortController()
  const waiting = downloadEnd(running, show, later.signal)
  later.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
  // A download that goes on must not hold up somebody who has already cancelled.
  let slow: (done: boolean) => void = () => {}
  const long = { ready: new Promise<boolean>((resolve) => (slow = resolve)), text: '60%' }
  const limit = setTimeout(() => slow(true), 300)
  await assert.rejects(downloadEnd(long, show, AbortSignal.abort()), { name: 'AbortError' })
  clearTimeout(limit)
  assert.deepEqual(seen, ['40%', '50%'])
})
