import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, rm, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  movieCommand,
  movieProof,
  movieManifest,
  MOVIE_PART,
  MOVIE_JSON,
  MOVIE_OUTPUT,
  type MovieManifest,
  type MovieCommand,
  type MovieState,
} from '../../src/movieProtocol'

import { TempMovie, scratchBytes, type Blocks } from './stage'
import type { StagedSource } from '../../tools/ffmpegInput'

type Runner = (
  dir: string,
  job: MovieManifest,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  stage?: StagedSource,
) => Promise<void>
type Options = {
  storage?: Blocks
  publicKey: string
  root: string
  run: Runner
  idleMs?: number
  limitMs?: number
}
type Work = {
  stage?: TempMovie
  dir: string
  id: string
  fingerprint: string
  job: MovieManifest
  state: MovieState
  touched: number
  started: number
  controller: AbortController
  task?: Promise<void>
}

export async function fileHash(path: string, signal: AbortSignal) {
  const h = createHash('sha256')
  for await (const block of createReadStream(path, { signal })) h.update(block)
  return h.digest('hex')
}

function authorize(value: string) {
  const key = createPublicKey({ key: Buffer.from(value, 'base64'), type: 'spki', format: 'der' })
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw Error('Invalid verification key')
  const recent = new Map<string, number>()
  return (req: IncomingMessage): MovieCommand => {
    const cmd = movieCommand({
      get: (name) => {
        const value = req.headers[name]
        return typeof value === 'string' ? value : null
      },
    })
    const match = /^WordCut (\d{13}\.[a-f0-9-]{36})\.([a-zA-Z0-9+/]{86}==)$/.exec(
      req.headers.authorization ?? '',
    )
    const now = Date.now()
    if (
      !match ||
      Math.abs(now - Number(match[1].slice(0, 13))) > 120000 ||
      recent.has(match[1]) ||
      !verify(
        'sha256',
        Buffer.from(movieProof(cmd, match[1])),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(match[2], 'base64'),
      )
    )
      throw Error('unauthorized')
    for (const [stamp, time] of recent) if (now - time > 240000) recent.delete(stamp)
    if (recent.size >= 20000) throw Error('busy')
    recent.set(match[1], now)
    return cmd
  }
}

class Problem extends Error {
  constructor(readonly code: number) {
    super('Rejected request')
  }
}
async function body(req: IncomingMessage, max: number) {
  if (Number(req.headers['content-length']) > max) throw new Problem(413)
  const chunks: Buffer[] = []
  let n = 0
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    n += part.length
    if (n > max) throw new Problem(413)
    chunks.push(part)
  }
  if (!n || !req.complete) throw new Problem(400)
  return Buffer.concat(chunks, n)
}
function send(res: ServerResponse, status: number, value: object = {}) {
  if (res.headersSent || res.destroyed) return
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}

export function movieServer(options: Options) {
  const verifyRequest = authorize(options.publicKey)
  let current: Work | undefined
  let busy = false
  let pending:
    | { id: string; req: IncomingMessage; res: ServerResponse; cancelled: boolean; done: Promise<boolean> }
    | undefined
  const idle = options.idleMs ?? 4 * 60 * 1000,
    limit = options.limitMs ?? 6 * 3600 * 1000
  async function clear(work: Work) {
    work.controller.abort()
    await work.task
    try {
      await work.stage?.close()
    } finally {
      await rm(work.dir, { recursive: true, force: true, maxRetries: 3 })
      if (current === work) current = undefined
    }
  }
  async function expire() {
    if (!current || busy || (Date.now() - current.touched < idle && Date.now() - current.started < limit))
      return
    busy = true
    try {
      await clear(current)
    } finally {
      busy = false
    }
  }
  const sweep = setInterval(
    () => void expire().catch(() => console.error('Temporary file cleanup failed')),
    Math.min(idle, 15000),
  )
  sweep.unref()
  async function compute(work: Work) {
    const { state, dir, controller, job } = work
    const result = join(dir, 'result.mp4')
    try {
      const stage = await work.stage?.start({ bytes: job.bytes, sha256: job.doc.assets[0].sha256 })
      controller.signal.throwIfAborted()
      await options.run(
        dir,
        job,
        controller.signal,
        (n) => {
          if (Number.isFinite(n)) state.progress = Math.min(0.99, Math.max(0, n))
        },
        stage,
      )
      controller.signal.throwIfAborted()
      work.stage?.verify()
      await work.stage?.close()
      await rm(join(dir, 'source.bin'), { force: true })
      const size = (await stat(result)).size
      if (!size || size > MOVIE_OUTPUT) throw Error('movie-size')
      const sha256 = await fileHash(result, controller.signal)
      state.sha256 = sha256
      state.size = size
      state.phase = 'ready'
      state.progress = 1
      work.touched = Date.now()
    } catch (error) {
      await work.stage?.close().catch(() => console.error('Temporary storage cleanup failed'))
      // No media or document survives a failed child. Retain an error code
      // briefly for the authenticated owner, never an FFmpeg diagnostic.
      await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() =>
        console.error('Temporary file cleanup failed'),
      )
      const code = error instanceof Error ? error.message : 'render'
      state.error = [
        'source',
        'media',
        'movie-size',
        'codec',
        'movie-duration',
        'storage',
        'timing',
      ].includes(code)
        ? code
        : 'render'
      state.phase = 'failed'
    }
  }
  async function handle(req: IncomingMessage, res: ServerResponse, cmd: MovieCommand) {
    const { id, action, offset } = cmd
    if (action === 'create') {
      const data = await body(req, MOVIE_JSON)
      const fingerprint = createHash('sha256').update(data).digest('hex')
      if (current) {
        if (id !== current.id || fingerprint !== current.fingerprint) throw new Problem(409)
        current.touched = Date.now()
        return send(res, 200, current.state)
      }
      let job
      try {
        job = movieManifest(JSON.parse(data.toString('utf8')))
      } catch {
        throw new Problem(400)
      }
      const space = await statfs(options.root)
      const maxOutput = job.expected * (job.resolution === 480 ? 155000 : 240000)
      const required = options.storage
        ? scratchBytes(job.expected, job.resolution)
        : job.bytes + 2 * maxOutput + 128 * 1024 ** 2
      if (space.bavail * space.bsize < required) throw new Problem(507)
      const dir = await mkdtemp(join(options.root, 'job-'))
      current = {
        stage: options.storage ? new TempMovie(options.storage) : undefined,
        dir,
        id,
        fingerprint,
        job,
        state: { phase: 'uploading', offset: 0 },
        touched: Date.now(),
        started: Date.now(),
        controller: new AbortController(),
      }
      return send(res, 200, current.state)
    }
    const w = current
    if (!w || w.id !== id) throw new Problem(404)
    w.touched = Date.now()
    const { state, job, dir } = w
    if (action === 'cancel') {
      await clear(w)
      return send(res, 200, { ok: true })
    }
    if (action === 'push') {
      if (state.phase !== 'uploading' || offset !== state.offset || offset >= job.bytes)
        throw new Problem(409)
      const n = Math.min(MOVIE_PART, job.bytes - offset)
      const chunk = await body(req, n)
      if (chunk.length !== n) throw new Problem(400)
      if (w.stage) {
        await w.stage.append(chunk)
        state.offset += n
        return send(res, 200, state)
      }
      const f = await open(join(dir, 'source.bin'), offset ? 'r+' : 'w', 0o600)
      try {
        // A partial disk failure or lost response never moves the acknowledged offset.
        let at = 0
        while (at < n) {
          const { bytesWritten } = await f.write(chunk, at, n - at, offset + at)
          if (!bytesWritten) throw new Problem(507)
          at += bytesWritten
        }
      } finally {
        await f.close()
      }
      state.offset += n
    } else if (action === 'finish') {
      if (state.offset !== job.bytes) throw new Problem(409)
      if (state.phase === 'uploading') {
        state.phase = 'rendering'
        w.task = compute(w)
      }
    } else if (action === 'read') {
      if (state.phase !== 'ready' || !state.size || offset >= state.size) throw new Problem(409)
      const end = Math.min(offset + MOVIE_PART, state.size) - 1
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(end + 1 - offset),
      })
      await pipeline(createReadStream(join(dir, 'result.mp4'), { start: offset, end }), res)
      return
    }
    send(res, 200, state)
  }

  const server = createServer(
    { requestTimeout: 120000, headersTimeout: 15000, maxHeaderSize: 8192 },
    async (req, res) => {
      res.setHeader('cache-control', 'private, no-store')
      res.setHeader('x-content-type-options', 'nosniff')
      if (req.url === '/health' && (req.method === 'GET' || req.method === 'HEAD'))
        return send(res, 200, { ok: true, version: 1 })
      if (req.url !== '/job' || req.method !== 'POST') return send(res, 404)
      let cmd
      try {
        cmd = verifyRequest(req)
      } catch {
        return send(res, 401)
      }
      // A cancel is allowed to interrupt its own request body or download.
      // Wait for the writer to close before acknowledging deletion.
      if (cmd.action === 'cancel' && pending?.id === cmd.id) {
        const task = pending
        task.cancelled = true
        if (!task.req.complete) task.req.destroy()
        else if (task.res.headersSent && !task.res.writableEnded) task.res.destroy()
        const ok = await task.done
        return send(res, ok ? 200 : 500, { ok })
      }
      if (busy) return send(res, 429)
      busy = true
      let cleanupFailed = false
      let release!: (ok: boolean) => void
      pending = {
        id: cmd.id,
        req,
        res,
        cancelled: false,
        done: new Promise<boolean>((resolve) => {
          release = resolve
        }),
      }
      try {
        await handle(req, res, cmd)
      } catch (e) {
        if (cmd.action === 'cancel') cleanupFailed = true
        send(
          res,
          e instanceof Problem ? e.code : (e as NodeJS.ErrnoException)?.code === 'ENOSPC' ? 507 : 500,
        )
      } finally {
        if (pending.cancelled && current?.id === cmd.id)
          await clear(current).catch(() => {
            cleanupFailed = true
            console.error('Temporary file cleanup failed')
          })
        pending = undefined
        busy = false
        release(!cleanupFailed && current?.id !== cmd.id)
      }
    },
  )
  server.on('close', () => {
    clearInterval(sweep)
    if (current) void clear(current).catch(() => console.error('Temporary file cleanup failed'))
  })
  return server
}
