import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { openVoiceModel } from '../src/voiceModel'
import { modelMB } from '../src/localModel'
import type { VoiceRequest, VoiceResponse } from '../src/voicePrint.worker'

function simulate(t: TestContext, respond: (msg: VoiceRequest, reply: (r: VoiceResponse) => void) => void) {
  const state = { opened: 0, closed: 0 }
  class FakeWorker {
    onmessage?: ((e: { data: VoiceResponse }) => void) | null
    constructor() {
      state.opened++
    }
    postMessage(msg: VoiceRequest) {
      respond(msg, (data) => queueMicrotask(() => this.onmessage?.({ data })))
    }
    terminate() {
      state.closed++
    }
  }
  for (const [key, value] of Object.entries({
    Worker: FakeWorker,
    document: { baseURI: 'https://example.org/WordCut/' },
  })) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  return state
}

test('the voice model returns one vector per passage and closes on request', async (t) => {
  const state = simulate(t, (msg, reply) =>
    reply({
      type: 'result',
      vector: msg.type === 'run' ? new Float32Array([msg.samples.length]) : undefined,
    }),
  )
  const model = await openVoiceModel(new AbortController().signal)
  assert.deepEqual([...(await model!.embed(new Float32Array(7)))], [7])
  assert.equal(model!.failed(), false)
  model!.close()
  assert.deepEqual(state, { opened: 1, closed: 1 })
  assert.equal(modelMB('voice'), 28)
})

test('a model that cannot load gives way to the basic comparison, and a later failure is reported', async (t) => {
  const state = simulate(t, (_, reply) => reply({ type: 'error' }))
  assert.equal(await openVoiceModel(new AbortController().signal), undefined)
  assert.deepEqual(state, { opened: 1, closed: 1 })
  simulate(t, (msg, reply) => reply(msg.type === 'load' ? { type: 'result' } : { type: 'error' }))
  const model = await openVoiceModel(new AbortController().signal)
  await assert.rejects(model!.embed(new Float32Array(7)))
  assert.equal(model!.failed(), true)
})

test('closing the dialog while the model loads stops the worker and stays an abort', async (t) => {
  const state = simulate(t, () => {})
  const ctrl = new AbortController()
  const task = openVoiceModel(ctrl.signal)
  ctrl.abort()
  await assert.rejects(task, { name: 'AbortError' })
  assert.deepEqual(state, { opened: 1, closed: 1 })
})

test('a slow download that keeps moving is not a failure, a stalled one is', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  let reply!: (r: VoiceResponse) => void
  simulate(t, (_, r) => (reply = r))
  const slow = openVoiceModel(new AbortController().signal)
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(100000)
    reply({ type: 'loading' })
    await flush()
  }
  reply({ type: 'result' })
  assert.ok(await slow)
  const stalled = openVoiceModel(new AbortController().signal)
  t.mock.timers.tick(121000)
  assert.equal(await stalled, undefined)
})

test('a browser that refuses to start the worker falls back too', async (t) => {
  simulate(t, () => {})
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    value: class {
      constructor() {
        throw new DOMException('blocked', 'SecurityError')
      }
    },
  })
  assert.equal(await openVoiceModel(new AbortController().signal), undefined)
})
