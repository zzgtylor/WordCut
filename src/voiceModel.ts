import type { VoiceRequest, VoiceResponse } from './voicePrint.worker'
import type { Embed } from './voicePrints'
import { askWorker } from './workerCall'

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
  const ask = async (msg: VoiceRequest, limit: number) =>
    (await askWorker<VoiceResponse>(worker, msg, limit, signal)).vector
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
