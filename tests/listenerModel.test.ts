import test from 'node:test'
import assert from 'node:assert/strict'
import { openListener } from '../src/listenerModel'
import type { AsrRequest, AsrResponse, HearRequest } from '../src/localAsr'
import { fakeWorker } from './fakeWorker'

const simulate = fakeWorker<AsrRequest | HearRequest, AsrResponse>
const open = (signal = new AbortController().signal, status: (text: string) => void = () => {}) =>
  openListener(signal, status)
const expected = { ids: [3, 4], language: 'zh' }

test('the listener loads SenseVoice on the CPU, reports the download, and answers both questions', async (t) => {
  const asked: (AsrRequest | HearRequest)[] = []
  const state = simulate(t, (msg, reply) => {
    asked.push(msg)
    if (msg.type === 'load') {
      reply({ type: 'loading', device: 'wasm', bytes: 5e7, total: 1e8 })
      reply({ type: 'result', chunks: [] })
    } else if (msg.type === 'expect') reply({ type: 'expected', ...expected, found: 0.9 })
    else if (msg.type === 'compare') reply({ type: 'loss', loss: msg.samples.length })
  })
  const seen: string[] = []
  const model = await open(undefined, (s) => seen.push(s))
  assert.match(seen.at(-1)!, /SenseVoice · 50%/)
  const [load] = asked
  assert.ok(load.type === 'load' && load.model === 'sense' && load.listen && !load.tryGpu)
  const words = [{ text: '今', kept: true }]
  assert.deepEqual(await model.expect(new Float32Array(9), words), { ...expected, found: 0.9 })
  assert.equal(await model.loss(new Float32Array(7), expected), 7)
  const [, first, second] = asked
  assert.ok(first.type === 'expect' && first.words === words)
  assert.ok(second.type === 'compare' && second.expected === expected)
  model.close()
  assert.deepEqual(state, { opened: 1, closed: 1 })
})

test('a listener that cannot load or stops working says so and leaves no worker behind', async (t) => {
  const state = simulate(t, (_, reply) => reply({ type: 'error' }))
  await assert.rejects(open(), /Cuts unchanged|剪口没有改动/)
  assert.deepEqual(state, { opened: 1, closed: 1 })
  simulate(t, (msg, reply) =>
    reply(msg.type === 'load' ? { type: 'result', chunks: [] } : { type: 'error' }),
  )
  const model = await open()
  await assert.rejects(model.loss(new Float32Array(7), expected), /Cuts unchanged|剪口没有改动/)
})

test('cancelling while the listener loads or listens stays an abort', async (t) => {
  const state = simulate(t, (msg, reply) => {
    if (msg.type === 'load') reply({ type: 'result', chunks: [] })
  })
  const ctrl = new AbortController()
  const model = await open(ctrl.signal)
  const task = model.loss(new Float32Array(7), expected)
  ctrl.abort()
  await assert.rejects(task, { name: 'AbortError' })
  await assert.rejects(open(ctrl.signal), { name: 'AbortError' })
  assert.equal(state.closed, 1)
})

test('a listener that has stopped refuses further questions at once', async (t) => {
  // A terminated worker never answers. Waiting for it would take a minute.
  let running = true
  const state = simulate(t, (msg, reply) => {
    if (msg.type === 'load') reply({ type: 'result', chunks: [] })
    else if (running) reply({ type: 'error' })
  })
  const soon = (task: Promise<unknown>) => {
    let timer: ReturnType<typeof setTimeout>
    const late = new Promise((resolve) => (timer = setTimeout(resolve, 300, 'still waiting')))
    const answer = task.catch((error: Error) => error.message)
    return Promise.race([answer, late]).finally(() => clearTimeout(timer))
  }
  const refused = /Cuts unchanged|剪口没有改动/
  const user = new AbortController()
  t.after(() => user.abort())
  const failed = await open(user.signal)
  assert.match(String(await soon(failed.loss(new Float32Array(7), expected))), refused)
  running = false
  assert.match(String(await soon(failed.loss(new Float32Array(7), expected))), refused)
  const closed = await open(user.signal)
  closed.close()
  assert.match(String(await soon(closed.expect(new Float32Array(7), []))), refused)
  assert.equal(state.opened, 2)
})
