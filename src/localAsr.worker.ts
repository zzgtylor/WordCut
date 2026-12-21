import { env, pipeline, Tensor, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'
import { whisperSamples, quietSplit, activeTail, decodingLoop, type Chunk } from './localAsrAudio'
import type { AsrRequest, AsrResponse } from './localAsr'
import { modelPath, isModelCached, runtimeUrl, trackModel } from './localModel'
import manifest from './localModels.json' with { type: 'json' }

const send = (msg: AsrResponse) => self.postMessage(msg)
let engine: AutomaticSpeechRecognitionPipeline
let language: string, fallback: string

// ORT normally loads WASM internally, outside the model progress callback.
// Read its pinned binary once and share the browser cache between both models.
async function runtimeBinary(base: string, progress: (name: string, bytes: number) => void) {
  const url = runtimeUrl(base)
  const { bytes, name } = manifest.runtime
  let cache: Cache | undefined
  try {
    cache = await caches.open('transformers-cache')
    const hit = await cache.match(url)
    if (hit?.ok) {
      const data = await hit.arrayBuffer()
      if (data.byteLength === bytes) {
        progress(name, bytes)
        return data
      }
    }
  } catch {
    // CacheStorage can be denied in private or restricted browsing sessions.
  }
  const response = await fetch(url)
  if (!response.ok || !response.body) throw new Error('runtime')
  const reader = response.body.getReader()
  const binary = new Uint8Array(bytes)
  let offset = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    binary.set(value, offset)
    offset += value.length
    progress(name, offset)
  }
  if (offset !== bytes) throw new Error('runtime')
  if (cache) await cache.put(url, new Response(binary)).catch(() => {})
  return binary.buffer
}

async function load(args: Extract<AsrRequest, { type: 'load' }>) {
  const base = new URL(args.base)
  if (base.origin !== self.location.origin) throw new Error('origin')
  env.allowLocalModels = true
  env.allowRemoteModels = false
  const model = args.model === 'base' ? 'base' : 'tiny'
  env.localModelPath = modelPath(model, args.base)
  // Both cache keys must refer to this revision on this origin.
  env.remoteHost = env.localModelPath
  env.remotePathTemplate = '{model}/'
  try {
    env.useBrowserCache = typeof caches !== 'undefined'
  } catch {
    env.useBrowserCache = false
  }
  const wasm = env.backends.onnx.wasm!
  wasm.wasmPaths = new URL('.', runtimeUrl(args.base)).href
  wasm.numThreads = 1
  type Adapter = {
    isFallbackAdapter?: boolean
    info?: { isFallbackAdapter?: boolean; architecture?: string; description?: string }
  }
  const nav = navigator as Navigator & { gpu?: { requestAdapter(): Promise<Adapter | null> } }
  const adapter = args.tryGpu && (await nav.gpu?.requestAdapter().catch(() => null))
  // Software GPU adapters do not accelerate inference and can take longer
  // to compile a single graph than the CPU needs for a full preview.
  const software =
    adapter &&
    (adapter.isFallbackAdapter ||
      adapter.info?.isFallbackAdapter ||
      /swiftshader|llvmpipe/i.test([adapter.info?.architecture, adapter.info?.description].join(' ')))
  const device = adapter && !software ? 'webgpu' : 'wasm'
  const cached = await isModelCached(model, args.base)
  const progress = trackModel(model, cached, (data) => send({ type: 'loading', device, ...data }))
  wasm.wasmBinary = await runtimeBinary(args.base, progress)
  try {
    engine = await pipeline<'automatic-speech-recognition'>(
      'automatic-speech-recognition',
      manifest.models[model].name,
      {
        local_files_only: true,
        dtype: 'q8',
        device,
        progress_callback(event) {
          if (event.status === 'progress') progress(event.file, event.loaded)
        },
      },
    )
  } finally {
    wasm.wasmBinary = undefined
  }
  language =
    args.language === 'auto' && /^[a-z]{2,3}$/.test(args.detectedLanguage ?? '')
      ? args.detectedLanguage!
      : args.language
  fallback = args.fallback
}

// Transformers.js 3.x defaults to English if the language is omitted.
// Ask multilingual Whisper for just its first language token instead.
async function detect(samples: Float32Array) {
  const { input_features } = await engine.processor(samples)
  const options = {
    inputs: input_features,
    decoder_input_ids: [engine.model.generation_config!.decoder_start_token_id],
    max_new_tokens: 1,
  }
  const generated = await engine.model.generate(options)
  input_features.dispose()
  if (!(generated instanceof Tensor)) return fallback
  const token = engine.tokenizer.decode(generated.tolist()[0].slice(1))
  generated.dispose()
  return /^<\|([a-z]{2,3})\|>$/.exec(token)?.[1] ?? fallback
}

async function recognize(samples: Float32Array, retry = true, pause?: number): Promise<Chunk[]> {
  if (samples.length < 1600 || !samples.some((x) => Math.abs(x) > 0.0001)) return []
  if (language === 'auto') language = await detect(samples)
  const output = await engine(samples, {
    language,
    task: 'transcribe',
    return_timestamps: 'word',
    repetition_penalty: 1.03,
  })
  if (Array.isArray(output) || (!output.chunks?.length && output.text.trim())) throw new Error('timings')
  const loop = decodingLoop(output.text)
  const chunks = output.chunks ?? []
  if (!loop && (!retry || !activeTail(samples, chunks))) return chunks
  if (!retry) throw new Error('loop')
  const split = quietSplit(samples, pause)
  const first = await recognize(samples.subarray(0, split), false)
  const second = await recognize(samples.subarray(split), false)
  const offset = split / 16000
  for (const piece of first) {
    if (piece.timestamp[1] !== null) piece.timestamp[1] = Math.min(offset, piece.timestamp[1])
  }
  for (const piece of second) {
    piece.timestamp[0] += offset
    if (piece.timestamp[1] !== null) piece.timestamp[1] += offset
  }
  const recovered = first.concat(second)
  if (!loop && activeTail(samples, recovered) && recovered.length <= chunks.length) return chunks
  return recovered
}

self.onmessage = async ({ data }: MessageEvent<AsrRequest>) => {
  try {
    if (data.type === 'load') {
      await load(data)
      send({ type: 'result', chunks: [] })
      return
    }
    const chunks = await recognize(whisperSamples(data.pcm, data.rate), true, data.pause)
    send({ type: 'result', chunks, detectedLanguage: language === 'auto' ? undefined : language })
  } catch {
    send({ type: 'error' })
  }
}
