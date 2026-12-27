import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { appIcon, shellAsset } from '../scripts/appShell'
import { allowed } from '../scripts/offline'
test('installable apps keep relative scope and only include generated assets with known names', async () => {
  const manifest = JSON.parse(await readFile('public/manifest.webmanifest', 'utf8'))
  for (const item of ['scope', 'start_url', 'id']) assert.equal(manifest[item], './')
  assert.equal(manifest.display, 'standalone')
  for (const n of [180, 192, 512]) {
    const bytes = appIcon(n)
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG')
    assert.equal(bytes.readUInt32BE(16), n)
    assert.equal(bytes.readUInt32BE(20), n)
    assert.ok(allowed('app-icon-' + n + '.png', new Set()))
  }
  assert.ok(allowed('service-worker.js', new Set()))
  assert.ok(!allowed('service-worker.bak.js', new Set()))
  assert.equal(shellAsset('assets/index-CblwMZCQ.js'), true)
  assert.equal(shellAsset('assets/Panel-CblwMZCQ.css'), true)
  for (const skip of [
    'assets/draft.zip',
    'assets/credentials.js',
    'api/cloud/drafts',
    'voice/before.wav',
    'assets/../home.js',
    'render.html',
    'models/local.onnx',
    'ort/web.wasm',
  ])
    assert.equal(shellAsset(skip), false)
})
