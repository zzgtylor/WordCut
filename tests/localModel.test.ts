import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setLanguage } from '../src/i18n'
import { readPartial } from '../src/partial'
import {
  isLocalModel,
  modelMB,
  modelPath,
  isModelCached,
  modelStatus,
  runtimeUrl,
  trackModel,
} from '../src/localModel'
import manifest from '../src/localModels.json' with { type: 'json' }

const base = 'https://editor.example/WordCut/'
const { models, runtime } = manifest

test('all multilingual q8 options use pinned, distinct, same-origin models with a shared runtime', () => {
  assert.equal(modelMB('tiny'), 65)
  assert.equal(modelMB('base'), 101)
  assert.equal(modelMB('small'), 273)
  assert.notEqual(modelPath('tiny', base), modelPath('base', base))
  // HTTP caches may ignore the query. The URL path must version both
  // the binary and its sibling JS loader, including on a subpath.
  const url = new URL(runtimeUrl(base))
  assert.match(url.pathname, /^\/WordCut\/ort\/[^/]+\/ort-wasm-simd-threaded\.jsep\.wasm$/)
  assert.equal(url.search, '')
  assert.equal(runtimeUrl(base + 'index.html'), url.href)
  for (const id of ['tiny', 'base', 'small'] as const) {
    const model = models[id]
    assert.equal(model.name, 'Xenova/whisper-' + id)
    assert.equal(modelPath(id, base), base + 'models/' + model.revision.slice(0, 8) + '/')
    assert.equal(Object.keys(model.files).filter((f) => f.endsWith('_quantized.onnx')).length, 2)
    assert.ok(Object.values(model.files).every((sha) => /^[a-f0-9]{64}$/.test(sha)))
  }
})

test('progress uses decoded sizes, never doubles repeated events and estimates time only after sampling', (t) => {
  let clock = 0
  t.mock.method(performance, 'now', () => clock)
  const updates: Parameters<typeof modelStatus>[1][] = []
  const progress = trackModel('base', false, (u) => updates.push(u))
  const total = models.base.bytes + runtime.bytes
  assert.equal(updates[0].bytes, 0)
  progress('wasm', 1_000_000)
  assert.equal(updates.at(-1)!.eta, undefined)
  clock = 1000
  progress('wasm', runtime.bytes)
  progress('wasm', runtime.bytes)
  progress('wasm', 250)
  assert.equal(updates.at(-1)!.bytes, runtime.bytes)
  assert.equal(updates.at(-1)!.eta, Math.ceil(models.base.bytes / runtime.bytes))
  setLanguage('en', false)
  assert.match(modelStatus('base', updates.at(-1)!), /Whisper Base.*21%.*21.6\/101.3 MB.*~4 s/)
  progress('model', models.base.bytes)
  assert.equal(updates.at(-1)!.bytes, total)
  assert.match(modelStatus('base', updates.at(-1)!), /100%.*Initializing/)
  setLanguage('zh', false)
  assert.match(modelStatus('tiny', { bytes: 0, cached: true }), /读取缓存/)
  assert.match(modelStatus('tiny', { bytes: 0, eta: 62 }), /约 2 分钟/)
  assert.match(modelStatus('small', { bytes: 0, eta: 62 }), /^Whisper Small · /)
})

test('cache hints require all selected files and work with blocked CacheStorage', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'caches', original)
    else Reflect.deleteProperty(globalThis, 'caches')
  })
  const prefix = modelPath('base', base) + models.base.name + '/'
  const keys = Object.keys(models.base.files).map((name) => ({ url: prefix + name }))
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      async has() {
        return true
      },
      async open() {
        return {
          async keys() {
            return keys
          },
        }
      },
    },
  })
  assert.equal(await isModelCached('base', base), false)
  keys.push({ url: base + 'ort/' + runtime.name + '?v=' + runtime.sha256.slice(0, 12) })
  keys.push({ url: base + 'ort/previous/' + runtime.name })
  assert.equal(await isModelCached('base', base), false)
  keys.push({ url: runtimeUrl(base) })
  assert.equal(await isModelCached('base', base), true)
  assert.equal(await isModelCached('tiny', base), false)
  assert.equal(await isModelCached('base', base + 'other/'), false)
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    get() {
      throw new Error('denied')
    },
  })
  assert.equal(await isModelCached('base', base), false)
})

test('only known models are accepted from saved projects and worker messages', () => {
  for (const id of ['tiny', 'base', 'small']) assert.equal(isLocalModel(id), true)
  for (const id of ['large', '', undefined, null, 'toString', 'constructor'])
    assert.equal(isLocalModel(id), false)
  assert.equal(readPartial({ seconds: 60, language: 'zh', model: 'small' }, 90)?.model, 'small')
  assert.throws(() => readPartial({ seconds: 60, language: 'zh', model: 'toString' }, 90))
})
