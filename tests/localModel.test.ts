import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chosenModels, onlyChosenModels } from '../scripts/chosenModels'
import { setLanguage } from '../src/i18n'
import { readPartial } from '../src/partial'
import {
  defaultModel,
  asrDevice,
  isLocalModel,
  modelMB,
  modelPath,
  isModelCached,
  modelStatus,
  runtimeUrl,
  trackModel,
  usableModel,
} from '../src/localModel'
import manifest from '../src/localModels.json' with { type: 'json' }

const base = 'https://editor.example/WordCut/'
const { models, runtime } = manifest

test('all multilingual q8 options use pinned, distinct, same-origin models with a shared runtime', () => {
  assert.equal(modelMB('tiny'), 65)
  assert.equal(modelMB('base'), 101)
  assert.equal(modelMB('sense'), 261)
  assert.notEqual(modelPath('tiny', base), modelPath('base', base))
  // HTTP caches may ignore the query. The URL path must version both
  // the binary and its sibling JS loader, including on a subpath.
  const url = new URL(runtimeUrl(base))
  assert.match(url.pathname, /^\/WordCut\/ort\/[^/]+\/ort-wasm-simd-threaded\.jsep\.wasm$/)
  assert.equal(url.search, '')
  assert.equal(runtimeUrl(base + 'index.html'), url.href)
  for (const id of ['tiny', 'base'] as const) {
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
  assert.match(modelStatus('sense', { bytes: 0, eta: 62 }), /^SenseVoice · /)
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
  for (const id of ['tiny', 'base', 'sense']) assert.equal(isLocalModel(id), true)
  for (const id of ['large', '', undefined, null, 'toString', 'constructor'])
    assert.equal(isLocalModel(id), false)
  assert.equal(readPartial({ seconds: 60, language: 'zh', model: 'sense' }, 90)?.model, 'sense')
  assert.throws(() => readPartial({ seconds: 60, language: 'zh', model: 'toString' }, 90))
})

test('SenseVoice and the voice detector are pinned like the other models', () => {
  const { sense } = models
  assert.equal(modelPath('sense', base), base + 'models/2365baea/')
  for (const { files, revision } of [sense, manifest.speech]) {
    assert.match(revision, /^[a-f0-9]{40}$/)
    assert.ok(Object.values(files).every((sha) => /^[a-f0-9]{64}$/.test(sha)))
  }
  assert.ok(sense.tokenBytes < sense.bytes)
})

test('Chinese starts with SenseVoice, other languages, phones and smaller sites with what they have', (t) => {
  t.after(() => setLanguage('zh', false))
  setLanguage('zh', false)
  assert.equal(defaultModel(), 'sense')
  assert.equal(defaultModel(['tiny', 'base']), 'base')
  assert.equal(defaultModel(['tiny']), 'tiny')
  setLanguage('en', false)
  assert.equal(defaultModel(), 'base')
  assert.equal(defaultModel(['sense']), 'sense')
  setLanguage('zh', false)
  Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: true }) })
  t.after(() => Reflect.deleteProperty(globalThis, 'matchMedia'))
  assert.equal(defaultModel(), 'base')
})

test('a smaller site keeps only the chosen models', async (t) => {
  assert.deepEqual(chosenModels(undefined), ['tiny', 'base', 'sense'])
  assert.deepEqual(chosenModels(' sense, base '), ['base', 'sense'])
  assert.throws(() => chosenModels('base,small'), /"small".*tiny, base, sense/)
  const root = await mkdtemp(join(tmpdir(), 'wordcut-models-'))
  t.after(() => rm(root, { recursive: true }))
  const { voice, speech } = manifest
  const old = '2d67713f'
  for (const m of [...Object.values(models), voice, speech])
    await mkdir(join(root, 'dist/models', m.revision.slice(0, 8)), { recursive: true })
  await mkdir(join(root, 'dist/models', old))
  await mkdir(join(root, 'dist/models/my-own'))
  const plugin = onlyChosenModels(['base']) as unknown as {
    configResolved(c: object): void
    closeBundle(): Promise<void>
  }
  // A relative folder belongs to the project. An absolute one stands alone.
  plugin.configResolved({ root: '/elsewhere', build: { outDir: join(root, 'dist') } })
  await plugin.closeBundle()
  assert.deepEqual(
    (await readdir(join(root, 'dist/models'))).sort(),
    [models.base, voice, speech]
      .map((m) => m.revision.slice(0, 8))
      .concat('my-own')
      .sort(),
  )
})

test('a job uses a model that this site has', () => {
  assert.equal(usableModel('tiny'), 'tiny')
  assert.equal(usableModel('base', ['sense']), 'sense')
  assert.equal(usableModel('sense', ['tiny', 'base']), 'base')
  setLanguage('en', false)
  assert.equal(usableModel('tiny', ['base', 'sense']), 'base')
  setLanguage('zh', false)
  assert.equal(usableModel('tiny', ['base', 'sense']), 'sense')
})

test('a preview made with the withdrawn Small model still opens', () => {
  assert.deepEqual(readPartial({ seconds: 60, language: 'zh', model: 'small' }, 300), {
    seconds: 60,
    language: 'zh',
    model: 'base',
  })
  assert.throws(() => readPartial({ seconds: 60, language: 'zh', model: 'other' }, 300))
})

test('speech processing detects software adapters in current and older WebGPU implementations', () => {
  for (const adapter of [
    false as const,
    null,
    undefined,
    { isFallbackAdapter: true },
    { info: { isFallbackAdapter: true } },
    { isFallbackAdapter: false, info: { isFallbackAdapter: true } },
    { info: { architecture: 'SwiftShader' } },
    { info: { description: 'Mesa llvmpipe 64-bit' } },
  ])
    assert.equal(asrDevice(adapter), 'wasm')
  assert.equal(asrDevice({ info: { isFallbackAdapter: false, architecture: 'apple' } }), 'webgpu')
  assert.equal(asrDevice({ isFallbackAdapter: false }), 'webgpu')
})
