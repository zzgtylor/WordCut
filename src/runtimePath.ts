import manifest from './localModels.json' with { type: 'json' }

// Transformers ships both files. Version the pair by the verified bytes,
// not a possibly different top-level onnxruntime-web installation.
const { sha256, loaderSha256, name } = manifest.runtime
export const runtimeDir = `ort/${sha256.slice(0, 12)}-${loaderSha256.slice(0, 12)}/`
export const loaderName = name.replace(/\.wasm$/, '.mjs')
