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

async function call(
  send: DraftFetch,
  method: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  body?: ArrayBuffer,
) {
  signal.throwIfAborted()
  const reply = await send(endpoint, {
    headers,
    method,
    signal,
    body,
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
  })
  if (reply.status === 401) throw Error('locked')
  if (reply.status === 410) throw Error('expired')
  if (reply.status === 403) throw Error('code')
  if (reply.status === 404) throw Error('missing')
  if (!reply.ok) throw Error('storage')
  return reply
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
      const written = await call(
        send,
        'PUT',
        { 'X-WordCut-Draft': ticket, 'X-WordCut-Part': String(i) },
        signal,
        out.buffer,
      )
      if (!(await written.json()).saved) throw Error('storage')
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
    const res = await call(send, 'GET', { 'X-WordCut-Draft': ticket, 'X-WordCut-Part': String(i) }, signal)
    const chunk = await res.arrayBuffer()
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
