import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cloudGateway, type Bindings } from '../cloud/worker'
import { type DraftSpace } from '../cloud/store'
import { readDraft, saveDraft, deleteDraft, type DraftFetch, details } from '../src/cloudDraft'
import { partSize, parseTicket, DRAFT_PART, DRAFT_LIMIT } from '../src/draftProtocol'

const origin = 'https://studio.test'
const endpoint = '/api/cloud/drafts'
async function space() {
  const files = new Map<string, { body: ArrayBuffer; expiration: number }>()
  const db: DraftSpace = {
    async put(k, body, { expiration }) {
      files.set(k, { body, expiration })
    },
    async get(k) {
      return files.get(k)?.body ?? null
    },
    async delete(k) {
      files.delete(k)
    },
  }
  const env: Bindings = { WORDCUT_ACCESS: 'example-'.repeat(5), DRAFTS: db }
  const call = (path: string, init: RequestInit) => cloudGateway(new Request(origin + path, init), env)
  const cookie = (
    await call('/api/cloud/unlock', {
      method: 'POST',
      headers: { origin, Authorization: 'Bearer ' + env.WORDCUT_ACCESS },
    })
  ).headers
    .get('set-cookie')!
    .split(';')[0]
  const log: string[] = []
  const request =
    (user = true): DraftFetch =>
    async (path, init) => {
      assert.equal(path, endpoint)
      const headers = new Headers(init.headers)
      log.push(path + JSON.stringify([...headers]))
      headers.set('Origin', origin)
      if (user) headers.set('cookie', cookie)
      const response = await call(path, { ...init, headers })
      assert.match(response.headers.get('cache-control')!, /no-store/)
      return response
    }
  return { files, log, request, call, cookie }
}
const noop = () => {}
test('one explicit save encrypts each piece independently, permits device transfer and expires at 24 hours', async () => {
  const { files, log, request } = await space()
  const signal = new AbortController().signal
  const original = new Blob(['UNIQUE private project', new Uint8Array(DRAFT_PART), 'private word 2'])
  const now = Math.floor(Date.now() / 1000)
  const receipt = await saveDraft(original, signal, noop, request())
  const { expires, size } = details(receipt.code)
  assert.ok(expires >= now + 86400 && expires <= Math.floor(Date.now() / 1000) + 86400)
  assert.equal(size, original.size)
  assert.equal(files.size, 2)
  const rawKey = receipt.code.split('.').at(-1)!
  assert.equal(
    log.some((s) => s.includes(rawKey)),
    false,
  )
  for (const [path, { body, expiration }] of files) {
    assert.equal(expiration, expires)
    assert.ok(!path.includes(rawKey))
    assert.ok(!Buffer.from(body).includes('private'))
  }
  const opened = await readDraft(' ' + receipt.code + ' ', signal, noop, request(false))
  assert.equal(opened.size, original.size)
  assert.ok(Buffer.from(await opened.arrayBuffer()).equals(Buffer.from(await original.arrayBuffer())))
  const bad = receipt.code.slice(0, -43) + (rawKey[0] === 'A' ? 'B' : 'A') + rawKey.slice(1)
  await assert.rejects(readDraft(bad, signal, noop, request()), /damaged/)
  const part = [...files.values()][0]
  new Uint8Array(part.body)[13] ^= 1
  await assert.rejects(readDraft(receipt.code, signal, noop, request()), /damaged/)
  await assert.rejects(deleteDraft(receipt.code, signal, request(false)), /locked/)
  assert.equal(files.size, 2)
  await deleteDraft(receipt.code, signal, request())
  assert.equal(files.size, 0)
  await assert.rejects(readDraft(receipt.code, signal, noop, request(false)), /missing/)
})
test('tickets are explicit, bounded and cannot be extended, forged or used across origins', async (t) => {
  const { files, request, call, cookie } = await space()
  for (const size of ['0', 'NaN', String(DRAFT_LIMIT + 1)]) {
    assert.equal(
      (await request()(endpoint, { method: 'POST', headers: { 'X-WordCut-Size': size } })).status,
      400,
    )
  }
  const init = { method: 'POST', headers: { 'X-WordCut-Size': '15' } }
  assert.equal((await request(false)(endpoint, init)).status, 401)
  assert.equal(
    (
      await call(endpoint, {
        ...init,
        headers: { ...init.headers, cookie, origin: 'https://foreign.example' },
      })
    ).status,
    403,
  )
  const { ticket } = await (await request()(endpoint, init)).json()
  const part = { 'X-WordCut-Draft': ticket, 'X-WordCut-Part': '0' }
  assert.equal((await request()(endpoint, { method: 'PUT', headers: part, body: 'x' })).status, 400)
  assert.equal(
    (await request()(endpoint, { method: 'GET', headers: { ...part, 'X-WordCut-Part': '1' } })).status,
    400,
  )
  assert.equal(
    (
      await request(false)(endpoint, {
        method: 'GET',
        headers: { ...part, 'X-WordCut-Draft': ticket + 'a' },
      })
    ).status,
    403,
  )
  assert.equal(files.size, 0)
  const ac = new AbortController()
  const receipt = await saveDraft(new Blob(['speech']), ac.signal, noop, request())
  const time = details(receipt.code).expires
  t.mock.method(Date, 'now', () => time * 1000)
  await assert.rejects(readDraft(receipt.code, ac.signal, noop, request(false)), /expired/)
  assert.equal((await request(false)(endpoint, { method: 'GET', headers: part })).status, 410)
})
test('cancelled and interrupted uploads never produce a recovery code or leave completed chunks behind', async () => {
  const { files, request, log } = await space()
  const c = new AbortController()
  const original = new Blob([new Uint8Array(DRAFT_PART + 5)])
  await assert.rejects(
    saveDraft(original, c.signal, () => c.abort(), request()),
    { name: 'AbortError' },
  )
  assert.equal(files.size, 0)
  await assert.rejects(saveDraft(new Blob([]), new AbortController().signal, noop, request()), /limit/)
  const before = log.length
  for (const wrong of ['', 'https://other/site', 'WC1.', 'A'.repeat(300)])
    assert.throws(() => details(wrong), /code/)
  assert.equal(log.length, before)
  const unreliable: DraftFetch = (path, init) =>
    init.method === 'PUT' ? Promise.resolve(new Response('', { status: 503 })) : request()(path, init)
  await assert.rejects(saveDraft(original, new AbortController().signal, noop, unreliable), /storage/)
  assert.equal(files.size, 0)
})

test('storage budgets are exact at each boundary including authentication overhead', async () => {
  const { request } = await space()
  for (const size of [1, DRAFT_PART - 1, DRAFT_PART, DRAFT_PART + 1, DRAFT_LIMIT]) {
    const reply = await request()(endpoint, { method: 'POST', headers: { 'X-WordCut-Size': String(size) } })
    const { parts } = parseTicket((await reply.json()).ticket)
    assert.equal(parts, Math.ceil(size / DRAFT_PART))
    assert.equal(
      Array.from({ length: parts }, (_, i) => partSize(size, i)).reduce((a, b) => a + b),
      size + 28 * parts,
    )
  }
})
test('a lost write acknowledgement is verified by matching the ciphertext, never resubmitted', async () => {
  const { request } = await space()
  const original = new Blob(['interrupted save'])
  const events: string[] = []
  const ac = new AbortController()
  const send: DraftFetch = async (path, init) => {
    events.push(init.method!)
    const r = await request()(path, init)
    if (init.method === 'PUT') throw new TypeError('connection dropped after write')
    return r
  }
  const progress: number[] = []
  const saved = await saveDraft(original, ac.signal, (n) => progress.push(n), send)
  assert.deepEqual(events, ['POST', 'PUT', 'GET'])
  assert.deepEqual(progress, [1])
  assert.equal(
    await (await readDraft(saved.code, ac.signal, noop, request(false))).text(),
    'interrupted save',
  )
})
test('failed verification after a lost response retains the original failure and attempts cleanup', async () => {
  const { request } = await space()
  const events: string[] = []
  const send: DraftFetch = async (path, init) => {
    events.push(init.method!)
    if (init.method === 'GET') return new Response(new Uint8Array(31))
    if (init.method === 'PUT') throw new TypeError('offline')
    if (init.method === 'DELETE') throw Error('cleanup unavailable')
    return request()(path, init)
  }
  await assert.rejects(
    saveDraft(new Blob(['abc']), new AbortController().signal, () => assert.fail(), send),
    /network/,
  )
  assert.deepEqual(events, ['POST', 'PUT', 'GET', 'DELETE'])
})
test('a transient read is retried once, a permanent failure or cancellation is not', async () => {
  const { request } = await space()
  const ac = new AbortController()
  const { code } = await saveDraft(new Blob(['recording']), ac.signal, noop, request())
  let attempts = 0
  const opened = await readDraft(code, ac.signal, noop, (path, init) => {
    attempts++
    if (attempts === 1) return Promise.resolve(new Response('', { status: 502 }))
    return request(false)(path, init)
  })
  assert.equal(await opened.text(), 'recording')
  assert.equal(attempts, 2)
  for (const status of [401, 403, 404, 410, 503, 504]) {
    attempts = 0
    await assert.rejects(
      readDraft(code, ac.signal, noop, async () => {
        attempts++
        return new Response('', { status })
      }),
    )
    assert.equal(attempts, status === 504 ? 2 : 1)
  }
  attempts = 0
  await assert.rejects(
    readDraft(code, ac.signal, noop, async () => {
      attempts++
      ac.abort()
      throw new TypeError('network')
    }),
    { name: 'AbortError' },
  )
  assert.equal(attempts, 1)
})
test('the shorter upload window is distinct from the 24-hour recovery deadline', async () => {
  const { request } = await space()
  await assert.rejects(
    saveDraft(new Blob(['test']), new AbortController().signal, noop, async (path, init) => {
      if (init.method === 'PUT') return new Response('', { status: 410 })
      return request()(path, init)
    }),
    /upload-timeout/,
  )
})

test('a downloaded recovery file can be imported locally without reading arbitrary files or starting a transfer', async () => {
  const { readRecoveryFile } = await import('../src/cloudDraft')
  const { request, log } = await space()
  const signal = new AbortController().signal
  const { code } = await saveDraft(new Blob(['test']), signal, noop, request())
  const count = log.length
  for (const text of [code, code + '\n', '\ufeff' + code + '\r\n']) {
    assert.equal(await readRecoveryFile(new File([text], 'WordCut-recovery.txt')), code)
  }
  for (const text of ['', code + '\n' + code, 'https://example.test/' + code, 'garbled']) {
    await assert.rejects(readRecoveryFile(new File([text], 'test.txt')), /code-file/)
  }
  const huge = new File(['x'.repeat(1024)], 'recording.wav')
  huge.text = () => {
    throw Error('should not read')
  }
  await assert.rejects(readRecoveryFile(huge), /code-file/)
  assert.equal(log.length, count)
})
