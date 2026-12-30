import { fromBase64, toBase64 } from '../src/cloudProtocol'
import { movieCommand, movieProof, MOVIE_JSON, MOVIE_PART } from '../src/movieProtocol'

const headers = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}
const fail = (status: number) => Response.json({}, { headers, status })
function config(raw?: string) {
  if (!raw) throw Error()
  const { host, key } = JSON.parse(raw)
  if (
    typeof host !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.up\.railway\.app$/.test(host) ||
    typeof key !== 'string' ||
    !key
  )
    throw Error()
  return { host, key }
}
export function movieEnabled(raw?: string) {
  try {
    config(raw)
    return true
  } catch {
    return false
  }
}

// Clients never learn the signing key, supply a URL, or speak directly to
// the renderer. Stream one part over HTTPS, discarding all inbound credentials.
export async function proxyMovie(req: Request, raw?: string, send: typeof fetch = fetch) {
  let cmd
  try {
    cmd = movieCommand(req.headers)
  } catch {
    return fail(400)
  }
  const { action, id, offset } = cmd
  const maximum = action === 'push' ? MOVIE_PART : action === 'create' ? MOVIE_JSON : 0
  const len = req.headers.get('content-length')
  if ((maximum && !req.body) || (!maximum && req.body && len !== '0')) return fail(400)
  if (len && Number(len) > maximum) return fail(413)
  const stamp = Date.now() + '.' + crypto.randomUUID()
  let authorization, host
  try {
    const settings = config(raw)
    host = settings.host
    const privateKey = await crypto.subtle.importKey(
      'pkcs8',
      fromBase64(settings.key),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    )
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      new TextEncoder().encode(movieProof(cmd, stamp)),
    )
    authorization = 'WordCut ' + stamp + '.' + toBase64(new Uint8Array(signature))
  } catch {
    return fail(503)
  }
  try {
    const res = await send('https://' + host + '/job', {
      method: 'POST',
      // Workers reject the error mode at this compatibility date. Reject 3xx
      // below without sending the signature or upload to a second origin.
      redirect: 'manual',
      headers: {
        authorization,
        'x-wordcut-action': action,
        'x-wordcut-id': id,
        'x-wordcut-offset': String(offset),
        'content-type': 'application/octet-stream',
      },
      ...(maximum ? { body: req.body, duplex: 'half' } : {}),
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return fail([400, 404, 409, 413, 415, 422, 429, 503, 507].includes(res.status) ? res.status : 502)
    }
    const type = action === 'read' ? 'application/octet-stream' : 'application/json'
    if (res.status !== 200 || res.headers.get('content-type')?.split(';')[0] !== type) {
      await res.body?.cancel().catch(() => {})
      return fail(502)
    }
    return new Response(res.body, { headers: { ...headers, 'content-type': type } })
  } catch {
    return fail(502)
  }
}
