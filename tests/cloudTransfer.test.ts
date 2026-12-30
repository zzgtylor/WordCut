import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { Transfer } from '../cloud/session'
import { checkQuota, type Socket } from '../cloud/browser'
import { BLOCK, JOB_SECONDS, jobRequest } from '../src/cloudProtocol'

const descriptor = { ext: 'wav', bytes: 3 }
const speech = JSON.stringify({ task: 'transcribe', files: [descriptor], lang: 'auto' })
const render = JSON.stringify({
  task: 'render',
  files: [{ ext: 'json', bytes: 2 }, descriptor],
  format: 'wav',
})
function wire(fail?: string, gate?: Promise<void>, close?: () => void | Promise<void>) {
  const events: any[] = []
  const ops: string[] = []
  let closed = false
  let handler: (v: { data: unknown }) => void = () => {}
  const ws = {
    send(value: string | Uint8Array) {
      events.push(typeof value === 'string' ? JSON.parse(value) : Array.from(value))
    },
    close() {
      closed = true
    },
    addEventListener(event: string, fn: typeof handler) {
      if (event === 'message') handler = fn
    },
  } as unknown as Socket
  let task = ''
  const transfer = new Transfer(
    ws,
    {
      async open(_origin, _reserve, _waiting, starting) {
        starting?.()
        if (gate) await gate
        if (fail === 'open') throw Error('busy')
      },
      async invoke<T>(name: string, data?: unknown): Promise<T> {
        ops.push(name)
        if (name === fail) throw Error('sensitive internal failure')
        if (name === 'init') task = jobRequest(data).task
        const replies: Record<string, unknown> = {
          prepare: 1,
          samples: 'AQID',
          finish: task === 'render' ? 3 : { words: [{ text: 'hello' }] },
          read: 'AQID',
        }
        return replies[name] as T
      },
      close() {
        ops.push('close')
        return close?.()
      },
    },
    {
      run: async (_m, body) => {
        ops.push('ai')
        assert.equal('language' in body, false)
        return { segments: [{ words: [{ word: 'hello', start: 0, end: 1 }] }] }
      },
    },
    'https://studio.test',
  )
  return { run: (item: unknown) => transfer.receive(item), events, ops, closed: () => closed, handler }
}
test('the charged interval includes remote startup and never restarts when the page becomes ready', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const blocked of [true, false]) {
    let release!: () => void
    const w = wire(
      undefined,
      new Promise<void>((ok) => {
        release = ok
      }),
    )
    const pending = w.run(render)
    t.mock.timers.tick(JOB_SECONDS * 1000 - 1)
    assert.equal(w.closed(), false)
    if (!blocked) {
      release()
      await pending
    }
    t.mock.timers.tick(1)
    assert.equal(w.closed(), true)
    release()
    await pending
    assert.deepEqual(w.events.at(-1), { kind: 'error', code: 'timeout' })
    assert.deepEqual(w.ops, blocked ? ['close'] : ['init', 'close'])
  }
})
test('cancellation waits for browser shutdown before disconnecting', async () => {
  let acknowledge!: () => void
  const w = wire(undefined, undefined, () => new Promise<void>((ok) => (acknowledge = ok)))
  await w.run(speech)
  let settled = false
  const pending = w.run('cancel').then(() => {
    settled = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settled, false)
  assert.equal(w.closed(), false)
  acknowledge()
  await pending
  assert.equal(w.closed(), true)
  assert.deepEqual(w.ops, ['init', 'close'])
  assert.deepEqual(w.events, [{ kind: 'ready' }])
})
test('a rejected browser shutdown preserves the original transfer error', async () => {
  const w = wire(undefined, undefined, async () => {
    throw Error('private shutdown details')
  })
  await w.run(speech)
  await w.run('read')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(w.closed(), true)
  assert.deepEqual(w.events, [{ kind: 'ready' }, { kind: 'error', code: 'protocol' }])
})
test('a synchronous browser shutdown failure cannot interrupt cancellation', async () => {
  const w = wire(undefined, undefined, () => {
    throw Error('private shutdown details')
  })
  await w.run(speech)
  await w.run('cancel')
  assert.equal(w.closed(), true)
  assert.deepEqual(w.events, [{ kind: 'ready' }])
})
test('failed browser shutdown after transcription does not retry or report success', async () => {
  const w = wire(undefined, undefined, () => {
    throw Error('private shutdown details')
  })
  await w.run(speech)
  await w.run(new Uint8Array([1, 2, 3]).buffer)
  await w.run('finish')
  assert.equal(w.closed(), true)
  assert.equal(w.ops.filter((op) => op === 'close').length, 1)
  assert.deepEqual(w.events.at(-1), { kind: 'error', code: 'render' })
  assert.ok(!w.events.some((e) => e.kind === 'transcript'))
})
test('a cloud job checks the shared free allowance before opening the browser', () => {
  const ok = { usedBrowserTimeSeconds: 30, activeSessions: [], allowedBrowserAcquisitions: 1 }
  checkQuota(ok, 125)
  for (const invalid of [
    {},
    { ...ok, activeSessions: [1] },
    { ...ok, allowedBrowserAcquisitions: 0 },
    { ...ok, usedBrowserTimeSeconds: 480 },
    { ...ok, usedBrowserTimeSeconds: -1 },
  ])
    assert.throws(() => checkQuota(invalid, 125))
})
test('cloud rendering streams a verified byte count with backpressure, closing the browser before disconnect', async () => {
  const w = wire()
  await w.run(render)
  await w.run(new Uint8Array([123, 125]).buffer)
  await w.run(new Uint8Array([1, 2, 3]).buffer)
  await w.run('finish')
  await w.run('read')
  assert.deepEqual(w.events, [
    { kind: 'ready' },
    { kind: 'ack' },
    { kind: 'ack' },
    { kind: 'processing' },
    { kind: 'output', size: 3 },
    [1, 2, 3],
    { kind: 'done' },
  ])
  assert.equal(w.closed(), true)
  assert.deepEqual(w.ops, ['init', 'write', 'write', 'prepare', 'finish', 'read', 'close'])
})
test('cloud speech uses the selected model once and returns timed words, never the input file', async () => {
  const w = wire()
  await w.run(speech)
  await w.run(new Uint8Array([1, 2, 3]).buffer)
  await w.run('finish')
  assert.deepEqual(w.ops, ['init', 'write', 'prepare', 'samples', 'ai', 'align', 'finish', 'close'])
  assert.deepEqual(w.events.at(-1), { kind: 'transcript', transcript: { words: [{ text: 'hello' }] } })
  assert.equal(w.closed(), true)
})
test('abort, malicious sizes, job overlaps, and cloud failures shut down without disclosing internals', async () => {
  for (const msg of [
    'cancel',
    'read',
    'finish',
    'upload',
    new ArrayBuffer(4),
    new ArrayBuffer(BLOCK + 1),
    new ArrayBuffer(0),
  ]) {
    const w = wire()
    await w.run(speech)
    await w.run(msg)
    assert.equal(w.closed(), true)
    assert.equal(w.ops.at(-1), 'close')
    assert.ok(!w.ops.includes('ai'))
  }
  const w = wire('open')
  await w.run(speech)
  assert.deepEqual(w.events, [{ kind: 'error', code: 'busy' }])
  const crash = wire('init')
  await crash.run(speech)
  assert.deepEqual(crash.events, [{ kind: 'error', code: 'render' }])
  const overlap = wire()
  overlap.handler({ data: speech })
  await overlap.run('read')
  assert.equal(overlap.closed(), true)
  assert.deepEqual(overlap.events, [{ kind: 'error', code: 'protocol' }])
})

test('a non-aligned binary block survives a complete base64 round trip and a Blob transfer', async () => {
  const { fromBase64, toBase64 } = await import('../src/cloudProtocol')
  const bytes = Uint8Array.from({ length: BLOCK - 1 }, (_, i) => i % 256)
  assert.deepEqual(fromBase64(toBase64(bytes)), bytes)
  const w = wire()
  await w.run(speech)
  await w.run(new Blob(['abc']))
  assert.equal(w.events.at(-1).kind, 'ack')
  await w.run('cancel')
  assert.equal(w.closed(), true)
})

test('cloud session validates render framing, cleanup and anonymous caption options before acquiring a browser', async () => {
  for (const rejected of [
    {
      task: 'render',
      format: 'mp4',
      files: [{ ext: 'json', bytes: 2 }, { ext: 'mp4', bytes: 3 }],
      burn: { theme: 'ink', size: 'medium', position: 'bottom', names: true },
    },
    {
      task: 'render',
      format: 'mp4',
      files: [{ ext: 'json', bytes: 2 }, { ext: 'mp4', bytes: 3 }],
      framing: { shape: '9:16', focus: 1.5 },
    },
    {
      task: 'render',
      format: 'wav',
      files: [{ ext: 'json', bytes: 2 }, descriptor],
      extra: 'unexpected',
    },
  ]) {
    const w = wire()
    await w.run(JSON.stringify(rejected))
    assert.deepEqual(w.events, [{ kind: 'error', code: 'media' }])
    assert.deepEqual(w.ops, ['close'])
    assert.equal(w.closed(), true)
  }

  const validMp4 = wire()
  await validMp4.run(
    JSON.stringify({
      task: 'render',
      format: 'mp4',
      resolution: 720,
      files: [{ ext: 'json', bytes: 2 }, { ext: 'mp4', bytes: 3 }],
      framing: { shape: '9:16', focus: 0.4 },
      cleanup: { noise: true, loudness: true },
      burn: { theme: 'outline', size: 'large', position: 'bottom', names: false, safe: true },
    }),
  )
  assert.deepEqual(validMp4.events, [{ kind: 'ready' }])
  assert.deepEqual(validMp4.ops, ['init'])
  await validMp4.run('cancel')
  assert.equal(validMp4.closed(), true)
})
