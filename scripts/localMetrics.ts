import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Plugin } from 'vite'
import { z } from 'zod'

const metric = z.strictObject({
  model: z.enum(['tiny', 'base', 'sense']),
  language: z.enum(['auto', 'zh', 'en']),
  duration_s: z.int().min(0).max(604800),
  elapsed_ms: z.int().min(0).max(604800000),
  status: z.enum(['ok', 'error', 'cancelled']),
  word_count: z.int().min(0).max(10000000).optional(),
})
const endpoints = new Map([
  ['us', 'https://api.smith.langchain.com/runs'],
  ['eu', 'https://eu.api.smith.langchain.com/runs'],
  ['apac', 'https://apac.api.smith.langchain.com/runs'],
  ['aws', 'https://aws.api.smith.langchain.com/runs'],
])

function sameMachine(req: IncomingMessage) {
  const { remoteAddress, localPort } = req.socket
  const { origin, host } = req.headers
  return (
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress ?? '') &&
    ['localhost', '127.0.0.1', '[::1]'].some((name) => host === `${name}:${localPort}`) &&
    origin === `http://${host}`
  )
}

// No client-chosen destinations, credentials, project names or free text.
export function localMetrics(env: Record<string, string | undefined> = process.env): Plugin {
  const key = env.WORDCUT_LANGSMITH_API_KEY?.trim()
  const endpoint = endpoints.get(env.WORDCUT_LANGSMITH_REGION ?? '')
  const workspace = env.WORDCUT_LANGSMITH_WORKSPACE_ID?.trim()
  const enabled = env.WORDCUT_LANGSMITH_TRACING === 'true' && !!key && !!endpoint
  return {
    name: 'wordcut-local-metrics',
    apply: (_, env) => env.command === 'serve' && !env.isPreview,
    config() {
      return { define: { __WORDCUT_LOCAL_METRICS__: enabled } }
    },
    configureServer(server) {
      if (!enabled || !endpoint || !key) return
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== '/__wordcut/metrics') return next()
        const finish = (code: number) => {
          res.writeHead(code).end()
        }
        if (!sameMachine(req)) return finish(403)
        if (req.method !== 'POST') return finish(405)
        if (req.headers['content-type'] !== 'application/json') return finish(415)
        try {
          let body = ''
          for await (const chunk of req) {
            if (body.length + chunk.length > 1024) return finish(413)
            body += chunk.toString('latin1')
          }
          const { model, language, duration_s, elapsed_ms, status, word_count } = metric.parse(
            JSON.parse(body),
          )
          const end = Date.now()
          const id = randomUUID()
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': key,
              ...(workspace ? { 'x-tenant-id': workspace } : {}),
            },
            redirect: 'error',
            signal: AbortSignal.timeout(3000),
            body: JSON.stringify({
              id,
              trace_id: id,
              name: 'wordcut.transcribe_local',
              run_type: 'chain',
              session_name: 'wordcut',
              start_time: new Date(end - elapsed_ms).toISOString(),
              end_time: new Date(end).toISOString(),
              inputs: { model, language, duration_s },
              outputs: { status, word_count },
              error: status === 'error' ? 'transcription_failed' : undefined,
            }),
          })
          await response.body?.cancel()
          finish(response.ok ? 204 : 502)
        } catch (e) {
          finish(e instanceof SyntaxError || e instanceof z.ZodError ? 400 : 502)
        }
      })
    },
  }
}
