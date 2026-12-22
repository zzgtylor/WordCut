import { readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Plugin, ResolvedConfig } from 'vite'
import manifest from '../src/localModels.json' with { type: 'json' }

type Model = keyof typeof manifest.models
const all = Object.keys(manifest.models) as Model[]

/** `WORDCUT_MODELS=base,sense` builds a smaller site with only those models. */
export function chosenModels(value = process.env.WORDCUT_MODELS): Model[] {
  if (!value?.trim()) return all
  const names = value.split(',').map((name) => name.trim())
  const unknown = names.find((name) => !all.includes(name as Model))
  if (unknown !== undefined)
    throw new Error(`Unknown model "${unknown}" in WORDCUT_MODELS. Choose from: ${all.join(', ')}`)
  return all.filter((name) => names.includes(name))
}

/** Vite copies everything that earlier builds prepared in public/models.
 * Keep only the current revisions of the chosen models in the finished site. */
export function onlyChosenModels(chosen = chosenModels()): Plugin {
  const { models, voice, speech } = manifest
  const keep = new Set(
    [...chosen.map((id) => models[id]), voice, speech].map((m) => m.revision.slice(0, 8)),
  )
  let config: ResolvedConfig
  return {
    name: 'wordcut-chosen-models',
    apply: 'build',
    configResolved(resolved) {
      config = resolved
    },
    async closeBundle() {
      const folder = resolve(config.root, config.build.outDir, 'models')
      for (const name of await readdir(folder).catch(() => []))
        if (/^[a-f0-9]{8}$/.test(name) && !keep.has(name)) await rm(join(folder, name), { recursive: true })
    },
  }
}
