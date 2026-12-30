import {
  toBase64,
  fromBase64,
  jobRequest,
  parseAsr,
  BLOCK,
  JOB_SECONDS,
  MAX_OUTPUT,
  type JobRequest,
} from '../src/cloudProtocol'
import { RenderSession, type BrowserBinding, type Socket } from './browser'
declare const WebSocketPair: new () => { 0: WebSocket; 1: Socket }
export type CloudBindings = {
  BROWSER: BrowserBinding
  AI: { run: (name: string, input: object) => Promise<unknown> }
}

export function startSession(env: CloudBindings, origin: string) {
  const { 0: client, 1: socket } = new WebSocketPair()
  socket.binaryType = 'arraybuffer'
  socket.accept()
  new Transfer(socket, new RenderSession(env.BROWSER), env.AI, origin)
  return new Response(null, { status: 101, webSocket: client } as ResponseInit)
}

const failures = new Set([
  'busy',
  'budget',
  'limit',
  'browser',
  'duration',
  'asr',
  'timing',
  'render',
  'source',
  'media',
  'empty',
  'codec',
  'protocol',
])
type Remote = Pick<RenderSession, 'open' | 'invoke' | 'close'>
export class Transfer {
  private task?: JobRequest
  private remaining = 0
  private output = 0
  private phase: 'start' | 'upload' | 'download' | 'closed' = 'start'
  private receiving = false
  private stopped = false
  private releasing?: Promise<void> | null
  private release() {
    if (this.releasing !== undefined) return this.releasing
    try {
      this.releasing = this.remote.close() ?? null
    } catch {
      this.releasing = Promise.reject(Error('render'))
    }
    return this.releasing
  }
  private timeout: ReturnType<typeof setTimeout>
  constructor(
    private ws: Socket,
    private remote: Remote,
    private ai: CloudBindings['AI'],
    private origin: string,
  ) {
    this.timeout = setTimeout(() => this.stop('timeout'), (JOB_SECONDS + 25) * 1000)
    ws.addEventListener('message', (e) => void this.receive(e.data))
    ws.addEventListener('close', () => this.stop())
    ws.addEventListener('error', () => this.stop())
  }
  private send(value: object) {
    if (this.phase !== 'closed') this.ws.send(JSON.stringify(value))
  }
  private async stop(error?: string) {
    if (this.phase === 'closed') return
    this.stopped = true
    clearTimeout(this.timeout)
    try {
      if (error) this.send({ kind: 'error', code: error })
    } catch {
      /* connection lost */
    }
    this.phase = 'closed'
    try {
      const closing = this.release()
      if (closing) await closing
    } catch {}
    try {
      this.ws.close(1000, 'done')
    } catch {
      /* connection lost */
    }
  }
  async receive(msg: unknown) {
    if (this.phase === 'closed') return
    if (msg === 'cancel') return this.stop()
    if (this.receiving) return this.stop('protocol')
    this.receiving = true
    try {
      if (this.phase === 'start') {
        if (typeof msg !== 'string' || msg.length > 2048) throw Error('protocol')
        this.task = jobRequest(JSON.parse(msg))
        this.remaining = this.task.files.reduce((n, f) => n + f.bytes, 0)
        await this.remote.open(
          this.origin,
          JOB_SECONDS + 5,
          (seconds) => this.send({ kind: 'waiting', seconds }),
          () => {
            // Resource allocation and page startup count against today's allowance.
            if (this.stopped) throw Error('closed')
            clearTimeout(this.timeout)
            this.timeout = setTimeout(() => this.stop('timeout'), JOB_SECONDS * 1000)
          },
        )
        if (this.stopped) return
        await this.remote.invoke('init', this.task)
        if (this.stopped) return
        this.phase = 'upload'
        this.send({ kind: 'ready' })
      } else if (this.phase === 'upload' && (msg instanceof ArrayBuffer || msg instanceof Blob)) {
        const length = msg instanceof Blob ? msg.size : msg.byteLength
        if (!length || length > Math.min(this.remaining, BLOCK)) throw Error('limit')
        const bytes = new Uint8Array(msg instanceof Blob ? await msg.arrayBuffer() : msg)
        if (this.stopped) return
        this.remaining -= length
        await this.remote.invoke('write', toBase64(bytes))
        this.send({ kind: 'ack' })
      } else if (this.phase === 'upload' && msg === 'finish' && !this.remaining && this.task) {
        await this.process(this.task)
      } else if (this.phase === 'download' && msg === 'read' && this.output > 0) {
        const block = await this.remote.invoke<string>('read')
        if (typeof block !== 'string' || !block || block.length > Math.ceil(BLOCK / 3) * 4)
          throw Error('render')
        if (this.stopped) return
        const bytes = fromBase64(block)
        this.output -= bytes.byteLength
        if (this.output < 0 || !bytes.byteLength || bytes.byteLength > BLOCK) throw Error('render')
        this.ws.send(bytes)
        if (!this.output) {
          await this.release()
          this.send({ kind: 'done' })
          await this.stop()
        }
      } else throw Error('protocol')
    } catch (e) {
      const why = e instanceof Error ? e.message : ''
      await this.stop(failures.has(why) ? why : 'render')
    } finally {
      this.receiving = false
    }
  }
  private async process(task: JobRequest) {
    this.send({ kind: 'processing' })
    const count = await this.remote.invoke<number>('prepare')
    if (task.task === 'transcribe') {
      if (!Number.isSafeInteger(count) || count < 1 || count > 16) throw Error('duration')
      for (let i = 0; i < count; i++) {
        if (this.phase === 'closed') return
        const audio = await this.remote.invoke<string>('samples', i)
        if (!audio || audio.length > 1400000) throw Error('media')
        if (this.stopped) return
        const response = await this.ai
          .run('@cf/openai/whisper-large-v3-turbo', {
            task: 'transcribe',
            audio,
            ...(task.lang !== 'auto' ? { language: task.lang } : {}),
          })
          .catch(() => {
            throw Error('asr')
          })
        if (this.stopped) return
        await this.remote.invoke('align', { i, chunks: parseAsr(response) })
        this.send({ kind: 'progress', fraction: (i + 1) / count })
      }
      const transcript = await this.remote.invoke('finish')
      await this.release()
      this.send({ kind: 'transcript', transcript })
      await this.stop()
    } else {
      this.output = await this.remote.invoke<number>('finish')
      if (!Number.isSafeInteger(this.output) || this.output < 1 || this.output > MAX_OUTPUT)
        throw Error('limit')
      if (this.stopped) return
      this.phase = 'download'
      this.send({ kind: 'output', size: this.output })
    }
  }
}
