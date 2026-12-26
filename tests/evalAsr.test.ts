import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { get, type IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import test from 'node:test'

test('a meeting without speech that ends in time is left out by name instead of stopping the preparation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wordcut-eval-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'meet'))
  const grid = (end: number) => `item [1]:
    name = "A"
    xmin = 0
    xmax = ${end}
    text = "\u5f00\u4f1a"`
  await writeFile(join(dir, 'meet/long.wav'), '')
  await writeFile(join(dir, 'meet/long.TextGrid'), grid(400))
  const args = ['--import', 'tsx', 'scripts/eval-asr.ts', 'prepare', dir]
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: 'utf8' })
  assert.equal(status, 0, stderr)
  assert.match(stdout, /long\.wav.*left out/)
  assert.match(stdout, /meeting 0 clips/)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'clips.json'), 'utf8')), [])
})

test('a limit or port that is not a whole number is refused instead of ignored', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wordcut-eval-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const command of ['prepare', 'serve'])
    for (const option of ['many', '1.5', '-1', '']) {
      const args = ['--import', 'tsx', 'scripts/eval-asr.ts', command, dir, option]
      const { status, stderr } = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000 })
      assert.equal(status, 1, command + ' ' + option)
      assert.match(stderr, /Usage: /, command + ' ' + option)
    }
})

for (const [command, ...options] of [
  ['serve', '65536'],
  ['prepare', '9007199254740992'],
  ['score', '0'],
  ['prepare', '1', '2'],
  ['serve', '0', '2'],
  ['toString'],
]) {
  test(`rejects invalid CLI arguments: ${command} <folder> ${options.join(' ')}`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'wordcut-eval-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const args = ['--import', 'tsx', 'scripts/eval-asr.ts', command, dir, ...options]
    const { status, stderr } = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000 })
    assert.equal(status, 1)
    assert.match(stderr, /Usage: /)
  })
}

test('the evaluation page gets its files on Windows and nothing else', { timeout: 60000 }, async (t) => {
  const outside = await mkdtemp(join(tmpdir(), 'wordcut-eval-'))
  const dir = join(outside, 'eval')
  await mkdir(join(dir, 'audio'), { recursive: true })
  await writeFile(join(outside, 'private.wav'), 'secret')
  await writeFile(join(dir, 'refs.json'), 'secret')
  await writeFile(join(dir, 'clips.json'), '[]')
  await writeFile(join(dir, 'audio/read-1.wav'), 'sound')
  // On Windows path.normalize turns slashes around, so the server must not use it on a request.
  // This makes it do the same here, but only for the paths of these requests.
  const windows = `import path from 'node:path'; import { syncBuiltinESMExports } from 'node:module'
    const { normalize, win32 } = path
    path.normalize = (p) => (/^\\/(clips|audio|refs)/.test(p) ? win32.normalize(p) : normalize(p))
    syncBuiltinESMExports()`
  const child = spawn(
    process.execPath,
    [
      ...['--import', 'tsx', '--import', 'data:text/javascript,' + encodeURIComponent(windows)],
      ...['scripts/eval-asr.ts', 'serve', dir, '0'],
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const ended = once(child, 'exit')
  t.after(async () => {
    child.kill()
    await ended
    await rm(outside, { recursive: true, force: true })
  })
  const [line] = await Promise.race([
    once(child.stdout, 'data'),
    ended.then(() => assert.fail('The server did not start')),
  ])
  const { port } = new URL(String(line).trim())
  assert.notEqual(port, '5199', 'a free port, so that two test runs do not meet')
  // Unlike fetch, this sends the path as it is written.
  const ask = async (path: string) => {
    const request = get({ host: '127.0.0.1', port, path })
    const [response] = (await once(request, 'response')) as [IncomingMessage]
    return [response.statusCode, await text(response)]
  }
  assert.deepEqual(await ask('/clips.json'), [200, '[]'])
  assert.deepEqual(await ask('/audio/read-1.wav'), [200, 'sound'])
  const up = [
    '/audio/../../private.wav',
    '/audio/%2e%2e/%2e%2e/private.wav',
    '/audio/..%5c..%5cprivate.wav',
  ]
  for (const path of ['/refs.json', '/audio/../refs.json', ...up, '/audio/..%2f..%2fprivate.wav'])
    assert.deepEqual(await ask(path), [404, ''], path)
})
