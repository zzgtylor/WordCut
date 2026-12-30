import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { mkdtemp, readdir, rename, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, createHash } from 'node:crypto'
import { proxyMovie } from '../cloud/movieProxy'
import { cloudGateway, type Bindings } from '../cloud/worker'
import { movieServer } from '../cloud/movie/service'
import { movieEdit } from '../src/movieClient'
import { remoteEdit } from '../src/cloudClient'
import { buildPlan, type Token } from '../src/edl'
import { movieManifest, MOVIE_PART, MOVIE_BYTES, MOVIE_SECONDS } from '../src/movieProtocol'
import { validateRenderDocument } from '../src/cloudProtocol'
import type { Track } from '../src/project'

const media = Buffer.from('example movie')
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
function source(duration = 3753.64, data = media) {
  return {
    file: new File([new Uint8Array(data)], 'private-talk.mp4'),
    name: 'private-talk',
    title: 'clinic',
    duration,
    hash: hash(data),
    video: { width: 720, height: 576, fps: 25 },
  } as Track
}
function edits(end = 3753.64): Token[] {
  return [0, 1, 2].map((n) => ({
    kind: 'word',
    text: 'private ' + n,
    speaker: 'Host',
    start: n === 2 ? 2 : n,
    end: n === 2 ? end : n + 1,
    deleted: n === 1,
  }))
}
const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  publicKeyEncoding: { type: 'spki', format: 'der' },
  privateKeyEncoding: { type: 'pkcs8', format: 'der' },
})
const config = JSON.stringify({ host: 'wordcut-demo.up.railway.app', key: privateKey.toString('base64') })
const id = crypto.randomUUID()
const origin = 'https://wordcut.test'
function action(
  a: string,
  body?: Blob,
  offset = 0,
  job: string = id,
  headers: Record<string, string> = {},
) {
  return new Request(origin + '/api/cloud/movie', {
    method: 'POST',
    body,
    headers: {
      origin,
      'x-wordcut-action': a,
      'x-wordcut-id': job,
      'x-wordcut-offset': String(offset),
      ...headers,
    },
  })
}
test('a movie manifest is bounded and excludes speech, filenames, history and deleted text', async () => {
  const track = source(),
    tokens = edits()
  assert.throws(() => remoteEdit(track, tokens, 'mp4', 480), /duration/)
  const prepared = movieEdit(track, tokens, 480)
  const raw = await prepared.manifest.text()
  assert.doesNotMatch(raw, /private|clinic|Host/)
  const job = movieManifest(JSON.parse(raw))
  assert.equal(job.expected, buildPlan(tokens, track.duration).total)
  assert.equal(job.bytes, media.length)
  assert.equal(job.doc.assets.length, 1)
  assert.equal(prepared.file, track.file)
  assert.throws(() => validateRenderDocument(job.doc), /protocol/)
  for (const swap of [
    { bytes: MOVIE_BYTES + 1 },
    { bytes: 0 },
    { resolution: 1080 },
    { expected: MOVIE_SECONDS + 1 },
    { expected: -1 },
    { title: 'extra' },
    { doc: { ...job.doc, assets: [...job.doc.assets, ...job.doc.assets] } },
    { doc: { ...job.doc, sequence: [{ asset: 0, start: 0, end: MOVIE_SECONDS + 1 }] } },
    { doc: { ...job.doc, tokens: edits() } },
  ]) {
    assert.throws(() => movieManifest({ ...job, ...swap }))
  }
  assert.throws(() => movieEdit({ ...track, partial: {} as never }, tokens, 480))
  assert.throws(() => movieEdit({ ...track, duration: MOVIE_SECONDS + 1 }, tokens, 480))
})
test('the movie proxy only forwards permitted calls through an authenticated same-origin session', async () => {
  const key = 'Z'.repeat(42)
  const env: Bindings = { WORDCUT_ACCESS: key, WORDCUT_LONG: config }
  assert.equal((await cloudGateway(action('status'), env)).status, 401)
  assert.equal(
    (await cloudGateway(action('status', undefined, 0, id, { origin: 'https://other.test' }), env)).status,
    403,
  )
  const unlock = await cloudGateway(
    new Request(origin + '/api/cloud/unlock', {
      method: 'POST',
      headers: { origin, authorization: 'Bearer ' + key },
    }),
    env,
  )
  const cookie = unlock.headers.get('set-cookie')!.split(';')[0]
  const session = await cloudGateway(
    new Request(origin + '/api/cloud/session', { headers: { cookie } }),
    env,
  )
  assert.equal((await session.json()).longRender, true)
  assert.equal(
    (await cloudGateway(action('status', undefined, 0, id, { cookie }), { WORDCUT_ACCESS: key })).status,
    503,
  )
  for (const req of [
    action('create', undefined, 0, 'XYZ'),
    action('whatever'),
    action('read', undefined, -1),
    action('push', new Blob(['x']), 1.5),
    action('read', new Blob(['unexpected'])),
  ]) {
    assert.equal((await proxyMovie(req, config)).status, 400)
  }
  for (const host of [
    'http://wordcut.up.railway.app',
    'untrusted.com',
    'old.onrender.com',
    'fake.up.railway.app.example.net',
    'x.up.railway.app/bad',
    'x.up.railway.app@else.test',
  ]) {
    assert.equal(
      (await proxyMovie(action('status'), JSON.stringify({ ...JSON.parse(config), host }))).status,
      503,
    )
  }
  const reply = await proxyMovie(
    action('status', undefined, 0, id, { cookie, authorization: 'Bearer ' + key }),
    config,
    async (url, init) => {
      assert.equal(url, 'https://wordcut-demo.up.railway.app/job')
      const h = new Headers(init?.headers)
      assert.equal(h.has('cookie'), false)
      assert.equal(h.has('origin'), false)
      assert.ok(h.get('authorization') && !h.get('authorization')!.includes(key))
      assert.equal(init?.redirect, 'manual')
      return Response.json(
        { phase: 'rendering' },
        { headers: { 'Set-Cookie': 'bad', Location: 'https://example.org' } },
      )
    },
  )
  assert.equal(reply.status, 200)
  assert.match(reply.headers.get('cache-control')!, /no-store/)
  assert.equal(reply.headers.has('location'), false)
  assert.equal(reply.headers.has('set-cookie'), false)
})
test('movie uploads never follow a redirect and preserve the upstream status on cleanup failure', async () => {
  for (const status of [301, 302, 303, 307, 308, 404]) {
    let calls = 0
    let redirect: RequestRedirect | undefined
    const response = await proxyMovie(action('push', new Blob(['one block'])), config, async (_, init) => {
      calls++
      redirect = init?.redirect
      return new Response(
        new ReadableStream({
          cancel() {
            if (status === 404) throw Error('connection already closed')
          },
        }),
        { status, headers: { location: 'https://elsewhere.invalid/' } },
      )
    })
    assert.equal(calls, 1)
    assert.equal(redirect, 'manual')
    assert.equal(response.status, status === 404 ? 404 : 502)
    assert.equal(response.headers.has('location'), false)
    assert.deepEqual(await response.json(), {})
  }
})
test('the dedicated service resumes complete chunks, refuses parallel jobs and cleans up after download', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'wordcut-service-test-'))
  const data = Buffer.alloc(MOVIE_PART + 31, 55)
  const track = source(3753.64, data)
  const { manifest, file } = movieEdit(track, edits(), 480)
  const result = Buffer.from('test output')
  let processes = 0
  const server = movieServer({
    root: temp,
    publicKey: publicKey.toString('base64'),
    run: async (dir, _job, signal, progress) => {
      processes++
      signal.throwIfAborted()
      progress(0.45)
      assert.deepEqual(await readFile(join(dir, 'source.bin')), data)
      await writeFile(join(dir, 'result.mp4'), result)
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await rm(temp, { recursive: true, force: true })
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error()
  const base = 'http://127.0.0.1:' + addr.port
  assert.equal((await fetch(base + '/health')).status, 200)
  assert.equal((await fetch(base + '/job', { method: 'POST' })).status, 401)
  const call = (a: string, b?: Blob, off?: number, job?: string) =>
    proxyMovie(action(a, b, off, job), config, (_url, init) => fetch(base + '/job', init))
  assert.equal((await call('create', new Blob(['{}']))).status, 400)
  assert.equal((await call('create', manifest)).status, 200)
  assert.equal((await call('create', manifest, 0, crypto.randomUUID())).status, 409)
  assert.equal((await call('status', undefined, 0, crypto.randomUUID())).status, 404)
  assert.equal((await call('finish')).status, 409)
  assert.equal((await call('push', file.slice(0, 50))).status, 400)
  assert.equal((await call('push', file.slice(0, MOVIE_PART))).status, 200)
  assert.equal((await (await call('create', manifest)).json()).offset, MOVIE_PART)
  assert.equal((await call('push', file.slice(0, MOVIE_PART))).status, 409)
  assert.equal((await call('push', file.slice(MOVIE_PART), MOVIE_PART)).status, 200)
  assert.equal((await call('finish')).status, 200)
  let state = await (await call('status')).json()
  for (let i = 0; state.phase === 'rendering' && i < 60; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    state = await (await call('status')).json()
  }
  assert.equal(state.phase, 'ready')
  assert.equal(processes, 1)
  assert.equal(state.sha256, hash(result))
  assert.equal(state.size, result.length)
  assert.equal(await (await call('read')).text(), result.toString())
  assert.equal((await call('cancel')).status, 200)
  assert.equal((await call('status')).status, 404)
  assert.deepEqual(await readdir(temp), [])
})

test('the route includes document bytes and checks the actual number of kept clips before transfer', async () => {
  const { isLongMovie } = await import('../src/MovieDialog')
  const { LIMIT } = await import('../src/cloudProtocol')
  const input = { ...source(300), file: { size: LIMIT - 65536 } as File }
  const words: Token[] = Array.from({ length: 600 }, (_, i) => ({
    kind: 'word',
    text: 'hello',
    start: i / 2,
    end: (i + 1) / 2,
    deleted: i === 100,
    speaker: 'A',
  }))
  assert.equal(isLongMovie(input, 299.5, words), true)
  assert.equal(isLongMovie({ ...input, file: { size: LIMIT - 1000000 } as File }, 299.5, words), false)
  const many: Token[] = Array.from({ length: 8194 }, (_, i) => ({
    kind: 'word',
    start: i / 2,
    end: (i + 1) / 2,
    deleted: i % 2 === 1,
    text: 'abc',
    speaker: 'A',
  }))
  assert.throws(() => movieEdit(source(4097), many, 480), /movie-clips/)
})
test('cancel while receiving a part releases the job before a different upload', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wc-cancel-'))
  const server = movieServer({
    root,
    publicKey: publicKey.toString('base64'),
    run: async () => {
      throw Error('unexpected')
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error()
  const base = 'http://127.0.0.1:' + addr.port + '/job'
  const { manifest } = movieEdit(source(), edits(), 480)
  const call = (a: string, b?: Blob, job?: string) =>
    proxyMovie(action(a, b, 0, job), config, (_url, init) => fetch(base, init))
  assert.equal((await call('create', manifest)).status, 200)
  const part = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array([1]))
    },
  })
  const request = once(server, 'request')
  const pending = proxyMovie(action('push', new Blob(['a'])), config, (_url, init) =>
    fetch(base, { ...init, body: part }),
  )
  await request
  const reply = await call('cancel')
  assert.equal(reply.status, 200)
  await pending
  assert.equal((await call('status')).status, 404)
  assert.deepEqual(await readdir(root), [])
  const next = crypto.randomUUID()
  assert.equal((await call('create', manifest, next)).status, 200)
  await call('cancel', undefined, next)
})

test('cloud service verifies an encrypted source, erases blocks before download and clears failed uploads', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wordcut-stage-test-'))
  const blocks = new Map<string, Buffer>()
  const server = movieServer({
    publicKey: publicKey.toString('base64'),
    root,
    storage: {
      async put(k, b) {
        blocks.set(k, Buffer.from(b))
      },
      async get(k) {
        return Buffer.from(blocks.get(k)!)
      },
      async remove(keys) {
        for (const k of keys) blocks.delete(k)
      },
    },
    run: async (dir, _job, _signal, _progress, stage) => {
      assert.equal(blocks.size, 1)
      assert.deepEqual(await readdir(dir), [])
      assert.ok(stage)
      const bytes = Buffer.from(await (await fetch(stage.base + 'source.bin')).arrayBuffer())
      assert.deepEqual(bytes, media)
      await writeFile(join(dir, 'result.mp4'), bytes)
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  const call = (a: string, b?: Blob) =>
    proxyMovie(action(a, b), config, (_url, init) =>
      fetch('http://127.0.0.1:' + address.port + '/job', init),
    )
  const { file, manifest } = movieEdit(source(), edits(), 480)
  for (const mode of ['ok', 'cancel', 'bad']) {
    assert.equal((await call('create', manifest)).status, 200)
    assert.equal(
      (await call('push', mode === 'bad' ? new Blob([new Uint8Array(file.size)]) : file)).status,
      200,
    )
    assert.equal(blocks.size, 1)
    if (mode !== 'cancel') {
      await call('finish')
      let state
      for (let i = 0; i < 150; i++) {
        state = await (await call('status')).json()
        if (state.phase !== 'rendering') break
        await new Promise((ok) => setTimeout(ok, 10))
      }
      if (mode === 'ok') {
        assert.equal(state.phase, 'ready')
        assert.equal(await (await call('read')).text(), media.toString())
      } else assert.equal(state.error, 'source')
      assert.equal(blocks.size, 0)
    }
    assert.equal((await call('cancel')).status, 200)
    assert.equal(blocks.size, 0)
    assert.deepEqual(await readdir(root), [])
  }
})

test('failed block cleanup still removes scratch files and releases the renderer', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wordcut-cleanup-'))
  const blocks = new Set<string>()
  let offline = true
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const server = movieServer({
    root,
    publicKey: publicKey.toString('base64'),
    storage: {
      async put(key) {
        blocks.add(key)
      },
      async get() {
        throw Error('unexpected read')
      },
      async remove(keys) {
        if (offline && keys.length) {
          await blocked
          throw Error('storage')
        }
        for (const key of keys) blocks.delete(key)
      },
    },
    run: async () => assert.fail('unexpected render'),
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    release()
    offline = false
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error()
  const call = (a: string, b?: Blob, job?: string) =>
    proxyMovie(action(a, b, 0, job), config, (_url, init) =>
      fetch('http://127.0.0.1:' + addr.port + '/job', init),
    )
  const { manifest, file } = movieEdit(source(), edits(), 480)
  assert.equal((await call('create', manifest)).status, 200)
  assert.equal((await call('push', file)).status, 200)
  const [dir] = await readdir(root)
  await writeFile(join(root, dir, 'result.mp4'), media)
  const first = once(server, 'request')
  const cancel = call('cancel')
  await first
  const second = once(server, 'request')
  const duplicate = call('cancel')
  await second
  release()
  assert.equal((await cancel).status, 502)
  assert.equal((await duplicate).status, 502)
  assert.equal(blocks.size, 1)
  const scratch = await readdir(root)
  const next = crypto.randomUUID()
  const create = await call('create', manifest, next)
  assert.deepEqual({ scratch, next: create.status }, { scratch: [], next: 200 })
  offline = false
  assert.equal((await call('cancel')).status, 404)
  assert.equal((await call('push', file, next)).status, 200)
  const held = root + '-held'
  await rename(root, held)
  try {
    await writeFile(root, 'not a directory')
    assert.equal((await call('cancel', undefined, next)).status, 502)
    assert.equal((await call('create', manifest)).status, 409)
  } finally {
    await rm(root, { force: true })
    await rename(held, root)
  }
  assert.equal((await call('cancel', undefined, next)).status, 200)
  assert.deepEqual(await readdir(root), [])
})
