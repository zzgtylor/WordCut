import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { movieServer } from './service'
import { renderMovie } from './render'
import { movieManifest, type MovieManifest } from '../../src/movieProtocol'

import { railwayStorage } from './storage'
import type { StagedSource } from '../../tools/ffmpegInput'

const script = resolve(process.argv[1])
const spec = 'request.json'

async function runner(
  dir: string,
  job: MovieManifest,
  signal: AbortSignal,
  progress: (n: number) => void,
  stage?: StagedSource,
) {
  signal.throwIfAborted()
  await writeFile(join(dir, spec), JSON.stringify({ job, stage }), { mode: 0o600, flag: 'wx' })
  signal.throwIfAborted()
  try {
    await new Promise<void>((ok, fail) => {
      // Keep FFmpeg in a separate process group. Cancellation must also stop
      // packet probes and encoder grandchildren, not just the node child.
      const worker = spawn(process.execPath, ['--max-old-space-size=160', script, '--render'], {
        cwd: dir,
        detached: true,
        env: { PATH: process.env.PATH, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const kill = () => {
        if (worker.pid) {
          try {
            process.kill(-worker.pid, 'SIGKILL')
          } catch {
            /* already exited */
          }
        }
      }
      let error = 'render'
      const lines = createInterface({ input: worker.stdout })
      lines.on('line', (line) => {
        if (line.startsWith('error ')) error = line.slice(6, 40)
        else if (/^[0-9.]+$/.test(line)) progress(Number(line))
      })
      worker.once('error', fail)
      worker.once('close', (code) => {
        signal.removeEventListener('abort', kill)
        if (code === 0 && !signal.aborted) ok()
        else {
          kill()
          fail(Error(error))
        }
      })
      signal.addEventListener('abort', kill, { once: true })
    })
  } finally {
    await rm(join(dir, spec), { force: true })
  }
}
async function start() {
  const root = resolve('jobs')
  await mkdir(root, { recursive: true, mode: 0o700 })
  for (const name of await readdir(root)) {
    if (/^job-[a-zA-Z0-9]{6}$/.test(name)) await rm(join(root, name), { force: true, recursive: true })
  }
  const storage = railwayStorage(process.env)
  if (process.env.RAILWAY_SERVICE_ID && !storage) throw Error('Missing temporary storage')
  await storage?.sweep()
  const server = movieServer({
    storage,
    root,
    publicKey: process.env.WORDCUT_VERIFY_KEY ?? '',
    run: runner,
  })
  server.listen(Number(process.env.PORT ?? 10000), process.env.HOST ?? '0.0.0.0', () => {
    const address = server.address()
    if (address && typeof address !== 'string') console.log('WordCut movie v1 ready on port', address.port)
  })
  const stop = () => {
    server.close()
    server.closeAllConnections()
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}
if (process.argv[2] === '--render') {
  try {
    const specData = JSON.parse(await readFile(spec, 'utf8'))
    const job = movieManifest(specData.job)
    let last = -1
    await renderMovie(
      process.cwd(),
      job,
      (n) => {
        if (n >= last + 0.002) {
          console.log(n.toFixed(4))
          last = n
        }
      },
      specData.stage,
    )
  } catch (e) {
    const error = e instanceof Error ? e.message : 'render'
    console.log(
      'error',
      ['media', 'timing', 'source', 'codec', 'movie-size', 'movie-duration', 'storage'].includes(error)
        ? error
        : 'render',
    )
    process.exitCode = 1
  }
} else await start()
