import { InferenceSession, Tensor } from 'onnxruntime-web'
import { ACTIVITY_SAMPLES, type Activity } from './recognize'
import { cachedFile } from './speechRuntime'
import manifest from './localModels.json' with { type: 'json' }

/** The detector also sees the end of the part before. */
const CONTEXT = 64
const { name, revision, bytes } = manifest.speech

/** Load Silero VAD. The speech runtime must already be configured. */
export async function openActivity(base: string): Promise<Activity> {
  const path = `./models/${revision.slice(0, 8)}/${name}/onnx/model_quantized.onnx`
  const model = await cachedFile(new URL(path, base).href, bytes)
  const session = await InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'] })
  const rate = new Tensor('int64', BigInt64Array.of(16000n), [])
  return async (samples) => {
    const speech = new Float32Array(Math.floor(samples.length / ACTIVITY_SAMPLES))
    let state = new Tensor('float32', new Float32Array(256), [2, 1, 128])
    let input = new Float32Array(CONTEXT + ACTIVITY_SAMPLES)
    for (let i = 0; i < speech.length; i++) {
      const next = new Float32Array(input.length)
      next.set(input.subarray(ACTIVITY_SAMPLES))
      next.set(samples.subarray(i * ACTIVITY_SAMPLES, (i + 1) * ACTIVITY_SAMPLES), CONTEXT)
      input = next
      const { output, stateN } = await session.run({
        input: new Tensor('float32', input, [1, input.length]),
        state,
        sr: rate,
      })
      speech[i] = output.data[0] as number
      state = stateN as typeof state
    }
    return speech
  }
}
