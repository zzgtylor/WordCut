import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { generateKeyPairSync } from 'node:crypto'
import { createInterface } from 'node:readline'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { proxyMovie } from '../cloud/movieProxy'
import { movieEdit } from '../src/movieClient'
import type { Track } from '../src/project'

test(
  'the production process isolates the decoder, rejects invalid originals, and wipes temporary files',
  { timeout: 30000 },
  async (t) => {
    const scratch = await mkdtemp(join(tmpdir(), 'wc-job-sandbox-'))
    const outfile = join(scratch, 'serve.mjs')
    t.after(() => rm(scratch, { force: true, recursive: true }))
    await build({
      entryPoints: ['cloud/movie/main.ts'],
      outfile,
      platform: 'node',
      target: 'node24',
      format: 'esm',
      bundle: true,
      logLevel: 'silent',
    })
    const keys = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
      publicKeyEncoding: { type: 'spki', format: 'der' },
      privateKeyEncoding: { type: 'pkcs8', format: 'der' },
    })
    const config = JSON.stringify({ key: keys.privateKey.toString('base64'), host: 'test.up.railway.app' })
    const child = spawn(process.execPath, [outfile], {
      cwd: scratch,
      env: {
        PATH: process.env.PATH,
        PORT: '0',
        WORDCUT_VERIFY_KEY: keys.publicKey.toString('base64'),
        HOST: '127.0.0.1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    t.after(async () => {
      if (child.exitCode === null) {
        child.kill('SIGTERM')
        await once(child, 'close')
      }
    })
    const events = createInterface({ input: child.stdout })
    const [line] = await Promise.race([
      once(events, 'line'),
      once(child, 'close').then(() => {
        throw Error('startup')
      }),
    ])
    const base = 'http://127.0.0.1:' + Number(line.split(' ').at(-1))
    assert.equal((await fetch(base + '/health')).status, 200)
    const job = crypto.randomUUID()
    const post = (action: string, body?: Blob) =>
      proxyMovie(
        new Request('https://studio.test/api/cloud/movie', {
          method: 'POST',
          headers: { 'x-wordcut-id': job, 'x-wordcut-action': action, 'x-wordcut-offset': '0' },
          body,
        }),
        config,
        (_url, opts) => fetch(base + '/job', opts),
      )
    const file = new File(['corrupt source'], 'test.mp4')
    const source = {
      file,
      duration: 10,
      hash: 'f'.repeat(64),
      video: { width: 320, height: 180, fps: 24 },
    } as Track
    const { manifest } = movieEdit(
      source,
      [{ kind: 'word', text: 'one', speaker: 'A', deleted: false, start: 0, end: 10 }],
      480,
    )
    assert.equal((await post('create', manifest)).status, 200)
    assert.equal((await post('push', file)).status, 200)
    assert.equal((await post('finish')).status, 200)
    let status
    for (let i = 0; i < 150; i++) {
      status = await (await post('status')).json()
      if (status.phase === 'failed') break
      await new Promise((r) => setTimeout(r, 35))
    }
    assert.equal(status?.error, 'media')
    assert.deepEqual(await readdir(join(scratch, 'jobs')), [])
    assert.equal((await post('cancel')).status, 200)
  },
)

test('the cloud deployment package contains only a runtime Dockerfile and a portable server', async (t) => {
  const { execFileSync } = await import('node:child_process')
  const { readFile } = await import('node:fs/promises')
  const scratch = await mkdtemp(join(tmpdir(), 'wc-movie-package-'))
  t.after(() => rm(scratch, { force: true, recursive: true }))
  const out = join(scratch, 'release')
  execFileSync(process.execPath, ['scripts/build-movie.mjs', out], {stdio: 'pipe'})
  assert.deepEqual((await readdir(out)).sort(), ['Dockerfile', 'serve.mjs'])
  const docker = await readFile(join(out, 'Dockerfile'), 'utf8')
  assert.match(docker, /COPY --chown=node:node serve.mjs/)
  assert.match(docker, /ffmpeg -version/)
  assert.match(docker, /USER node/)
  assert.doesNotMatch(docker, /npm install|npm ci|EXPOSE 80$/m)
  execFileSync(process.execPath,['--check',join(out,'serve.mjs')])
})
