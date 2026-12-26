import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { chosenModels } from './chosenModels'
import type { Chunks } from '../src/modelParts'
import models from '../src/localModels.json' with { type: 'json' }

const step = 8 * 1024 ** 2
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
export function describeParts(data: Uint8Array, expected: string, size = step): Chunks {
  if (hash(data) !== expected) throw new Error('Incorrect source model')
  const parts: Chunks = []
  for (let i = 0; i < data.length; i += size) {
    const part = data.subarray(i, i + size)
    parts.push({ size: part.length, hash: hash(part) })
  }
  return parts
}

// Keep the ordinary dist folder whole. Only the Pages build has a 25 MiB
// asset limit. Pin hashes in the bundle, never trust a remote manifest.
export function edgeModels(): Plugin {
  const table: Record<string, Chunks> = {}
  let output = ''
  return {
    name: 'wordcut-edge-models',
    apply: (_, env) => env.command === 'build' && env.mode === 'edge',
    config() {
      for (const id of chosenModels()) {
        const model = models.models[id]
        for (const [file, digest] of Object.entries(model.files)) {
          if (!file.endsWith('.onnx')) continue
          const path = 'models/' + model.revision.slice(0, 8) + '/' + model.name + '/' + file
          const bytes = readFileSync('public/' + path)
          if (bytes.length > 25 * 1024 ** 2) table[path] = describeParts(bytes, digest)
        }
      }
      return { define: { __WORDCUT_MODEL_PARTS__: JSON.stringify(table) } }
    },
    configResolved(config) {
      output = resolve(config.root, config.build.outDir)
    },
    async writeBundle() {
      for (const [name, parts] of Object.entries(table)) {
        const path = resolve(output, name)
        const bytes = await readFile(path)
        await mkdir(path + '.parts', { recursive: true })
        for (const [i, part] of parts.entries()) {
          const chunk = bytes.subarray(i * step, (i + 1) * step)
          if (hash(chunk) !== part.hash) throw new Error('Changed model while building')
          await writeFile(path + '.parts/' + part.hash, chunk)
        }
        await unlink(path)
      }
      await writeFile(
        resolve(output, '_routes.json'),
        JSON.stringify({ version: 1, include: ['/api/feedback'], exclude: [] }),
      )
      await writeFile(
        resolve(output, '_headers'),
        '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Frame-Options: SAMEORIGIN\n/models/*\n  Cache-Control: public, max-age=31536000, immutable\n',
      )
    },
  }
}
