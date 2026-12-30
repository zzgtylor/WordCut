import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  unlinkSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { crc32 } from 'node:zlib'
import { publicBytes } from './contentPolicy'
import { zipHeaders } from '../src/projectPackage'
import { runtimeDir, loaderName } from '../src/runtimePath'
import manifest from '../src/localModels.json' with { type: 'json' }
import pkg from '../package.json' with { type: 'json' }

export const requiredModels = new Map([
  [runtimeDir + manifest.runtime.name, manifest.runtime.sha256],
  [runtimeDir + loaderName, manifest.runtime.loaderSha256],
])
for (const m of [...Object.values(manifest.models), manifest.speech, manifest.voice]) {
  for (const [name, hash] of Object.entries(m.files))
    requiredModels.set(['models', m.revision.slice(0, 8), m.name, name].join('/'), hash)
}
const pages = ['index.html', 'feedback.html', 'listening.html']
export function allowed(name: string, tracked: Set<string>) {
  return (
    tracked.has(name) ||
    pages.includes(name) ||
    name === 'service-worker.js' ||
    /^app-icon-(?:180|192|512)\.png$/.test(name) ||
    requiredModels.has(name) ||
    /^assets\/[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8}\.(?:js|css)$/.test(name)
  )
}

function makeArchive() {
  const tracked = new Set(
    execFileSync('git', ['ls-files', '-z', '--', 'public/'], { encoding: 'utf8' })
      .split('\0')
      .filter(Boolean)
      .map((s) => s.slice(7)),
  )
  const files = readdirSync('dist', { recursive: true, encoding: 'utf8' })
    .map((name) => name.split(sep).join('/'))
    .sort()
    .filter((name) => {
      const item = lstatSync(join('dist', name))
      if (item.isDirectory()) return false
      if (!item.isFile() || !allowed(name, tracked)) throw Error('Unexpected offline file: ' + name)
      return true
    })
  for (const name of [...pages, ...tracked, ...requiredModels.keys()])
    if (!files.includes(name)) throw Error('Missing offline file: ' + name)
  const entries = files.map((name) => {
    const data = readFileSync(join('dist', name))
    const expected = requiredModels.get(name)
    if (expected && createHash('sha256').update(data).digest('hex') !== expected)
      throw Error('Incorrect model: ' + name)
    if (tracked.has(name) && !data.equals(publicBytes(name, readFileSync(join('public', name)))))
      throw Error('Changed public asset: ' + name)
    return { path: 'WordCut/' + name, size: data.length, crc: crc32(data) }
  })
  mkdirSync('build/offline', { recursive: true })
  const out = 'build/offline/wordcut-offline-' + pkg.version + '.zip'
  if (existsSync(out)) throw Error('Keep previous ZIP separately before building again.')
  const { local, central } = zipHeaders(entries)
  const fd = openSync(out, 'wx')
  let written = false
  try {
    files.forEach((name, i) => {
      const data = readFileSync(join('dist', name))
      if (data.length !== entries[i].size || crc32(data) !== entries[i].crc)
        throw Error('Build changed during packaging: ' + name)
      writeFileSync(fd, local[i])
      writeFileSync(fd, data)
    })
    writeFileSync(fd, central)
    written = true
  } finally {
    closeSync(fd)
    if (!written) unlinkSync(out)
  }
  console.log(out, files.length, 'files')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) makeArchive()
