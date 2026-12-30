import { movieEnabled, proxyMovie } from './movieProxy'
import { transcribe } from './speech'
import { draftEndpoint, type DraftSpace } from './store'
import { currentQuota } from './browser'
import { JOB_SECONDS } from '../src/cloudProtocol'
import { startSession, type CloudBindings } from './session'

const lifetime = 7 * 86400
const cookieName = '__Host-wc_session'
const encoder = new TextEncoder()
const response = (value: object, status = 200, headers: Record<string, string> = {}) =>
  Response.json(value, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers,
    },
  })
function setCookie(value: string, seconds: number) {
  return {
    'Set-Cookie':
      cookieName + '=' + value + '; Max-Age=' + seconds + '; Path=/; Secure; HttpOnly; SameSite=Strict',
  }
}
async function mac(key: string, data: string) {
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return new Uint8Array(await crypto.subtle.sign('HMAC', material, encoder.encode(data)))
}
async function equal(a: string, b: string) {
  if (a.length !== b.length) return false
  const actual = await crypto.subtle.digest('SHA-256', encoder.encode(a))
  const expected = await crypto.subtle.digest('SHA-256', encoder.encode(b))
  let diff = 0
  const x = new Uint8Array(actual),
    y = new Uint8Array(expected)
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}
async function sessionValue(key: string, origin: string, until: number) {
  const sig = await mac(key, 'wordcut/v1 ' + origin + ' ' + until)
  return until + '.' + Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('')
}

export type Bindings = Partial<CloudBindings> & {
  WORDCUT_ACCESS?: string
  WORDCUT_LONG?: string
  DRAFTS?: DraftSpace
  ASSETS?: { fetch: (r: Request) => Promise<Response> }
}
export async function cloudGateway(req: Request, env: Bindings) {
  const { pathname, origin } = new URL(req.url)
  const action = pathname.slice('/api/cloud/'.length)
  if (
    pathname !== '/api/cloud/' + action ||
    !['health', 'unlock', 'lock', 'session', 'run', 'quota', 'connect', 'drafts', 'speech', 'movie'].includes(action)
  )
    return response({}, 404)
  const key = env.WORDCUT_ACCESS
  const configured = !!key && key.length >= 32
  const ready = configured && !!env.BROWSER && !!env.AI
  if (action === 'health') return response({ studio: true, ready })
  if (!key || !configured) return response({}, 503)
  if (['unlock', 'lock', 'run', 'speech', 'movie'].includes(action)) {
    if (req.headers.get('origin') !== origin) return response({}, 403)
    if (action !== 'run' && req.method !== 'POST') return response({}, 405)
  }
  if (action === 'lock') return response({ ok: true }, 200, setCookie('', 0))
  const now = Math.floor(Date.now() / 1000)
  if (action === 'connect') {
    // A private local launcher posts to this exact URL. Never place a credential in
    // a query, link, cookie readable by JS, browser history or the redirect target.
    if (
      req.method !== 'POST' ||
      req.headers.get('origin') !== 'null' ||
      req.headers.get('sec-fetch-mode') !== 'navigate' ||
      req.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded'
    )
      return response({}, 403)
    if (!req.body || Number(req.headers.get('content-length')) > 1024) return response({}, 413)
    const reader = req.body.getReader()
    const bytes = new Uint8Array(1024)
    let offset = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        if (offset + value.length > bytes.length) {
          await reader.cancel()
          return response({}, 413)
        }
        bytes.set(value, offset)
        offset += value.length
      }
    } finally {
      reader.releaseLock()
    }
    const code = new URLSearchParams(new TextDecoder().decode(bytes.subarray(0, offset))).get('code') ?? ''
    if (!(await equal(code, key))) return response({}, 401)
    return response({}, 303, {
      Location: '/',
      ...setCookie(await sessionValue(key, origin, now + lifetime), lifetime),
    })
  }
  if (action === 'drafts') {
    if (req.method === 'GET') return draftEndpoint(req, env.DRAFTS, key, origin)
    if (req.headers.get('origin') !== origin) return response({}, 403)
  }
  if (action === 'unlock') {
    if (!(await equal(req.headers.get('authorization') ?? '', 'Bearer ' + key))) return response({}, 401)
    return response({ ok: true }, 200, setCookie(await sessionValue(key, origin, now + lifetime), lifetime))
  }
  const ticket =
    req.headers
      .get('cookie')
      ?.split(/;\s*/)
      .find((c) => c.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1) ?? ''
  const until = Number(ticket.split('.')[0])
  if (
    !Number.isSafeInteger(until) ||
    until <= now ||
    until > now + lifetime ||
    !(await equal(ticket, await sessionValue(key, origin, until)))
  )
    return response({}, 401)
  if (action === 'drafts') return draftEndpoint(req, env.DRAFTS, key, origin)
  if (action === 'movie') return proxyMovie(req, env.WORDCUT_LONG)
  if (action === 'speech') return transcribe(req, env.AI, response)
  if (action === 'quota') {
    if (req.method !== 'GET') return response({}, 405)
    if (!env.BROWSER) return response({}, 503)
    return response(await currentQuota(env.BROWSER, JOB_SECONDS + 5))
  }
  if (action === 'session')
    return response({
      ok: true, ready, drafts: !!env.DRAFTS,
      ...(movieEnabled(env.WORDCUT_LONG) ? { longRender: true } : {}),
    })
  if (req.method !== 'GET' || req.headers.get('upgrade')?.toLowerCase() !== 'websocket')
    return response({}, 426)
  if (!env.BROWSER || !env.AI) return response({}, 503)
  return startSession({ BROWSER: env.BROWSER, AI: env.AI }, origin)
}

declare const __WORDCUT_REMOTE_FILES__: Record<string, number>
export default {
  async fetch(req: Request, env: Bindings) {
    const url = new URL(req.url)
    if (url.pathname.startsWith('/api/cloud/')) return cloudGateway(req, env)
    if (url.pathname.startsWith('/api/')) return response({}, 404)
    if (url.pathname.startsWith('/models/') || url.pathname.startsWith('/ort/')) {
      const path = url.pathname
      const files = typeof __WORDCUT_REMOTE_FILES__ !== 'undefined' ? __WORDCUT_REMOTE_FILES__ : {}
      if (!Object.hasOwn(files, path) || !['GET', 'HEAD'].includes(req.method)) return response({}, 404)
      // Never forward credentials, query strings or request headers, including the session cookie.
      const asset = await fetch('https://wordcut-studio-an7.pages.dev' + path, {
        method: req.method,
        redirect: 'manual',
      })
      if (!asset.ok || asset.headers.get('content-type')?.includes('text/html')) return response({}, 502)
      const headers = new Headers({
        'Cache-Control': 'public,max-age=31536000,immutable',
        'X-Content-Type-Options': 'nosniff',
      })
      headers.set('content-type', asset.headers.get('content-type') ?? 'application/octet-stream')
      return new Response(asset.body, { headers })
    }
    return env.ASSETS?.fetch(req) ?? response({}, 404)
  },
}
