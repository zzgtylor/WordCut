import { feedbackNote, type Feedback } from '../../src/feedback'
import { version } from '../../package.json'

type Counter = { prepare(sql: string): { bind(...values: string[]): { run(): Promise<unknown> } } }

async function read(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return
  const data = new Uint8Array(256)
  let at = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (value.length + at > data.length) {
      await reader.cancel()
      return
    }
    data.set(value, at)
    at += value.length
  }
  const value = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(data.subarray(0, at)))
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 4) return
  for (const key of ['task', 'result', 'device', 'length'])
    if (!Object.hasOwn(value, key) || typeof value[key] !== 'string') return
  return feedbackNote(value, 'en') ? (value as Feedback) : undefined
}

// D1 has a single, finite key space. No request bodies, file or user IDs,
// transcripts, client timestamps or referrers are written to the database.
export async function onRequest({ request, env }: { request: Request; env: { FEEDBACK?: Counter } }) {
  const reply = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
  if (request.method === 'HEAD') {
    if (!env.FEEDBACK) return reply(503)
    try {
      await env.FEEDBACK.prepare(
        'SELECT task,result,device,duration,votes FROM feedback WHERE version=? LIMIT 0',
      )
        .bind(version)
        .run()
      return reply(204)
    } catch {
      return reply(503)
    }
  }
  if (request.method !== 'POST') return reply(405)
  const url = new URL(request.url)
  if (request.headers.get('origin') !== url.origin) return reply(403)
  if (url.search || request.headers.get('content-type') !== 'application/json') return reply(400)
  const value = await read(request).catch(() => undefined)
  if (!value) return reply(400)
  if (!env.FEEDBACK) return reply(503)
  try {
    await env.FEEDBACK.prepare(
      'INSERT INTO feedback (version,task,result,device,duration,votes) VALUES (?,?,?,?,?,1) ON CONFLICT(version,task,result,device,duration) DO UPDATE SET votes=votes+1',
    )
      .bind(version, value.task, value.result, value.device, value.length)
      .run()
    return reply(204)
  } catch {
    return reply(503)
  }
}
