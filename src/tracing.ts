import type { LocalModel } from './localModel'
// Only the local dev server can opt in. The browser never sees a LangSmith credential.
declare const __WORDCUT_LOCAL_METRICS__: boolean

type Inputs = { model: LocalModel; language: 'auto' | 'zh' | 'en'; duration_s: number }

export async function traceRun(
  inputs: Inputs,
  status: 'ok' | 'error' | 'cancelled',
  elapsedMs: number,
  wordCount?: number,
): Promise<boolean> {
  // Inline the compile-time check so production removes the request entirely.
  if (typeof __WORDCUT_LOCAL_METRICS__ === 'undefined' || __WORDCUT_LOCAL_METRICS__ !== true) return false
  try {
    const page = globalThis.location
    if (page?.protocol !== 'http:') return false
    if (!['localhost', '127.0.0.1', '[::1]'].includes(page.hostname)) return false
    const { model, language, duration_s } = inputs
    const res = await fetch('/__wordcut/metrics', {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      // 'no-referrer' can turn the POST's required Origin into null.
      referrerPolicy: 'origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        language,
        duration_s,
        status,
        elapsed_ms: elapsedMs,
        word_count: wordCount,
      }),
      signal: AbortSignal.timeout(4000),
    })
    return res.status === 204
  } catch {
    return false
  }
}
