/** Optional LangSmith tracing. Off by default.
 * Enabled only in builds where the operator sets VITE_LANGSMITH_TRACING=true
 * and VITE_LANGSMITH_API_KEY (self-hosted/dev builds — never ship a key in
 * the public GitHub Pages build). Metadata only: model, language, duration,
 * word count, success/failure. Never audio, transcript text, or file names. */
const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}

export function tracingEnabled(): boolean {
  return env.VITE_LANGSMITH_TRACING === 'true' && Boolean(env.VITE_LANGSMITH_API_KEY)
}

export async function traceRun(
  name: string,
  inputs: Record<string, unknown>,
  outputs: Record<string, unknown>,
  startTime: Date,
  error?: unknown,
): Promise<boolean> {
  if (!tracingEnabled()) return false
  try {
    const res = await fetch('https://api.smith.langchain.com/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': env.VITE_LANGSMITH_API_KEY! },
      body: JSON.stringify({
        id: crypto.randomUUID(),
        name,
        run_type: 'chain',
        inputs,
        outputs,
        start_time: startTime.toISOString(),
        end_time: new Date().toISOString(),
        session_name: env.VITE_LANGSMITH_PROJECT || 'wordcut',
        ...(error ? { error: error instanceof Error ? error.message : String(error) } : {}),
      }),
    })
    return res.ok
  } catch {
    return false // tracing must never break transcription
  }
}
