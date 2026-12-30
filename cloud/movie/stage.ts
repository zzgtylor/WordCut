import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { MOVIE_PART, MOVIE_OUTPUT, MOVIE_CLIPS } from '../../src/movieProtocol'
import type { StagedSource } from '../../tools/ffmpegInput'

export type Blocks = {
  get(key: string): Promise<Buffer>
  put(key: string, body: Buffer): Promise<void>
  remove(keys: string[]): Promise<void>
}

export function scratchBytes(seconds: number, resolution: number) {
  return (
    128 * 1024 ** 2 + Math.min(MOVIE_OUTPUT, Math.ceil(seconds * (resolution === 480 ? 155000 : 240000)))
  )
}

const original = 'source.bin'
// Encrypted, independently authenticated chunks support FFmpeg range seeks.
// Only a loopback reader in this process has the key. It is never persisted.
export class TempMovie {
  private readonly store: Blocks
  private readonly key = randomBytes(32)
  private readonly prefix = 'wordcut-v1/' + randomUUID() + '/'
  private readonly path = '/' + randomBytes(24).toString('hex') + '/'
  private readonly digest = createHash('sha256')
  private readonly sizes = new Map<string, number>()
  private readonly keys = new Set<string>()
  private readonly cache = new Map<string, Promise<Buffer>>()
  private readonly inflight = new Set<Promise<void>>()
  private readonly server = createServer({ requestTimeout: 0 }, (req, res) => {
    const task = this.serve(req, res).catch(() => {
      this.failed = true
      if (!res.headersSent) res.writeHead(500).end()
      else res.destroy()
    })
    this.inflight.add(task)
    void task.finally(() => this.inflight.delete(task))
  })
  private bytes = 0
  private head = ''
  private parts = 0
  private failed = false
  private sealed = false
  private closing?: Promise<void>

  constructor(store: Blocks) {
    this.store = store
  }

  private async write(file: string, offset: number, block: Buffer) {
    if (this.sealed || offset % MOVIE_PART || !block.length || block.length > MOVIE_PART)
      throw Error('storage')
    const name = this.prefix + file + '/' + offset / MOVIE_PART
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(Buffer.from(name))
    const bytes = cipher.update(block)
    cipher.final()
    this.keys.add(name)
    await this.store.put(name, Buffer.concat([iv, cipher.getAuthTag(), bytes]))
  }
  async append(block: Buffer) {
    if (this.sizes.has(original)) throw Error('source')
    await this.write(original, this.bytes, block)
    if (!this.bytes) this.head = block.toString('hex', 0, 12)
    this.digest.update(block)
    this.bytes += block.length
  }
  async start({ bytes, sha256 }: { bytes: number; sha256: string }): Promise<StagedSource> {
    if (
      this.sealed ||
      this.sizes.has(original) ||
      bytes !== this.bytes ||
      sha256 !== this.digest.copy().digest('hex')
    )
      throw Error('source')
    this.sizes.set(original, this.bytes)
    this.server.listen(0, '127.0.0.1')
    await once(this.server, 'listening')
    const addr = this.server.address()
    if (!addr || typeof addr === 'string') throw Error('storage')
    return { base: 'http://127.0.0.1:' + addr.port + this.path, head: this.head, sha256, bytes }
  }
  verify() {
    if (this.failed || this.sealed) throw Error('storage')
  }
  private async read(file: string, index: number, size: number) {
    const name = this.prefix + file + '/' + index
    if (this.sealed || !this.keys.has(name)) throw Error('storage')
    const known = this.cache.get(name)
    this.cache.delete(name)
    const value =
      known ??
      this.store.get(name).then((block) => {
        if (block.length !== Math.min(MOVIE_PART, size - index * MOVIE_PART) + 28) throw Error('storage')
        const decipher = createDecipheriv('aes-256-gcm', this.key, block.subarray(0, 12))
        decipher.setAuthTag(block.subarray(12, 28))
        decipher.setAAD(Buffer.from(name))
        const data = decipher.update(block.subarray(28))
        decipher.final()
        return data
      })
    this.cache.set(name, value)
    if (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value!)
    return value
  }
  private async writePart(file: string, req: IncomingMessage) {
    this.sizes.set(file, 0)
    let size = 0,
      filled = 0
    const buf = Buffer.allocUnsafe(MOVIE_PART)
    for await (const chunk of req) {
      this.parts += chunk.length
      if (this.parts > MOVIE_OUTPUT) throw Error('movie-size')
      for (let i = 0; i < chunk.length;) {
        const n = chunk.copy(buf, filled, i)
        i += n
        filled += n
        if (filled === MOVIE_PART) {
          await this.write(file, size, buf)
          size += filled
          filled = 0
        }
      }
    }
    if (!req.complete || !(size + filled)) throw Error('storage')
    if (filled) await this.write(file, size, buf.subarray(0, filled))
    this.sizes.set(file, size + filled)
  }
  private async serve(req: IncomingMessage, res: ServerResponse) {
    const file = req.url?.startsWith(this.path) ? req.url.slice(this.path.length) : ''
    if (this.sealed || !file) return void res.writeHead(404).end()
    if (req.method === 'PUT') {
      const match = /^part(\d{1,4})\.mkv$/.exec(file)
      if (!match || Number(match[1]) >= MOVIE_CLIPS * 2) return void res.writeHead(404).end()
      if (this.sizes.has(file)) return void res.writeHead(409).end()
      await this.writePart(file, req)
      return void res.writeHead(201).end()
    }
    const size = this.sizes.get(file)
    if (!size || !['GET', 'HEAD'].includes(req.method ?? '')) return void res.writeHead(404).end()
    let at = 0,
      end = size
    const range = req.headers.range
    if (range !== undefined) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range)
      at = Number(match?.[1])
      if (match?.[2]) end = Math.min(size, Number(match[2]) + 1)
      if (!match || !(at < end))
        return void res.writeHead(416, { 'content-range': 'bytes */' + size }).end()
      res.setHeader('content-range', `bytes ${at}-${end - 1}/${size}`)
    }
    res.setHeader('accept-ranges', 'bytes')
    res.setHeader('content-length', end - at)
    res.setHeader('content-type', 'application/octet-stream')
    res.statusCode = range ? 206 : 200
    if (req.method !== 'HEAD') {
      // Seeking closes an earlier HTTP stream. Stop immediately without
      // interpreting the decoder's normal disconnect as a corrupt object.
      const stop = new AbortController()
      res.on('close', () => stop.abort())
      res.on('error', () => stop.abort())
      while (at < end && !res.destroyed) {
        const block = await this.read(file, Math.floor(at / MOVIE_PART), size)
        if (res.destroyed) break
        const data = block.subarray(at % MOVIE_PART, (at % MOVIE_PART) + end - at)
        at += data.length
        if (!res.write(data)) {
          try {
            await once(res, 'drain', { signal: stop.signal })
          } catch {
            break
          }
        }
      }
    }
    res.end()
  }

  close(): Promise<void> {
    if (!this.closing)
      this.closing = this.dispose().catch((err) => {
        this.closing = undefined
        throw err
      })
    return this.closing
  }
  private async dispose() {
    this.sealed = true
    if (this.server.listening) {
      this.server.close()
      this.server.closeAllConnections()
    }
    await Promise.allSettled(this.inflight)
    this.key.fill(0)
    this.cache.clear()
    await this.store.remove([...this.keys])
    this.keys.clear()
  }
}
