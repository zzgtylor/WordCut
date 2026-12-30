import { partsCached } from './modelParts'
import { language, tr } from './i18n'
import manifest from './localModels.json' with { type: 'json' }
import { runtimeDir } from './runtimePath'

// Current WebGPU exposes fallback status on GPUAdapterInfo. Older browsers
// put it directly on the adapter. Running on a software GPU can stall a preview.
type Adapter = {
  isFallbackAdapter?: boolean
  info?: { isFallbackAdapter?: boolean; architecture?: string; description?: string }
}

export function asrDevice(adapter: Adapter | null | undefined | false): 'webgpu' | 'wasm' {
  if (!adapter || adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter) return 'wasm'
  const name = [adapter.info?.architecture, adapter.info?.description].join(' ')
  return /swiftshader|llvmpipe/i.test(name) ? 'wasm' : 'webgpu'
}

export type LocalModel = keyof typeof manifest.models
const { models, voice, runtime } = manifest
declare const __WORDCUT_MODELS__: LocalModel[] | undefined
/** A self-hosted build may leave out models to save space. */
export const availableModels: readonly LocalModel[] =
  typeof __WORDCUT_MODELS__ === 'undefined' ? (Object.keys(models) as LocalModel[]) : __WORDCUT_MODELS__
export const modelName = (model: LocalModel) =>
  model === 'sense' ? 'SenseVoice' : 'Whisper ' + model[0].toUpperCase() + model.slice(1)
/** SenseVoice is far better at Chinese, but too large for most phones. */
export function defaultModel(available = availableModels): LocalModel {
  const phone = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  const wanted: LocalModel = language() === 'zh' && !phone ? 'sense' : 'base'
  return available.includes(wanted) ? wanted : available.includes('base') ? 'base' : available[0]
}
/** A project can name a model that this site was built without. */
export const usableModel = (wanted: LocalModel, available = availableModels) =>
  available.includes(wanted) ? wanted : defaultModel(available)
export const isLocalModel = (id: unknown): id is LocalModel =>
  typeof id === 'string' && Object.hasOwn(models, id)
const modelBytes = (model: LocalModel | 'voice') =>
  (model === 'voice' ? voice : models[model]).bytes + runtime.bytes
export const modelMB = (model: LocalModel | 'voice') => Math.round(modelBytes(model) / 1e6)
export const modelPath = (model: LocalModel, base: string) =>
  new URL('./models/' + models[model].revision.slice(0, 8) + '/', base).href
export const runtimeUrl = (base: string) => new URL(runtimeDir + runtime.name, base).href

// Only inspect request metadata. A preflight must not read large ONNX blobs or
// start a download when the user is still choosing a model.
export async function isModelCached(model: LocalModel, base = document.baseURI) {
  try {
    if (typeof caches === 'undefined' || !(await caches.has('transformers-cache'))) return false
    const cache = await caches.open('transformers-cache')
    const keys = new Set((await cache.keys()).map((r) => r.url))
    const prefix = modelPath(model, base) + models[model].name + '/'
    if (!keys.has(runtimeUrl(base))) return false
    for (const name of Object.keys(models[model].files)) {
      const url = prefix + name
      if (!keys.has(url) && !(await partsCached(url))) return false
    }
    return true
  } catch {
    return false
  }
}

type Loading = { bytes: number; total?: number; cached?: boolean; eta?: number }

// The browser may omit Content-Length, or report transfer size after HTTP
// compression. Use the sizes checked at build time and count each file once.
export function trackModel(model: LocalModel, cached: boolean, report: (data: Loading) => void) {
  const total = modelBytes(model)
  const loaded = new Map<string, number>()
  const started = performance.now()
  let bytes = 0
  let last = -Infinity
  report({ total, cached, bytes })
  return (file: string, n: number) => {
    const prev = loaded.get(file) ?? 0
    if (n <= prev || !Number.isFinite(n) || bytes === total) return
    loaded.set(file, n)
    bytes = Math.min(bytes + n - prev, total)
    const elapsed = performance.now() - started
    if (elapsed - last < 100 && bytes < total) return
    last = elapsed
    // Wait for a meaningful throughput sample. ETA covers asset loading, not
    // compilation or inference, and is never shown for a full cache hit.
    const eta =
      cached || elapsed < 700 || bytes === total
        ? undefined
        : Math.ceil(((total - bytes) * elapsed) / (bytes * 1000))
    report({ total, cached, bytes, eta })
  }
}

export function modelStatus(model: LocalModel, { bytes, total = modelBytes(model), cached, eta }: Loading) {
  const label = modelName(model)
  if (bytes >= total) return label + tr(' · 100% · 正在初始化…', ' · 100% · Initializing…')
  const percent = Math.floor((100 * bytes) / total) + '%'
  if (cached) return label + tr(' · 读取缓存 · ', ' · From cache · ') + percent
  const units = (bytes / 1e6).toFixed(1) + '/' + (total / 1e6).toFixed(1) + ' MB'
  const remaining = !eta
    ? tr('估算中…', 'Estimating…')
    : eta >= 60
      ? tr('约 ' + Math.ceil(eta / 60) + ' 分钟', '~' + Math.ceil(eta / 60) + ' min')
      : tr('约 ' + eta + ' 秒', '~' + eta + ' s')
  return [label, percent, units, remaining].join(' · ')
}
