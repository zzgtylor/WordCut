import { build } from 'esbuild'
import { isBuiltin } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// The renderer needs no frontend, source media, credentials or local models.
// Build into a fresh directory so a CLI upload cannot include other files.
const out = process.argv[2] || 'build/movie'
const result = await build({
  entryPoints: ['cloud/movie/main.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  metafile: true,
  outfile: 'serve.mjs',
})
const external = Object.values(result.metafile.outputs).flatMap((file) => file.imports)
if (result.outputFiles.length !== 1 || external.some((item) => !isBuiltin(item.path))) {
  throw Error('The movie bundle must be a single file using only Node.js built-ins')
}
const docker = await readFile('docker/movie.Dockerfile')
if (!process.argv[2]) await mkdir('build', { recursive: true })
await mkdir(out)
await writeFile(join(out, 'serve.mjs'), result.outputFiles[0].contents, { flag: 'wx' })
await writeFile(join(out, 'Dockerfile'), docker, { flag: 'wx' })
console.log('WordCut movie service ready in', out)
