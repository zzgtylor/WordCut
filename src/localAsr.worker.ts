import { pipeline, Tensor, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'
import { InferenceSession, Tensor as OrtTensor } from 'onnxruntime-web'
import { whisperSamples } from './localAsrAudio'
import { recognizeSpeech, type Activity, type Decoded } from './recognize'
import { features, readMeta, readTokens, SENSE_LANGUAGES, senseWords, WITH_PUNCTUATION } from './senseVoice'
import { openActivity } from './speechActivity'
import type { AsrRequest, AsrResponse } from './localAsr'
import { isLocalModel, modelPath, isModelCached, trackModel } from './localModel'
import { cachedFile, runtimeBinary, useLocalFiles } from './speechRuntime'
import manifest from './localModels.json' with { type: 'json' }

const send = (msg: AsrResponse) => self.postMessage(msg)
let engine: AutomaticSpeechRecognitionPipeline
let decode: (samples: Float32Array) => Promise<Decoded>
let activity: Activity | undefined
let language: string, fallback: string
/** The language SenseVoice heard last. It decides again for every passage. */
let heard: string | undefined

async function load(args: Extract<AsrRequest, { type: 'load' }>) {
  const model = args.model ?? 'tiny'
  // Never read with another model than the one the user chose.
  if (!isLocalModel(model)) throw new Error('model')
  const wasm = useLocalFiles(modelPath(model, args.base), args.base)
  type Adapter = {
    isFallbackAdapter?: boolean
    info?: { isFallbackAdapter?: boolean; architecture?: string; description?: string }
  }
  const nav = navigator as Navigator & { gpu?: { requestAdapter(): Promise<Adapter | null> } }
  // SenseVoice is quick on a CPU, which gives the same words on every device.
  const adapter = args.tryGpu && model !== 'sense' && (await nav.gpu?.requestAdapter().catch(() => null))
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
    if (model === 'sense') decode = await openSense(modelPath(model, args.base), progress)
    else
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
  if (model !== 'sense') decode = decodeWhisper
  activity = await openActivity(args.base).catch(() => undefined)
  language =
    model !== 'sense' && args.language === 'auto' && /^[a-z]{2,3}$/.test(args.detectedLanguage ?? '')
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

async function openSense(path: string, progress: (file: string, bytes: number) => void) {
  const { name, bytes, tokenBytes } = manifest.models.sense
  const url = (file: string) => path + name + '/' + file
  const load = async (file: string, size: number) =>
    new Uint8Array(await cachedFile(url(file), size, (n) => progress(file, n)))
  const tokens = readTokens(new TextDecoder().decode(await load('tokens.txt', tokenBytes)))
  const model = await load('model.int8.onnx', bytes - tokenBytes)
  const meta = readMeta(model)
  const session = await InferenceSession.create(model, { executionProviders: ['wasm'] })
  const int = (value: number) => new OrtTensor('int32', Int32Array.of(value), [1])
  return async (samples: Float32Array): Promise<Decoded> => {
    const { data, frames } = features(samples, meta)
    if (!frames) return { text: '', chunks: [] }
    const { logits } = await session.run({
      x: new OrtTensor('float32', data, [1, frames, data.length / frames]),
      x_length: int(frames),
      language: int(SENSE_LANGUAGES[language] ?? 0),
      text_norm: int(WITH_PUNCTUATION),
    })
    const result = senseWords(logits.data as Float32Array, logits.dims[2], tokens, samples)
    logits.dispose()
    heard = result.language ?? heard
    send({ type: 'pass' })
    return result
  }
}

async function decodeWhisper(samples: Float32Array): Promise<Decoded> {
  if (language === 'auto') language = await detect(samples)
  const output = await engine(samples, {
    language,
    task: 'transcribe',
    return_timestamps: 'word',
    repetition_penalty: 1.03,
  })
  if (Array.isArray(output)) throw new Error('timings')
  send({ type: 'pass' })
  return output
}

self.onmessage = async ({ data }: MessageEvent<AsrRequest>) => {
  try {
    if (data.type === 'load') {
      await load(data)
      send({ type: 'result', chunks: [] })
      return
    }
    const samples = whisperSamples(data.pcm, data.rate)
    const before = language
    const { chunks, unread, skipped } = await recognizeSpeech(samples, data.pause, decode, activity)
    // An unreadable passage says nothing about the language of the next one.
    if (skipped && !chunks.length) language = before
    const detectedLanguage = language === 'auto' ? heard : language
    send({ type: 'result', chunks, unread, skipped, detectedLanguage })
  } catch {
    send({ type: 'error' })
  }
}
