import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allowed, requiredModels } from '../scripts/offline'

test('offline ZIP only accepts the app, tracked public files and pinned local models', () => {
  const files = new Set(['NOTICE.txt', 'voice/edit.json'])
  for (const name of [
    'NOTICE.txt',
    'voice/edit.json',
    'index.html',
    'assets/editor-12345678.js',
    'assets/editor-98765432.css',
  ])
    assert.ok(allowed(name, files), name)
  for (const name of [
    '.env',
    '../assets/editor-12345678.js',
    'assets/local.js',
    'assets/secret.yml',
    'draft.mp4',
    'models/foo/private.wav',
    'voice/draft.json',
    '_routes.json',
  ])
    assert.equal(allowed(name, files), false, name)
  assert.ok(requiredModels.size > 15)
  for (const [name, hash] of requiredModels) {
    assert.ok(allowed(name, files))
    assert.match(hash, /^[a-f0-9]{64}$/)
  }
})
import { publicBytes } from '../scripts/contentPolicy'
test('only the two sample pages get the exact built-in policy', () => {
  const raw = Buffer.from('<head></head>')
  assert.equal(publicBytes('other/index.html', raw), raw)
  for (const name of ['examples/index.html', 'voice/index.html']) {
    const result = publicBytes(name, raw)
    assert.match(result.toString(), /<head>\n<meta http-equiv="Content-Security-Policy"/)
    assert.ok(!result.equals(publicBytes(name, result)))
    assert.ok(!result.equals(publicBytes(name, Buffer.from('<head><script>bad</script></head>'))))
    assert.ok(!result.equals(Buffer.from(result.toString().replace('none', 'self'))))
    assert.throws(() => publicBytes(name, Buffer.from('no head')))
  }
})
