import { build } from 'esbuild'
import { buildPythonEngine } from './python-engine.mjs'
import { rollup } from 'rollup'
import { dts } from 'rollup-plugin-dts'
import { chmod, mkdir, writeFile, readFile, copyFile, rm } from 'node:fs/promises'
import { z } from 'zod'
import { jobSchema, edlSchema } from '../src/job.ts'
import pkg from '../package.json' with { type: 'json' }

const dist = 'build/wordcut'
const version = pkg.version
const deps = pkg.devDependencies
const writeJson = (name, data) => writeFile(name, JSON.stringify(data, null, 2) + '\n')
await mkdir('schemas', { recursive: true })
for (const [name, schema] of [
  ['job-v1', jobSchema],
  ['edl-v5', edlSchema],
]) {
  const file = 'schemas/' + name + '.schema.json'
  const body =
    JSON.stringify(
      {
        ...z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' }),
        $id: 'https://raw.githubusercontent.com/zzgtylor/WordCut/v' + version + '/' + file,
      },
      null,
      2,
    ) + '\n'
  if (process.argv.includes('--write-schemas')) await writeFile(file, body)
  else if (body !== (await readFile(file, 'utf8')))
    throw new Error('Stale ' + file + '. Regenerate with npm run schemas.')
}
if (process.argv.includes('--write-schemas')) process.exit(0)
await rm(dist, { recursive: true, force: true })
await mkdir(dist, { recursive: true })
// Build the wheel's reference engine independently of any existing Python staging directory.
await buildPythonEngine('build/toolkit-engine.mjs')
for (const name of ['job-v1.schema.json', 'edl-v5.schema.json'])
  await copyFile('schemas/' + name, dist + '/' + name)
await copyFile('tools/README.md', dist + '/README.md')
await copyFile('LICENSE', dist + '/LICENSE')
await build({
  entryPoints: { index: 'src/sdk.ts' },
  format: 'esm',
  bundle: true,
  outdir: dist,
  platform: 'neutral',
  target: 'es2022',
  mainFields: ['module', 'main'],
  external: ['zod'],
})
// All Node entry points use the same library as importers of the package.
await build({
  entryPoints: { cli: 'tools/cli.ts', mcp: 'tools/mcp.ts' },
  external: ['zod', '@modelcontextprotocol/server', '@modelcontextprotocol/server/stdio'],
  outdir: dist,
  format: 'esm',
  bundle: true,
  platform: 'node',
  target: 'node22',
  plugins: [
    {
      name: 'use-packaged-sdk',
      setup(context) {
        context.onResolve({ filter: /^\.\.\/src\/sdk$/ }, () => ({ path: './index.js', external: true }))
      },
    },
  ],
})
await chmod(dist + '/cli.js', 0o755)
await chmod(dist + '/mcp.js', 0o755)
const types = await rollup({
  input: 'src/sdk.ts',
  plugins: [dts({ tsconfig: './tsconfig.json' })],
  external: ['zod'],
})
await types.write({ format: 'es', file: dist + '/index.d.ts' })
await types.close()
await writeJson(dist + '/package.json', {
  name: '@zzgtylor/wordcut',
  version,
  description: pkg.description,
  type: 'module',
  license: pkg.license,
  repository: { type: 'git', url: 'git+https://github.com/zzgtylor/WordCut.git' },
  homepage: 'https://github.com/zzgtylor/WordCut',
  bugs: 'https://github.com/zzgtylor/WordCut/issues',
  engines: { node: '>=22.12' },
  sideEffects: false,
  exports: { '.': { types: './index.d.ts', import: './index.js' }, './*.schema.json': './*.schema.json' },
  types: './index.d.ts',
  bin: { wordcut: './cli.js', 'wordcut-mcp': './mcp.js' },
  dependencies: { zod: deps.zod, '@modelcontextprotocol/server': deps['@modelcontextprotocol/server'] },
})
console.log('Built WordCut ' + version + ' in ' + dist)
