import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

test('release assembly checks version, ships only public inputs and refuses to overwrite', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wordcut release '))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const pkg = JSON.parse(await readFile('package.json', 'utf8'))
  const script = 'scripts/package-release.sh'
  const stage = join(dir, 'build/distribution')
  const run = () => spawnSync('bash', [script], { cwd: dir, encoding: 'utf8' })
  for (const path of [script, 'package.json', 'build/wordcut', 'schemas', 'examples/two-takes.json']) {
    await cp(path, join(dir, path), { recursive: true })
  }
  const verifier = 'scripts/verify-release.py'
  await cp(verifier, join(dir, verifier))
  const release = join(dir, 'build/release')
  await mkdir(release)
  const wheel = 'wordcut_studio-' + pkg.version + '-py3-none-any.whl'
  const tar = 'zzgtylor-wordcut-' + pkg.version + '.tgz'
  // This test checks selection and checksums. CI installs the real wheel in a fresh environment.
  await writeFile(join(release, 'unrelated.whl'), 'must stay private')
  const missing = run()
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /Missing release input/)
  await writeFile(join(release, wheel), 'fixture')
  await writeFile(join(dir, 'package.json'), JSON.stringify({ ...pkg, version: '0.0.0-stale' }))
  assert.match(run().stderr, /Rebuild the toolkit/)
  await writeFile(join(dir, 'package.json'), JSON.stringify(pkg))
  const rejected = run()
  assert.notEqual(rejected.status, 0, 'A plain text file cannot serve as a wheel')
  assert.match(rejected.stderr, /Invalid wheel/)
  const sampleWheel = (version, extra = '') => {
    const made = spawnSync(
      process.env.PYTHON || 'python3',
      [
        '-c',
        `
from base64 import urlsafe_b64encode
from hashlib import sha256
from sys import argv
from zipfile import ZipFile
with ZipFile(argv[1], 'w') as wheel:
    info = 'wordcut_studio-' + argv[2] + '.dist-info/'
    wheel.writestr(info+'METADATA','Name: wordcut-studio\\nVersion: '+argv[3]+'\\n')
    for key in ('WHEEL','licenses/LICENSE','top_level.txt'):
        wheel.writestr(info+key, 'fixture')
    for key in ('__init__.py','engine.mjs','py.typed','ZOD-LICENSE.txt'):
        wheel.writestr('wordcut/'+key, '' if key == 'py.typed' else 'fixture')
    if argv[4] and argv[4] != 'incorrect-digest':
        wheel.writestr(argv[4], 'unexpected')
    rows = []
    for key in wheel.namelist():
        data = wheel.read(key)
        digest = urlsafe_b64encode(sha256(data).digest()).decode().rstrip('=')
        rows.append(f'{key},sha256={digest},{len(data)}')
    rows.append(info+'RECORD,,')
    record = '\\n'.join(rows)
    if argv[4] == 'incorrect-digest':
        record = record.replace('sha256=', 'sha256=X', 1)
    wheel.writestr(info+'RECORD',record)
`,
        join(release, wheel),
        pkg.version,
        version,
        extra,
      ],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(made.status, 0, made.stderr)
  }
  sampleWheel('0.1.0')
  assert.match(run().stderr, /Wheel metadata/)
  sampleWheel(pkg.version, 'scratch.txt')
  assert.match(run().stderr, /Unexpected wheel contents/)
  sampleWheel(pkg.version, 'incorrect-digest')
  assert.match(run().stderr, /Wheel RECORD mismatch/)
  sampleWheel(pkg.version)
  for (const file of [
    'build/toolkit-engine.mjs',
    'python/wordcut/__init__.py',
    'node_modules/zod/LICENSE',
    'LICENSE',
  ]) {
    const path = join(dir, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, 'fixture')
  }
  for (const [file, problem] of [
    ['build/toolkit-engine.mjs', /Wheel differs.*engine\.mjs/],
    ['python/wordcut/__init__.py', /Wheel differs.*__init__\.py/],
    ['node_modules/zod/LICENSE', /Wheel differs.*ZOD-LICENSE/],
    ['LICENSE', /Wheel differs.*licenses\/LICENSE/],
  ]) {
    await writeFile(join(dir, file), 'changed since wheel was built')
    const stale = run()
    assert.notEqual(stale.status, 0, 'Accepted stale wheel after changing ' + file)
    assert.match(stale.stderr, problem)
    await writeFile(join(dir, file), 'fixture')
  }
  const extra = join(dir, 'build/wordcut/scratch.txt')
  await writeFile(extra, 'not intended for publication')
  assert.match(run().stderr, /Unexpected npm contents/)
  await rm(extra)
  const built = run()
  assert.equal(built.status, 0, built.stderr)
  const files = [tar, wheel, 'job-v1.schema.json', 'edl-v5.schema.json', 'two-takes.json']
  assert.deepEqual((await readdir(stage)).sort(), [...files, 'SHA256SUMS'].sort())
  const sums = await readFile(join(stage, 'SHA256SUMS'), 'utf8')
  const expected = await Promise.all(
    files.map(
      async (name) =>
        createHash('sha256')
          .update(await readFile(join(stage, name)))
          .digest('hex') +
        '  ' +
        name,
    ),
  )
  assert.deepEqual(sums.trim().split('\n').sort(), expected.sort())
  // A tar reader can stop at the last file before validating the gzip trailer.
  const original = await readFile(join(stage, tar))
  const damaged = join(dir, 'damaged.tgz')
  for (const [kind, offset] of [
    ['truncated', 0],
    ['CRC', 8],
    ['size', 4],
  ]) {
    const bytes = Buffer.from(original)
    if (offset) bytes[bytes.length - offset] ^= 1
    await writeFile(damaged, offset ? bytes : bytes.subarray(0, -8))
    const broken = spawnSync(
      process.env.PYTHON || 'python3',
      [verifier, pkg.version, join(stage, wheel), damaged],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.notEqual(broken.status, 0, 'Accepted corrupt gzip ' + kind)
    assert.match(broken.stderr, /Invalid gzip stream/)
  }
  assert.deepEqual(await readFile(join(stage, tar)), original)
  const retry = run()
  assert.notEqual(retry.status, 0)
  assert.match(retry.stderr, /already exists/)
  assert.equal(await readFile(join(stage, 'SHA256SUMS'), 'utf8'), sums)
})
