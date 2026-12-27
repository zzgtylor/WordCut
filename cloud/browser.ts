/** The client never speaks CDP. Only the fixed engine page and its named operations are reachable. */
export type BrowserBinding = {
  fetch: (input: string, init?: RequestInit) => Promise<Response & { webSocket?: Socket }>
}
export type Socket = WebSocket & { accept: () => void }
type Reply = {
  id?: number
  result?: Record<string, unknown>
  error?: unknown
  method?: string
  sessionId?: string
  params?: { name?: string; loaderId?: string }
}
type Operation = 'init' | 'write' | 'prepare' | 'samples' | 'align' | 'finish' | 'read'
const api = 'https://browser-run.invalid/v1'
export type Allowance = {
  state: 'available' | 'occupied' | 'cooldown' | 'budget' | 'unknown'
  remaining: number | null
  reserve: number
}

export function quota(value: unknown, reserve: number): Allowance {
  const v = value as {
    usedBrowserTimeSeconds?: number
    activeSessions?: unknown[]
    allowedBrowserAcquisitions?: number
  }
  const used = v?.usedBrowserTimeSeconds
  const allowed = v?.allowedBrowserAcquisitions
  if (
    typeof used !== 'number' ||
    !Number.isFinite(used) ||
    used < 0 ||
    !Array.isArray(v?.activeSessions) ||
    typeof allowed !== 'number' ||
    !Number.isSafeInteger(allowed) ||
    allowed < 0
  )
    return { state: 'unknown', remaining: null, reserve }
  const remaining = Math.max(0, Math.floor(600 - used))
  const state =
    remaining < reserve
      ? 'budget'
      : v.activeSessions.length
        ? 'occupied'
        : !allowed
          ? 'cooldown'
          : 'available'
  return { state, remaining, reserve }
}
export function checkQuota(value: unknown, reserve: number) {
  const info = quota(value, reserve)
  if (info.state !== 'available') throw Error(info.state === 'budget' ? 'budget' : 'busy')
}
export async function currentQuota(binding: BrowserBinding, reserve: number) {
  try {
    const response = await binding.fetch(api + '/limits')
    if (response.ok) return quota(await response.json(), reserve)
  } catch {
    /* Fail closed when reporting is unavailable. */
  }
  return quota(null, reserve)
}
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((ok, fail) => {
    signal.throwIfAborted()
    const cancel = () => {
      clearTimeout(id)
      fail(signal.reason)
    }
    const id = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      ok()
    }, ms)
    signal.addEventListener('abort', cancel, { once: true })
  })

// A free account can start only one browser every 20 s. Do not submit or retry
// a billable operation in this loop. The user can still cancel before any upload.
export async function waitForSlot(
  binding: BrowserBinding,
  reserve: number,
  signal: AbortSignal,
  waiting: (seconds: number) => void,
  delay = pause,
) {
  for (let seconds = 22; seconds >= 0; seconds -= 2) {
    signal.throwIfAborted()
    const info = await currentQuota(binding, reserve)
    signal.throwIfAborted()
    if (info.state === 'available') return
    if (info.state === 'budget') throw Error('budget')
    if (info.state === 'unknown' || seconds === 0) throw Error('busy')
    waiting(seconds)
    await delay(2000, signal)
  }
  throw Error('busy')
}
export class RenderSession {
  private ws?: Socket
  private id = 0
  private sid?: string
  private stopped = false
  private abort = new AbortController()
  private closing?: Promise<void>
  private object?: string
  private replies = new Map<
    number,
    { ok: (value: Record<string, unknown>) => void; fail: (error: Error) => void }
  >()
  private ready?: () => void
  private loaded = new Set<string>()
  private wanted?: string

  constructor(private binding: BrowserBinding) {}
  private send(method: string, params: object = {}, sessionId?: string) {
    const socket = this.ws
    const id = ++this.id
    return new Promise<Record<string, unknown>>((ok, fail) => {
      if (!socket || this.stopped) return fail(Error('closed'))
      this.replies.set(id, { ok, fail })
      socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
  }
  async open(origin: string, reserve: number, waiting: (seconds: number) => void = () => {}) {
    await waitForSlot(this.binding, reserve, this.abort.signal, waiting)
    if (this.stopped) throw Error('closed')
    const r = await this.binding.fetch(api + '/devtools/browser', { method: 'POST' })
    if (!r.ok) throw Error('busy')
    const { sessionId } = (await r.json()) as { sessionId: string }
    const { webSocket: ws } = await this.binding.fetch(api + '/devtools/browser/' + sessionId, {
      headers: { Upgrade: 'websocket' },
    })
    if (!ws) throw Error('busy')
    this.ws = ws
    ws.binaryType = 'arraybuffer'
    ws.accept()
    if (this.stopped) {
      this.close()
      throw Error('closed')
    }
    ws.addEventListener('close', () => this.close())
    ws.addEventListener('error', () => this.close())
    ws.addEventListener('message', (e) => {
      if (typeof e.data !== 'string') return this.close()
      let value: Reply
      try {
        value = JSON.parse(e.data)
      } catch {
        return this.close()
      }
      if (!value || typeof value !== 'object') return this.close()
      if (
        value.method === 'Page.lifecycleEvent' &&
        value.sessionId === this.sid &&
        value.params?.name === 'load' &&
        value.params.loaderId
      ) {
        this.loaded.add(value.params.loaderId)
        if (value.params.loaderId === this.wanted) this.ready?.()
      }
      if (!value.id) return
      const pending = this.replies.get(value.id)
      this.replies.delete(value.id)
      if (value.error) pending?.fail(Error('browser'))
      else pending?.ok(value.result ?? {})
    })
    const target = await this.send('Target.createTarget', { url: 'about:blank' })
    const session = await this.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
    this.sid = session.sessionId as string
    await this.send('Page.enable', {}, this.sid)
    await this.send('Page.setLifecycleEventsEnabled', { enabled: true }, this.sid)
    const nav = await this.send('Page.navigate', { url: origin + '/render' }, this.sid)
    if (nav.errorText || typeof nav.loaderId !== 'string' || this.stopped) throw Error('browser')
    this.wanted = nav.loaderId
    if (!this.loaded.has(this.wanted))
      await new Promise<void>((ok, fail) => {
        const timeout = setTimeout(() => fail(Error('browser')), 15000)
        this.ready = () => {
          clearTimeout(timeout)
          ok()
        }
      })
    this.ready = undefined
    const ref = await this.send('Runtime.evaluate', { expression: 'globalThis.wordcutRender' }, this.sid)
    this.object = (ref.result as { objectId?: string })?.objectId
    if (!this.object) throw Error('browser')
  }
  async invoke<T>(method: Operation, data?: unknown): Promise<T> {
    // Arguments are protocol values, never interpolated into JavaScript.
    const reply = await this.send(
      'Runtime.callFunctionOn',
      {
        objectId: this.object,
        functionDeclaration: 'function (name, data) { return this[name](data) }',
        arguments: [{ value: method }, { value: data ?? null }],
        awaitPromise: true,
        returnByValue: true,
      },
      this.sid,
    )
    if (reply.exceptionDetails) throw Error('render')
    const value = (reply.result as { value: { data: T; error?: string } })?.value
    if (!value || value.error) throw Error(value?.error || 'render')
    return value.data
  }
  close(): void | Promise<void> {
    if (this.closing) return this.closing
    this.stopped = true
    this.abort.abort()
    this.ready?.()
    for (const r of this.replies.values()) r.fail(Error('closed'))
    this.replies.clear()
    const ws = this.ws
    this.ws = undefined
    if (!ws) return this.closing
    // A new request may follow immediately. Give the remote a bounded chance to
    // acknowledge Browser.close before tearing down its control channel.
    const id = ++this.id
    this.closing = new Promise<void>((ok) => {
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        this.replies.delete(id)
        try {
          ws.close(1000, 'done')
        } catch {
          /* already disconnected */
        }
        ok()
      }
      const timer = setTimeout(finish, 1000)
      ws.addEventListener('close', finish, { once: true })
      ws.addEventListener('error', finish, { once: true })
      this.replies.set(id, { ok: finish, fail: finish })
      try {
        ws.send(JSON.stringify({ id, method: 'Browser.close' }))
      } catch {
        finish()
      }
    })
    return this.closing
  }
}
