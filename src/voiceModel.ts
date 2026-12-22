import type { VoiceRequest, VoiceResponse } from './voicePrint.worker'
import type { Embed } from './voicePrints'

/** Load the voice model from this site. The recording never leaves the device.
 * Resolves to undefined when the model cannot run here, so the caller can fall
 * back to pitch and timbre. */
export async function openVoiceModel(signal: AbortSignal) {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') return
  let worker: Worker
  try {
    worker = new Worker(new URL('./voicePrint.worker.ts', import.meta.url), { type: 'module' })
  } catch {
    return
  }
  const close = () => worker.terminate()
  const ask = (msg: VoiceRequest, limit: number) =>
    new Promise<Float32Array | undefined>((resolve, reject) => {
      const abort = () => settle(() => reject(signal.reason))
      const fail = () => settle(() => reject(new Error('voice model')))
      let timer = setTimeout(fail, limit)
      const settle = (finish: () => void) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        finish()
      }
      if (signal.aborted) return abort()
      signal.addEventListener('abort', abort, { once: true })
      worker.onmessage = ({ data }: MessageEvent<VoiceResponse>) => {
        if (data.type === 'loading') {
          // A slow connection that keeps moving may take as long as it needs.
          clearTimeout(timer)
          timer = setTimeout(fail, limit)
        } else if (data.type === 'error') fail()
        else settle(() => resolve(data.vector))
      }
      worker.onerror = (event) => {
        event.preventDefault()
        fail()
      }
      worker.onmessageerror = fail
      worker.postMessage(msg)
    })
  try {
    await ask({ type: 'load', base: document.baseURI }, 120000)
  } catch {
    close()
    signal.throwIfAborted()
    return
  }
  let failed = false
  const embed: Embed = async (samples) => {
    try {
      const vector = await ask({ type: 'run', samples }, 60000)
      if (!vector) throw new Error('voice model')
      return vector
    } catch (error) {
      failed = true
      throw error
    }
  }
  return { embed, close, failed: () => failed }
}
