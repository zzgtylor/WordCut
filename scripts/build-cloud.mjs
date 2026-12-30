import { build as bundle } from 'esbuild'
import { build } from 'vite'
import { cp, rm, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, sep } from 'node:path'
import { cloudPreview } from './previewRoot.ts'

// A separate target keeps all credentials and remote execution out of the ordinary web app.
await build({
  mode: 'edge',
  define: { __WORDCUT_CLOUD__: 'true' },
  build: {
    outDir: cloudPreview,
    rolldownOptions: { input: ['index.html', 'feedback.html', 'listening.html', 'render.html'] },
  },
})
const root = 'build/cloud'
await mkdir('build', { recursive: true })
await rm(root, { recursive: true, force: true })
await mkdir(root)
const assets = {}
for (const name of await readdir(cloudPreview)) {
  if (name === 'models' || name === 'ort') {
    // These exact, public, version-pinned bytes are already hosted by the main site.
    for (const file of await readdir(join(cloudPreview, name), { recursive: true })) {
      const data = join(cloudPreview, name, file)
      if ((await stat(data)).isFile())
        assets['/' + name + '/' + file.split(sep).join('/')] = (await stat(data)).size
    }
  } else await cp(join(cloudPreview, name), join(root, name), { recursive: true })
}
await bundle({
  entryPoints: ['cloud/worker.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: root + '/_worker.js',
  define: { __WORDCUT_REMOTE_FILES__: JSON.stringify(assets) },
})
await writeFile(
  root + '/_routes.json',
  JSON.stringify({ version: 1, include: ['/api/*', '/models/*', '/ort/*'], exclude: [] }),
)
const paths = (await readdir(root, { recursive: true })).sort()
const files = {}
for (const name of paths) {
  const path = join(root, name)
  if (!(await stat(path)).isFile()) continue
  const data = await readFile(path)
  files[name.split(sep).join('/')] = createHash('sha256').update(data).digest('hex')
}
await writeFile(
  'build/verified-cloud.json',
  JSON.stringify({ commit: process.env.GITHUB_SHA ?? 'local', files }, null, 2),
)
console.log(
  'WordCut Cloud',
  Object.keys(files).length,
  'assets and',
  Object.keys(assets).length,
  'public fallback assets',
)
