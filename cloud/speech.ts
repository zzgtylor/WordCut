import { toBase64 } from '../src/cloudProtocol'
import { wavHeader } from '../src/wav'
import type { CloudBindings } from './session'

const max = 44 + 30 * 16000 * 2
export async function transcribe(
  req: Request,
  ai: CloudBindings['AI'] | undefined,
  reply: (value: object, status?: number) => Response,
) {
  if (!ai) return reply({}, 503)
  if (req.headers.get('content-type') !== 'audio/wav') return reply({}, 415)
  const language = req.headers.get('x-wordcut-language')
  if (!req.body || !language || !['auto', 'zh', 'en'].includes(language)) return reply({}, 400)
  if (Number(req.headers.get('content-length')) > max) return reply({}, 413)
  // Enforce the bound even on chunked requests, before allocating base64.
  const reader = req.body.getReader()
  const bytes = new Uint8Array(max)
  let n = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (n + value.length > max) {
        await reader.cancel()
        return reply({}, 413)
      }
      bytes.set(value, n)
      n += value.length
    }
  } catch {
    return reply({}, 400)
  } finally {
    reader.releaseLock()
  }
  if (n <= 44 || n % 2 || new Uint8Array(wavHeader(1, 16000, (n - 44) / 2)).some((v, i) => bytes[i] !== v))
    return reply({}, 400)
  try {
    const response = (await ai.run('@cf/openai/whisper-large-v3-turbo', {
      task: 'transcribe',
      audio: toBase64(bytes.subarray(0, n)),
      ...(language === 'auto' ? {} : { language }),
    })) as { segments?: unknown; text?: unknown }
    return reply({ segments: response?.segments, text: response?.text })
  } catch (error) {
    const message = String(error)
    return reply(
      {},
      /\b(429|3036)\b|quota|exceed.*limit|neuron|rate limit/i.test(message) ||
        (error as { status?: number })?.status === 429
        ? 429
        : 502,
    )
  }
}
