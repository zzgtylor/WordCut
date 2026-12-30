import { expect, test } from '@playwright/test'
import { readdirSync, statSync } from 'node:fs'
import { previewRoot } from '../scripts/previewRoot'
import manifest from '../src/localModels.json' with { type: 'json' }

type Model = keyof typeof manifest.models | 'speech'

// Derive the physical request list from the selected revision and build,
// independently of the browser's request stream and its inlined chunk table.
function assets(path: string): string[] {
  if (process.env.WORDCUT_CLOUD !== '1') return [path]
  const bytes = statSync('public/' + path).size
  if (bytes <= 25 * 1024 ** 2) return [path]
  const directory = path + '.parts'
  const hashes = readdirSync(previewRoot + '/' + directory)
  expect(hashes).toHaveLength(Math.ceil(bytes / (8 * 1024 ** 2)))
  return hashes.map((hash) => {
    expect(hash).toMatch(/^[a-f0-9]{64}$/)
    return directory + '/' + hash
  })
}

export function checkedOnnxRequests(requests: string[], ...selected: Model[]) {
  const expected: string[] = []
  for (const id of selected) {
    const model = id === 'speech' ? manifest.speech : manifest.models[id]
    const root = 'models/' + model.revision.slice(0, 8) + '/' + model.name + '/'
    for (const file of Object.keys(model.files)) {
      if (!file.endsWith('.onnx')) continue
      for (const path of assets(root + file)) {
        expected.push(new URL(path, test.info().project.use.baseURL).pathname)
      }
    }
  }
  const actual = requests.filter((url) => url.includes('.onnx'))
  // Compare arrays before grouping so a duplicate cannot mask a missing part.
  expect(actual.sort()).toEqual(expected.sort())
  if (process.env.WORDCUT_CLOUD !== '1') return actual
  return [...new Set(actual.map((path) => path.replace(/\.parts\/[^/]+$/, '')))]
}
