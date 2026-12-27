import { fromBase64, toBase64 } from './cloudProtocol'

export const DRAFT_PART = 8 * 1024 * 1024
export const DRAFT_LIMIT = 64 * 1024 * 1024
export const LIFETIME = 86400
export const OVERHEAD = 12 + 16
export const urlBytes = (data: Uint8Array) =>
  toBase64(data).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
export const randomId = () => urlBytes(crypto.getRandomValues(new Uint8Array(16)))

export function decodeKey(raw: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) throw Error('code')
  const bytes = fromBase64(raw.replaceAll('-', '+').replaceAll('_', '/') + '=')
  if (urlBytes(bytes) !== raw || bytes.length !== 32) throw Error('code')
  return bytes
}
export function parseTicket(ticket: string) {
  if (!/^[a-z0-9]{6,8}\.[a-z0-9]{1,6}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/.test(ticket))
    throw Error('code')
  const [time, n, id, signature] = ticket.split('.')
  const expires = parseInt(time, 36)
  const size = parseInt(n, 36)
  if (!size || size > DRAFT_LIMIT || size.toString(36) !== n || expires.toString(36) !== time)
    throw Error('code')
  return {
    expires,
    size,
    id,
    signature,
    claims: time + '.' + n + '.' + id,
    parts: Math.ceil(size / DRAFT_PART),
  }
}
export function partSize(size: number, index: number) {
  return Math.min(DRAFT_PART, size - index * DRAFT_PART) + OVERHEAD
}
