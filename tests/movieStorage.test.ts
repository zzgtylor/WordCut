import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readdir, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { TempMovie, type Blocks, scratchBytes } from '../cloud/movie/stage'
import { railwayStorage } from '../cloud/movie/storage'
import { renderMovie } from '../cloud/movie/render'
import { MOVIE_PART, MOVIE_OUTPUT, MOVIE_SECONDS } from '../src/movieProtocol'
import { movieEdit } from '../src/movieClient'
import type { Track } from '../src/project'
import { movieRate } from '../tools/media'
import { inputOptions } from '../tools/ffmpegInput'

function memory() {
  const data = new Map<string, Buffer>()
  const store: Blocks = {
    async put(key, body) {
      data.set(key, Buffer.from(body))
    },
    async get(key) {
      return Buffer.from(data.get(key)!)
    },
    async remove(keys) {
      keys.forEach((key) => data.delete(key))
    },
  }
  return { data, store }
}
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')

test('Railway free storage fits an 8 GiB original, bounded video parts and a local result', () => {
  assert.equal(MOVIE_OUTPUT, 750 * 1024 * 1024)
  for (const duration of [180, 3600, 3753, 5400, 7200, MOVIE_SECONDS]) {
    for (const res of [480, 720] as const) {
      const rate = movieRate(res, duration)
      const media = duration * (rate + 128) * 125
      assert.ok(media < MOVIE_OUTPUT && rate >= 360 && rate <= (res === 480 ? 900 : 1500))
      assert.ok(scratchBytes(duration, res) < 1_000_000_000)
      assert.ok(media + 8 * 1024 ** 3 + 300000 < 10_000_000_000)
    }
  }
  assert.throws(() => inputOptions('mov', 'https://example.org/a.mp4'))
  assert.throws(() => inputOptions('mov', 'http://127.0.0.1:80/not-our-job/source.bin'))
})

test('encrypted parts are seekable across 4 MiB and isolated from unrelated requests', async (t) => {
  const { data, store } = memory()
  const stage = new TempMovie(store)
  t.after(() => stage.close())
  const a = randomBytes(MOVIE_PART),
    b = randomBytes(41)
  const h = hash(Buffer.concat([a, b]))
  const original = { bytes: a.length + b.length, sha256: h }
  await stage.append(a)
  await stage.append(b)
  assert.equal(data.size, 2)
  assert.ok(!Array.from(data.values()).some((x) => x.includes(a.subarray(0, 32)) || x.includes(b)))
  await assert.rejects(stage.start({ ...original, sha256: '0'.repeat(64) }), /source/)
  const { base } = await stage.start(original)
  const path = base + 'source.bin'
  assert.equal((await fetch(base + 'missing')).status, 404)
  assert.equal((await fetch(new URL('/source.bin', base))).status, 404)
  assert.equal(
    (await fetch(path, { method: 'HEAD' })).headers.get('content-length'),
    String(a.length + b.length),
  )
  for (const v of ['bytes=-1', 'bytes=3-2', 'bytes=1-2,4-5', 'bytes=9000000-']) {
    assert.equal((await fetch(path, { headers: { range: v } })).status, 416)
  }
  const res = await fetch(path, { headers: { range: `bytes=${a.length - 10}-${a.length + 9}` } })
  assert.equal(res.status, 206)
  assert.deepEqual(
    Buffer.from(await res.arrayBuffer()),
    Buffer.concat([a.subarray(-10), b.subarray(0, 10)]),
  )
  const end = await fetch(path, { headers: { range: `bytes=${a.length}-` } })
  assert.deepEqual(Buffer.from(await end.arrayBuffer()), b)
  assert.equal((await fetch(path, { method: 'PUT', body: 'poison' })).status, 404)
  const part = base + 'part0.mkv'
  assert.equal((await fetch(part, { method: 'PUT', body: 'frames' })).status, 201)
  assert.equal((await fetch(part)).status, 200)
  assert.equal(await (await fetch(part)).text(), 'frames')
  assert.equal((await fetch(part, { method: 'PUT', body: 'overwrite' })).status, 409)
  assert.equal((await fetch(base + 'part99999.mkv', { method: 'PUT', body: 'x' })).status, 404)
  await stage.close()
  assert.equal(data.size, 0)
  await assert.rejects(fetch(path))
})

test('corrupt blocks cannot silently synthesize audio gaps, and failed writes can retry', async (t) => {
  const { data, store } = memory()
  let fail = true
  const stage = new TempMovie({
    ...store,
    async put(k, v) {
      if (fail) {
        fail = false
        throw Error('storage')
      }
      await store.put(k, v)
    },
  })
  t.after(() => stage.close())
  const bytes = randomBytes(21)
  await assert.rejects(stage.append(bytes), /storage/)
  await stage.append(bytes)
  const { base } = await stage.start({ bytes: bytes.length, sha256: hash(bytes) })
  Array.from(data.values())[0][16] ^= 1
  const res = await fetch(base + 'source.bin').catch(() => null)
  if (res?.ok) await assert.rejects(res.arrayBuffer())
  assert.throws(() => stage.verify(), /storage/)
  await stage.close()
  assert.equal(data.size, 0)
})

test('the private bucket accepts only its reserved namespace and scoped object keys', async () => {
  const env = { WORDCUT_BUCKET: 'wc-test', WORDCUT_STORE_ID: 'example', WORDCUT_STORE_SECRET: 'fixture' }
  assert.equal(railwayStorage({}), undefined)
  assert.throws(() => railwayStorage({ ...env, WORDCUT_BUCKET: 'bad.example.com' }))
  assert.throws(() => railwayStorage({ ...env, WORDCUT_STORE_ID: undefined }))
  const blobs = new Map<string, Buffer>()
  const account = railwayStorage(env, async (input) => {
    const req = input as Request
    const url = new URL(req.url)
    assert.equal(url.hostname, 'wc-test.t3.storageapi.dev')
    assert.equal(req.redirect, 'error')
    assert.match(req.headers.get('authorization')!, /^AWS4-HMAC-SHA256 /)
    const k = url.pathname.slice(1)
    if (!k) {
      assert.equal(url.searchParams.get('prefix'), 'wordcut-v1/')
      return new Response(
        '<ListBucketResult>' +
          Array.from(blobs.keys())
            .map((x) => '<Contents><Key>' + x + '</Key></Contents>')
            .join('') +
          '</ListBucketResult>',
      )
    }
    if (req.method === 'PUT') blobs.set(k, Buffer.from(await req.arrayBuffer()))
    if (req.method === 'DELETE') blobs.delete(k)
    return new Response(req.method === 'GET' ? new Uint8Array(blobs.get(k)!) : null)
  })!
  const key = `wordcut-v1/${crypto.randomUUID()}/source.bin/0`
  await account.put(key, Buffer.from('x'))
  assert.equal((await account.get(key)).toString(), 'x')
  await assert.rejects(account.get('other-key'))
  await assert.rejects(account.remove(['arbitrary/name']))
  await account.sweep()
  assert.equal(blobs.size, 0)
})

const ffmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0
test(
  'FFmpeg can cut a remote tail-indexed movie with no local original or accumulated MKV files',
  { skip: !ffmpeg, timeout: 30000 },
  async (t) => {
    const { store, data } = memory()
    const stage = new TempMovie(store)
    const work = await mkdtemp(join(tmpdir(), 'wc-remote-'))
    t.after(async () => {
      await stage.close()
      await rm(work, { force: true, recursive: true })
    })
    const input = join(work, 'input.mp4')
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=512x288:r=30000/1001:d=12',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:sample_rate=48000:duration=12',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-preset',
      'ultrafast',
      '-crf',
      '8',
      '-c:a',
      'aac',
      input,
    ])
    const bytes = await readFile(input)
    await rm(input)
    const duration = +((360 * 1001) / 30000).toFixed(3)
    const track = {
      file: new File([new Uint8Array(bytes)], 'private.mp4'),
      duration,
      hash: hash(bytes),
      video: { width: 512, height: 288, fps: 30000 / 1001 },
    } as Track
    const { manifest } = movieEdit(
      track,
      [0, 1, 2].map((n) => ({
        kind: 'word',
        text: 'abc',
        speaker: 'A',
        start: n * 4,
        end: n === 2 ? duration : n * 4 + 4,
        deleted: n === 1,
      })),
      480,
    )
    const job = JSON.parse(await manifest.text())
    for (let i = 0; i < bytes.length; i += MOVIE_PART) await stage.append(bytes.subarray(i, i + MOVIE_PART))
    const media = await stage.start({ bytes: bytes.length, sha256: track.hash! })
    await renderMovie(work, job, () => {}, media)
    stage.verify()
    assert.ok([...data.keys()].some((x) => x.includes('/part')))
    assert.deepEqual(await readdir(work), ['result.mp4'])
    const path = join(work, 'result.mp4')
    const info = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_streams', path], { encoding: 'utf8' }),
    )
    assert.equal(info.streams[0].nb_frames, '240')
    // The older stream-copy muxer on Debian applies setts at the MKV
    // timescale even when it chooses a different MP4 output timescale.
    assert.equal(info.streams[0].time_base, '1/1000')
    assert.ok(Math.abs(+info.streams[1].duration - (duration - 4)) < 0.005)
    execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', path, '-f', 'null', '-'])
    await stage.close()
    assert.equal(data.size, 0)
  },
)
