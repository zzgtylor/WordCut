// Fetch public model assets at build time. The shipped app only reads its own
// static files. Do not change the path prefix without also invalidating old caches.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile, rm, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import manifest from '../src/localModels.json' with { type: 'json' }
import { runtimeDir, loaderName } from '../src/runtimePath.ts'
import { chosenModels } from './chosenModels.ts'

const { models, voice, speech, runtime } = manifest

const root = fileURLToPath(new URL('../', import.meta.url))
const digest = (data) => createHash('sha256').update(data).digest('hex')
async function prepare({ name: model, revision }, [name, sha]) {
  const dest = join(root, 'public/models', revision.slice(0, 8), model, name)
  const existing = await readFile(dest).catch(() => null)
  if (existing && digest(existing) === sha) return existing.length
  await mkdir(dirname(dest), { recursive: true })
  const tmp = dest + '.' + process.pid + '.tmp'
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(
        'https://huggingface.co/' + model + '/resolve/' + revision + '/' + name,
        { signal: AbortSignal.timeout(600000) },
      )
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const data = Buffer.from(await response.arrayBuffer())
      if (digest(data) !== sha) throw new Error('SHA-256 mismatch')
      await writeFile(tmp, data)
      await rename(tmp, dest)
      return data.length
    } catch (error) {
      await rm(tmp, { force: true })
      if (attempt >= 2)
        throw new Error('Failed to prepare ' + name + ' for local transcription', { cause: error })
      await delay(1000 * (attempt + 1))
    }
  }
}
// Only prune our two generated files, not arbitrary files under public/.
const dist = join(root, 'node_modules/@huggingface/transformers/dist')
const wasm = await readFile(join(dist, runtime.name))
const loader = await readFile(join(dist, loaderName))
if (
  wasm.length !== runtime.bytes ||
  digest(wasm) !== runtime.sha256 ||
  digest(loader) !== runtime.loaderSha256
)
  throw new Error('Update the pinned ONNX runtime in src/localModels.json')
const ort = join(root, 'public', runtimeDir)
await mkdir(ort, { recursive: true })
for (const [file, data] of [
  [runtime.name, wasm],
  [loaderName, loader],
]) {
  await writeFile(join(ort, file), data)
  // Remove the former unversioned location and old generated pairs so
  // Vite cannot copy stale runtimes into subsequent production builds.
  const parent = join(root, 'public/ort')
  await rm(join(parent, file), { force: true })
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{12}-[a-f0-9]{12}$/.test(entry.name)) continue
    if (`ort/${entry.name}/` !== runtimeDir) await rm(join(parent, entry.name, file), { force: true })
  }
}
for (const model of [...chosenModels().map((id) => models[id]), voice, speech]) {
  const lengths = await Promise.all(Object.entries(model.files).map((file) => prepare(model, file)))
  if (lengths.reduce((sum, n) => sum + n, 0) !== model.bytes)
    throw new Error('Update the pinned size of ' + model.name + ' in src/localModels.json')
  console.log('Verified ' + model.name + ' ' + model.revision.slice(0, 8))
}
