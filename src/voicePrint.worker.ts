import {
  AutoModel,
  AutoProcessor,
  Tensor,
  type PreTrainedModel,
  type Processor,
} from '@huggingface/transformers'
import { runtimeBinary, useLocalFiles } from './speechRuntime'
import manifest from './localModels.json' with { type: 'json' }

export type VoiceRequest = { type: 'load'; base: string } | { type: 'run'; samples: Float32Array }
export type VoiceResponse =
  { type: 'loading' } | { type: 'result'; vector?: Float32Array } | { type: 'error' }

const { name, revision } = manifest.voice
const send = (msg: VoiceResponse) => self.postMessage(msg)
let model: PreTrainedModel, processor: Processor

async function load(base: string) {
  const wasm = useLocalFiles(new URL('./models/' + revision.slice(0, 8) + '/', base).href, base)
  let last = 0
  const progress = () => {
    if (performance.now() - last < 1000) return
    last = performance.now()
    send({ type: 'loading' })
  }
  wasm.wasmBinary = await runtimeBinary(base, progress)
  try {
    processor = await AutoProcessor.from_pretrained(name, { local_files_only: true })
    model = await AutoModel.from_pretrained(name, {
      local_files_only: true,
      dtype: 'q8',
      device: 'wasm',
      progress_callback: progress,
    })
  } finally {
    wasm.wasmBinary = undefined
  }
}

self.onmessage = async ({ data }: MessageEvent<VoiceRequest>) => {
  try {
    if (data.type === 'load') {
      await load(data.base)
      return send({ type: 'result' })
    }
    const output = await model(await processor(data.samples))
    const print = Object.values(output)[0]
    if (!(print instanceof Tensor)) throw new Error('output')
    const vector = Float32Array.from(print.data as Float32Array)
    if (!vector.length || !vector.every(Number.isFinite)) throw new Error('output')
    print.dispose()
    send({ type: 'result', vector })
  } catch {
    send({ type: 'error' })
  }
}
