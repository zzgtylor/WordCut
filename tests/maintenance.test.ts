import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'

const read = (file: string) => readFileSync(file, 'utf8')

test('maintenance and starter docs link to files present in a clean checkout', () => {
  for (const file of [
    'README.md',
    'ROADMAP.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'MAINTAINERS.md',
    'CHANGELOG.md',
    'CODE_OF_CONDUCT.md',
    'docs/developers.md',
    'docs/cloud-workspace.md',
    'docs/edit-safety.md',
    'docs/releasing.md',
  ]) {
    const markdown = read(file)
    for (const [, path] of markdown.matchAll(/\]\((\.{1,2}\/[^)\s#]+)(?:#[^)]*)?\)/g)) {
      assert.ok(
        existsSync(resolve(dirname(file), decodeURIComponent(path))),
        file + ' links to missing ' + path,
      )
    }
  }
})

test('package versions, release notes and install examples agree', () => {
  const { version } = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(lock.packages[''].version, version)
  assert.equal(lock.version, version)
  for (const file of ['CHANGELOG.md', 'README.md']) assert.ok(read(file).includes('v' + version), file)
  for (const name of [
    'zzgtylor-wordcut-' + version + '.tgz',
    'wordcut_studio-' + version + '-py3-none-any.whl',
  ]) {
    assert.ok(read('docs/developers.md').includes(name), name)
  }
})

test('the container build includes each Studio HTML entry', async () => {
  const config = (await import('../vite.config')).default
  const entries = config.build?.rolldownOptions?.input
  assert.ok(Array.isArray(entries) && entries.length)
  const allowed = read('.dockerignore').split(/\r?\n/)
  const inputs = read('Dockerfile')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('COPY '))
    .flatMap((line) => line.split(/\s+/))
  for (const file of entries) {
    assert.ok(allowed.includes('!' + file), file + ' excluded from Docker context')
    assert.ok(inputs.includes(file), file + ' missing from Docker build')
  }
})

test('the local Studio image only uses shared cloud types and declares all offline build inputs', () => {
  assert.doesNotMatch(read('src/CloudDialog.tsx'), /['"]\.\.\/cloud\//)
  const allowed = read('.dockerignore').split(/\r?\n/)
  const plugins = [...read('vite.config.ts').matchAll(/from ['"]\.\/(scripts\/[\w-]+)['"]/g)].map(
    ([, path]) => path + '.ts',
  )
  for (const file of [...plugins, 'scripts/service-worker.js', 'scripts/python-engine.mjs']) {
    assert.ok(allowed.includes('!' + file), file + ' not explicitly included in Docker context')
    assert.ok(existsSync(file), file)
  }
})
