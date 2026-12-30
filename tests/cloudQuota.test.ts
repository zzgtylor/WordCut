import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { quota, checkQuota, waitForSlot, type BrowserBinding } from '../cloud/browser'
import { cloudGateway } from '../cloud/worker'
const ok = { usedBrowserTimeSeconds: 475, activeSessions: [], allowedBrowserAcquisitions: 1 }
const available = { state: 'available', remaining: 125, reserve: 125 }
test('show an honest free budget, no other session details, and reject unusable limits', () => {
  assert.deepEqual(quota(ok, 125), available)
  assert.equal(quota({ ...ok, usedBrowserTimeSeconds: 475.1 }, 125).state, 'budget')
  assert.equal(quota({ ...ok, activeSessions: [{ sessionId: 'private' }] }, 125).state, 'occupied')
  assert.equal(quota({ ...ok, allowedBrowserAcquisitions: 0 }, 125).state, 'cooldown')
  for (const value of [
    null,
    {},
    { ...ok, usedBrowserTimeSeconds: -5 },
    { ...ok, allowedBrowserAcquisitions: -1 },
    { ...ok, allowedBrowserAcquisitions: '1' },
    { ...ok, activeSessions: 'unknown' },
  ]) {
    assert.equal(quota(value, 125).state, 'unknown')
    assert.throws(() => checkQuota(value, 125))
  }
})
test('check availability only while waiting, cancel before creating a session and respect a changed budget', async () => {
  const calls: string[] = []
  const fixture = (states: unknown[]) =>
    ({
      async fetch(url: string) {
        calls.push(url)
        return Response.json(states.shift() ?? ok)
      },
    }) as BrowserBinding
  const wait: number[] = []
  const first = { ...ok, allowedBrowserAcquisitions: 0 }
  const ac = new AbortController()
  await waitForSlot(
    fixture([first, first, ok]),
    125,
    ac.signal,
    (n) => wait.push(n),
    async () => {},
  )
  assert.equal(calls.length, 3)
  assert.equal(wait.length, 2)
  assert.ok(wait[0] > wait[1] && wait[1] > 0)
  await assert.rejects(
    waitForSlot(
      fixture([first, { ...ok, usedBrowserTimeSeconds: 580 }]),
      125,
      ac.signal,
      () => {},
      async () => {},
    ),
    /budget/,
  )
  await assert.rejects(
    waitForSlot(
      fixture(Array(20).fill(first)),
      125,
      ac.signal,
      () => {},
      async () => {},
    ),
    /busy/,
  )
  await assert.rejects(
    waitForSlot(
      fixture([first]),
      125,
      ac.signal,
      () => {},
      async () => {
        ac.abort()
      },
    ),
    { name: 'AbortError' },
  )
  assert(calls.every((url) => url.endsWith('/limits')))
})
test('only an authenticated caller can see the no-store quota and no session ID is ever forwarded', async () => {
  const origin = 'https://work.test'
  let calls = 0
  const env = {
    WORDCUT_ACCESS: 'random'.repeat(9),
    BROWSER: {
      async fetch(url: string) {
        calls++
        assert.ok(url.endsWith('/limits'))
        return Response.json({ ...ok, activeSessions: [{ sessionId: 'sensitive' }] })
      },
    },
  }
  const get = (path: string, init?: RequestInit) =>
    cloudGateway(new Request(origin + '/api/cloud/' + path, init), env)
  assert.equal((await get('quota')).status, 401)
  assert.equal(calls, 0)
  const res = await get('unlock', {
    method: 'POST',
    headers: { origin, authorization: 'Bearer ' + env.WORDCUT_ACCESS },
  })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  const response = await get('quota', { headers: { cookie } })
  assert.match(response.headers.get('cache-control')!, /no-store/)
  assert.deepEqual(await response.json(), { ...available, state: 'occupied' })
  assert.equal(calls, 1)
})
