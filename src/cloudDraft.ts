import { DRAFT_LIMIT, DRAFT_PART, decodeKey, parseTicket, partSize, urlBytes } from './draftProtocol'

const endpoint = '/api/cloud/drafts'
export type DraftFetch = (path: string, init: RequestInit) => Promise<Response>
type Progress = (fraction: number) => void
const toKey = (bytes: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
const props = (ticket: string, index: number, iv: Uint8Array<ArrayBuffer>) => ({
  name: 'AES-GCM',
  iv,
  tagLength: 128,
  additionalData: new TextEncoder().encode(ticket + '/' + index),
})

export function details(code: string) {
  const parts = code.trim().split('.')
  if (code.length > 250 || parts.length !== 6 || parts.shift() !== 'WC1') throw Error('code')
  const bytes = decodeKey(parts.pop()!)
  const ticket = parts.join('.')
  const { size, expires, parts: n } = parseTicket(ticket)
  return { size, expires, parts: n, ticket, bytes }
}

/** Reading this small, private file is local. The user chooses when to fetch its ciphertext. */
export async function readRecoveryFile(file: File) {
  if (!file.size || file.size > 320) throw Error('code-file')
  try {
    const code = (await file.text()).trim()
    details(code)
    return code
  } catch {
    throw Error('code-file')
  }
}

// Only retry an interrupted read. Writes use a read-back to resolve a lost
// acknowledgement without consuming another KV write or replacing the part.
async function call(
  send: DraftFetch,
  method: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  body?: ArrayBuffer,
) {
  signal.throwIfAborted()
  const timeout = AbortSignal.timeout(method === 'PUT' || method === 'GET' ? 120000 : 15000)
  const bound = typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal
  let reply: Response
  try {
    reply = await send(endpoint, {
      headers,
      method,
      signal: bound,
      body,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
    })
  } catch {
    signal.throwIfAborted()
    throw Error('network')
  }
  if (reply.status === 401) throw Error('locked')
  if (reply.status === 410) throw Error(method === 'PUT' ? 'upload-timeout' : 'expired')
  if (reply.status === 403) throw Error('code')
  if (reply.status === 404) throw Error('missing')
  if (reply.status === 502 || reply.status === 504) throw Error('network')
  if (!reply.ok) throw Error('storage')
  return reply
}

function interrupted(e: unknown) {
  return (
    e instanceof TypeError ||
    e instanceof SyntaxError ||
    (e instanceof Error && (e.message === 'network' || e.name === 'TimeoutError'))
  )
}
async function readPart(send: DraftFetch, headers: Record<string, string>, signal: AbortSignal) {
  const receive = async () => {
    const reply = await call(send, 'GET', headers, signal)
    const data = await reply.arrayBuffer()
    signal.throwIfAborted()
    return data
  }
  try {
    return await receive()
  } catch (error) {
    signal.throwIfAborted()
    if (!interrupted(error)) throw error
    await new Promise<void>((done) => {
      const id = setTimeout(finish, 400)
      function finish() {
        clearTimeout(id)
        signal.removeEventListener('abort', finish)
        done()
      }
      signal.addEventListener('abort', finish, { once: true })
    })
    signal.throwIfAborted()
    return receive()
  }
}
async function writePart(
  send: DraftFetch,
  headers: Record<string, string>,
  signal: AbortSignal,
  bytes: Uint8Array<ArrayBuffer>,
) {
  try {
    const result = await call(send, 'PUT', headers, signal, bytes.buffer)
    if (!(await result.json()).saved) throw Error('storage')
  } catch (error) {
    signal.throwIfAborted()
    if (!interrupted(error)) throw error
    try {
      const stored = new Uint8Array(await readPart(send, headers, signal))
      if (stored.length === bytes.length && stored.every((b, i) => b === bytes[i])) return
    } catch {
      signal.throwIfAborted()
    }
    throw Error('network')
  }
}
export async function deleteDraft(code: string, signal: AbortSignal, send: DraftFetch = fetch) {
  const { ticket } = details(code)
  const result = await call(send, 'DELETE', { 'X-WordCut-Draft': ticket }, signal)
  if (!(await result.json()).deleted) throw Error('storage')
}

// One fresh key per save. Neither the code nor the key is persisted in storage,
// placed in a URL, or sent to a server. Limits keep mobile peak memory bounded.
export async function saveDraft(
  project: Blob,
  signal: AbortSignal,
  progress: Progress,
  send: DraftFetch = fetch,
) {
  if (!project.size || project.size > DRAFT_LIMIT) throw Error('limit')
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const key = await toKey(bytes)
  const start = await call(send, 'POST', { 'X-WordCut-Size': String(project.size) }, signal)
  const { ticket } = await start.json()
  if (typeof ticket !== 'string') throw Error('storage')
  const { size, parts, expires } = parseTicket(ticket)
  if (project.size !== size) throw Error('storage')
  const code = 'WC1.' + ticket + '.' + urlBytes(bytes)
  try {
    for (let i = 0; i < parts; i++) {
      signal.throwIfAborted()
      const data = await project.slice(i * DRAFT_PART, (i + 1) * DRAFT_PART).arrayBuffer()
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const encrypted = await crypto.subtle.encrypt(props(ticket, i, iv), key, data)
      const out = new Uint8Array(12 + encrypted.byteLength)
      out.set(iv)
      out.set(new Uint8Array(encrypted), 12)
      await writePart(send, { 'X-WordCut-Draft': ticket, 'X-WordCut-Part': String(i) }, signal, out)
      signal.throwIfAborted()
      progress((i + 1) / parts)
    }
    signal.throwIfAborted()
    return { code, expires, size }
  } catch (error) {
    // A best-effort cleanup is independent of the cancelled upload. Every
    // successful part has a fixed KV expiration even if connectivity is lost.
    try {
      await deleteDraft(code, AbortSignal.timeout(8000), send)
    } catch {
      /* expires automatically */
    }
    throw error
  }
}

export async function readDraft(
  code: string,
  signal: AbortSignal,
  progress: Progress,
  send: DraftFetch = fetch,
) {
  const { ticket, bytes, parts, size } = details(code)
  const key = await toKey(bytes)
  const out: Blob[] = []
  for (let i = 0; i < parts; i++) {
    const chunk = await readPart(send, { 'X-WordCut-Draft': ticket, 'X-WordCut-Part': String(i) }, signal)
    if (chunk.byteLength !== partSize(size, i)) throw Error('damaged')
    const iv = new Uint8Array(chunk, 0, 12)
    signal.throwIfAborted()
    try {
      const original = await crypto.subtle.decrypt(props(ticket, i, iv), key, new Uint8Array(chunk, 12))
      out.push(new Blob([original]))
    } catch {
      throw Error('damaged')
    }
    progress((i + 1) / parts)
  }
  signal.throwIfAborted()
  return new File(out, 'WordCut.zip', { type: 'application/zip' })
}
