import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { runMovie } from '../src/movieClient'
import { MOVIE_PART } from '../src/movieProtocol'
const out = Buffer.alloc(MOVIE_PART + 17, 32)
const sum = createHash('sha256').update(out).digest('hex')
const prepared = {
  file: new File([new Uint8Array(MOVIE_PART + 9)], 'test.mp4'),
  manifest: new Blob(['manifest']),
}
const wait = async () => {}
const controller = () => new AbortController()
function mock(fail?: string, ac?: AbortController) {
  const calls: string[] = [],
    ids = new Set<string>()
  let offset = 0
  const send: typeof fetch = async (url, init) => {
    assert.equal(url, '/api/cloud/movie')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'same-origin')
    const h = new Headers(init?.headers)
    const act = h.get('x-wordcut-action')!
    ids.add(h.get('x-wordcut-id')!)
    const at = Number(h.get('x-wordcut-offset'))
    calls.push(act + at)
    if (act === 'create') {
      if (fail === 'busy') return new Response('', { status: 409 })
      if (fail === 'unavailable') return new Response('', { status: 503 })
      if (fail === 'locked') return new Response('', { status: 401 })
      return Response.json({ offset, phase: 'uploading' })
    }
    if (act === 'push') {
      assert.equal(at, offset)
      const part = init!.body as Blob
      assert.ok(part.size <= MOVIE_PART)
      offset += part.size
      if (!at && fail === 'lost') throw Error('network')
      if (fail === 'cancel') ac?.abort()
      return Response.json({ offset, phase: 'uploading' })
    }
    if (act === 'finish') return Response.json({ phase: 'rendering', progress: 0.5, offset })
    if (act === 'status') {
      if (fail === 'codec') return Response.json({ phase: 'failed', error: 'codec', offset })
      return Response.json({
        offset,
        phase: 'ready',
        size: out.length,
        sha256: fail === 'checksum' ? '0'.repeat(64) : sum,
      })
    }
    if (act === 'read')
      return new Response(new Uint8Array(out.subarray(at, at + (fail === 'short' ? 100 : MOVIE_PART))))
    assert.equal(act, 'cancel')
    return Response.json({ ok: true })
  }
  return { send, wait, calls, ids }
}

test('a lost upload acknowledgement resumes at the server offset and downloads into an atomic stream', async () => {
  const net = mock('lost')
  const parts: number[] = []
  let committed = false
  const sink = new WritableStream<Uint8Array>({
    write: (b) => {
      parts.push(b.length)
    },
    close: () => {
      committed = true
    },
  })
  await runMovie(prepared, controller().signal, () => {}, sink, net)
  assert.equal(net.ids.size, 1)
  assert.deepEqual(net.calls, [
    'create0',
    'push0',
    'create0',
    'push' + MOVIE_PART,
    'finish0',
    'status0',
    'read0',
    'read' + MOVIE_PART,
    'cancel0',
  ])
  assert.deepEqual(parts, [MOVIE_PART, 17])
  assert.ok(committed)
})
test('bad checksums, short downloads and cancellation never commit a file and request cleanup', async () => {
  for (const reason of ['checksum', 'short', 'cancel', 'codec']) {
    const ac = controller(),
      net = mock(reason, ac)
    let end = ''
    const sink = new WritableStream<Uint8Array>({
      close: () => {
        end = 'close'
      },
      abort: () => {
        end = 'abort'
      },
    })
    await assert.rejects(
      runMovie(prepared, ac.signal, () => {}, sink, net),
      reason === 'cancel' ? { name: 'AbortError' } : /checksum|codec|protocol/,
    )
    assert.equal(end, 'abort')
    assert.equal(net.calls.at(-1), 'cancel0')
  }
})
test('refusal never uploads media and cannot clear another job', async () => {
  for (const reason of ['locked', 'busy', 'unavailable']) {
    const net = mock(reason)
    await assert.rejects(
      runMovie(prepared, controller().signal, () => {}, new WritableStream(), net),
      /busy|locked|movie-offline/,
    )
    assert.ok(net.calls.every((a) => a === 'create0'))
  }
})
