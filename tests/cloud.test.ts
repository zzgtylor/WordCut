import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { fileSpec, jobRequest, LIMIT, parseAsr, sendBlocks } from '../src/cloudProtocol'
import { cloudGateway } from '../cloud/worker'

const site = 'https://work.test'
const secret = 'private-'.repeat(6)
const spec = { bytes: 4000, ext: 'mp3' }
test('a cloud transfer discloses only the size and extension and has a bounded amount of in-flight data', async () => {
  const media = new File([new Uint8Array(4000)], 'private customer.MP3', { type: 'audio/mpeg' })
  assert.deepEqual(fileSpec(media), spec)
  assert.deepEqual(jobRequest({ task: 'transcribe', lang: 'en', files: [spec] }), {
    task: 'transcribe',
    lang: 'en',
    files: [spec],
  })
  for (const bad of [
    null,
    {},
    { task: 'transcribe', lang: 'fr', files: [spec] },
    { task: 'render', format: 'script', files: [spec] },
    { task: 'transcribe', lang: 'zh', files: [] },
    { task: 'transcribe', lang: 'zh', files: [{ ...spec, bytes: 0 }] },
    { task: 'transcribe', lang: 'zh', files: [{ ...spec, bytes: LIMIT + 1 }] },
    { task: 'transcribe', lang: 'zh', files: [{ ...spec, ext: '../wav' }] },
    { task: 'transcribe', lang: 'auto', files: [spec, spec] },
    { task: 'render', format: 'wav', files: [{ ...spec, bytes: LIMIT }, spec] },
  ])
    assert.throws(() => jobRequest(bad))
  assert.throws(() => fileSpec(new File(['abc'], 'file.exe')))
  let sent = 0
  const data = new Blob([new Uint8Array(700000)])
  const ac = new AbortController()
  await sendBlocks(
    data,
    async (chunk) => {
      assert.ok(chunk.byteLength <= 256 * 1024)
      sent += chunk.byteLength
    },
    ac.signal,
  )
  assert.equal(sent, data.size)
  let calls = 0
  await assert.rejects(
    sendBlocks(
      data,
      async () => {
        calls++
        ac.abort()
      },
      ac.signal,
    ),
    { name: 'AbortError' },
  )
  assert.equal(calls, 1)
})
test('Cloudflare Whisper word timing is validated and never fabricated from segment text', () => {
  const good = { word: ' Hello', start: 0, end: 1 }
  assert.deepEqual(parseAsr({ segments: [{ words: [good, { word: ' 走', start: 1, end: 1.8 }] }] }), [
    { text: 'Hello', timestamp: [0, 1] },
    { text: '走', timestamp: [1, 1.8] },
  ])
  assert.deepEqual(parseAsr({ segments: [], text: '' }), [])
  assert.throws(() => parseAsr({ segments: [{ text: 'missing times' }], text: 'missing times' }))
  for (const w of [
    null,
    { ...good, start: -1 },
    { ...good, end: NaN },
    { ...good, end: -1 },
    { ...good, word: 5 },
  ])
    assert.throws(() => parseAsr({ segments: [{ words: [w] }] }))
})
test('the cloud API fails closed and cannot be called cross-site, even with a valid cookie', async () => {
  const one = (path: string, init?: RequestInit, key = secret) =>
    cloudGateway(new Request(site + '/api/cloud/' + path, init), { WORDCUT_ACCESS: key })
  const origin = { Origin: site }
  const unlock = (token: string, key?: string) =>
    one('unlock', { method: 'POST', headers: { ...origin, Authorization: 'Bearer ' + token } }, key)
  assert.equal((await unlock('invalid')).status, 401)
  assert.equal((await unlock('', '')).status, 503)
  assert.equal(
    (
      await one('unlock', {
        method: 'POST',
        headers: { Origin: 'https://bad.test', Authorization: 'Bearer ' + secret },
      })
    ).status,
    403,
  )
  const grant = await unlock(secret)
  assert.equal(grant.status, 200)
  const set = grant.headers.get('set-cookie')!
  for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(set.includes(attr))
  assert.ok(!set.includes(secret))
  const cookie = set.split(';')[0]
  assert.equal((await one('session', { headers: { cookie } })).status, 200)
  assert.equal((await one('session', { headers: { cookie: cookie + 'a' } })).status, 401)
  assert.equal((await one('session', { headers: { cookie } }, 'changed'.repeat(8))).status, 401)
  assert.equal((await one('run', { headers: { ...origin, Upgrade: 'websocket' } })).status, 401)
  assert.equal(
    (await one('run', { headers: { Origin: 'https://bad.test', cookie, Upgrade: 'websocket' } })).status,
    403,
  )
  const status = await one('health')
  assert.equal(status.status, 200)
  assert.match(status.headers.get('cache-control')!, /no-store/)
  assert.ok(!(await status.text()).includes(secret))
  assert.equal((await one('other')).status, 404)
  const logout = await one('lock', { method: 'POST', headers: { ...origin, cookie } })
  assert.match(logout.headers.get('set-cookie')!, /Max-Age=0/)
})

test('a local launch form uses a one-way POST and redirects without a credential in the URL', async () => {
  const post = (code: string, origin = 'null', mode = 'navigate') =>
    cloudGateway(
      new Request(site + '/api/cloud/connect', {
        method: 'POST',
        headers: { origin, 'Sec-Fetch-Mode': mode, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code }),
      }),
      { WORDCUT_ACCESS: secret },
    )
  assert.equal((await post(secret, 'https://other.test')).status, 403)
  assert.equal((await post(secret, 'null', 'cors')).status, 403)
  assert.equal((await post('a'.repeat(3000))).status, 413)
  assert.equal((await post('no')).status, 401)
  const result = await post(secret)
  assert.equal(result.status, 303)
  assert.equal(result.headers.get('location'), '/')
  const set = result.headers.get('set-cookie')!
  assert.ok(set.includes('HttpOnly') && set.includes('Secure') && !set.includes(secret))
  assert.match(result.headers.get('cache-control')!, /no-store/)
})
