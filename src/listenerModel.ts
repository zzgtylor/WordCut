import type { Listener } from './cutListener'
import { language, tr } from './i18n'
import type { AsrRequest, AsrResponse, HearRequest } from './localAsr'
import { modelStatus } from './localModel'
import { askWorker } from './workerCall'

/** Load SenseVoice from this site to hear cuts. The recording stays on the device. */
export async function openListener(
  signal: AbortSignal,
  status: (text: string) => void,
): Promise<Listener & { close: () => void }> {
  let worker: Worker | undefined
  let closed = false
  const close = () => {
    closed = true
    worker?.terminate()
  }
  async function ask(msg: AsrRequest | HearRequest, limit: number) {
    try {
      signal.throwIfAborted()
      // A new worker would not have the model, and the old one never answers.
      if (closed) throw new Error('closed')
      worker ??= new Worker(new URL('./localAsr.worker.ts', import.meta.url), { type: 'module' })
      return await askWorker<AsrResponse>(worker, msg, limit, signal, (data) =>
        status(modelStatus('sense', data)),
      )
    } catch {
      close()
      signal.throwIfAborted()
      throw new Error(
        tr(
          '识别模型无法运行，剪口没有改动。请检查网络或可用内存后重试。',
          'The speech model could not run. Cuts unchanged. Check the connection or free memory and retry.',
        ),
      )
    }
  }
  const load: AsrRequest = {
    type: 'load',
    base: document.baseURI,
    model: 'sense',
    listen: true,
    tryGpu: false,
    language: 'auto',
    fallback: language(),
  }
  await ask(load, 120000)
  return {
    close,
    async expect(samples, words) {
      const reply = await ask({ type: 'expect', samples, words }, 60000)
      if (reply.type !== 'expected') throw new Error('worker')
      const { ids, language, found } = reply
      return { ids, language, found }
    },
    async loss(samples, expected) {
      const reply = await ask({ type: 'compare', samples, expected }, 60000)
      if (reply.type !== 'loss') throw new Error('worker')
      return reply.loss
    },
  }
}
