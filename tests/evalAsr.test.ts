import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
