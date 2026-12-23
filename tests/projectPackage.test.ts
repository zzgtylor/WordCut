import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import type { Track } from '../src/project'
import { isPackage, packProject, unpackProject, usedRecordings, zipHeaders } from '../src/projectPackage'

const json = JSON.stringify({ format: 'wordcut-edl', title: '访谈' })
const file = (name: string, text: string) => new File([text], name, { type: 'audio/wav' })
const pack = async (...files: File[]) => new File([await packProject(json, files)], 'x.wordcut.zip')

test('a package holds the project and the unchanged recordings with their names', async () => {
  const one = file('采访 第1天.wav', 'first recording')
  const two = file('采访 第1天.wav', 'another recording with the same name')
  const packed = await pack(one, two)
  assert.ok(isPackage(packed))
  assert.ok(!isPackage(one))
  const files = await unpackProject(packed)
  assert.deepEqual(
    files.map((f) => f.name),
    ['project.wordcut.json', '采访 第1天.wav', '采访 第1天.wav'],
  )
  assert.equal(await files[0].text(), json)
  assert.equal(await files[1].text(), await one.text())
  assert.equal(await files[2].text(), await two.text())
  assert.equal(files[1].type, 'audio/wav')
})

test('other programs can open the package, also years from now', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wordcut-package-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const names = ['../../escape.wav', 'a/b\\c:d.wav', '.hidden.wav']
  const packed = await pack(...names.map((name, i) => file(name, 'recording ' + i)))
  await writeFile(join(dir, 'x.zip'), Buffer.from(await packed.arrayBuffer()))
  const script = [
    'import json, sys, zipfile',
    'z = zipfile.ZipFile(sys.argv[1])',
    'assert z.testzip() is None',
    'print(json.dumps({n: z.read(n).decode() for n in z.namelist()}, ensure_ascii=False))',
  ].join('\n')
  const { stdout, stderr, status } = spawnSync('python3', ['-I', '-c', script, join(dir, 'x.zip')], {
    encoding: 'utf8',
  })
  assert.equal(status, 0, stderr)
  const content = JSON.parse(stdout) as Record<string, string>
  const paths = Object.keys(content)
  assert.equal(content['project.wordcut.json'], json)
  assert.equal(paths.length, 4)
  // Unpacking never writes outside of its folder.
  for (const path of paths.slice(1)) assert.match(path, /^media\/\d+\/[^/\\:.][^/\\:]*$/)
  assert.deepEqual(Object.values(content).slice(1), ['recording 0', 'recording 1', 'recording 2'])
})

test('entries above 4 GB get 64-bit sizes and can be found again', async () => {
  const size = 5 * 2 ** 30
  const entries = [
    { path: 'project.wordcut.json', size: new TextEncoder().encode(json).length, crc: crc32(json) },
    { path: 'media/1/a.mp4', size, crc: 2 },
    { path: 'media/2/b.mp4', size: 20, crc: 3 },
  ]
  const { local, central } = zipHeaders(entries)
  // Where every byte of the package comes from, without producing 5 GB.
  const parts: { at: number; data: Uint8Array; size: number }[] = []
  let total = 0
  const add = (data: Uint8Array, length = data.length) => {
    parts.push({ at: total, data, size: length })
    total += length
  }
  entries.forEach((entry, i) => {
    add(local[i])
    add(i ? new Uint8Array([i]) : new TextEncoder().encode(json), entry.size)
  })
  add(central)
  class Sparse extends File {
    override get size() {
      return total
    }
    override slice(from = 0, to = total) {
      if (to - from > 2 ** 20) return new Blob([JSON.stringify({ from, to })])
      const out = new Uint8Array(to - from)
      for (const { at, data } of parts)
        for (let i = Math.max(0, from - at); i < data.length && at + i < to; i++)
          out[at + i - from] = data[i]
      return new Blob([out])
    }
  }
  const files = await unpackProject(new Sparse([], 'x.wordcut.zip'))
  assert.equal(await files[0].text(), json)
  const { from, to } = JSON.parse(await files[1].text())
  assert.deepEqual([from, to], [parts[3].at, parts[3].at + size])
  assert.equal(new Uint8Array(await files[2].arrayBuffer())[0], 2)
  assert.equal(files[2].size, 20)
})

test('damaged, cut off and foreign archives are refused with a reason', async () => {
  const packed = await pack(file('a.wav', 'some recording'))
  const bytes = new Uint8Array(await packed.arrayBuffer())
  const open = (data: Uint8Array<ArrayBuffer>) => unpackProject(new File([data], 'x.wordcut.zip'))
  await assert.rejects(open(bytes.slice(0, bytes.length - 30)), /complete|不完整/)
  await assert.rejects(open(new Uint8Array(0)), /complete|不完整/)
  await assert.rejects(open(new TextEncoder().encode('just text, no archive at all')), /complete|不完整/)
  // An entry that points outside of the file.
  const broken = bytes.slice()
  const view = new DataView(broken.buffer)
  const directory = view.getUint32(bytes.length - 6, true)
  view.setUint32(directory + 42, 0x7fffffff, true)
  await assert.rejects(open(broken), /complete|不完整/)
  // Compressed by another program.
  const deflated = bytes.slice()
  new DataView(deflated.buffer).setUint16(directory + 10, 8, true)
  await assert.rejects(open(deflated), /compressed|重新压缩/)
  // With a password, which only the other program knows.
  const locked = bytes.slice()
  new DataView(locked.buffer).setUint16(directory + 8, 0x801, true)
  await assert.rejects(open(locked), /another program|其他软件/i)
  // One changed letter in the project. Recordings are compared by their SHA-256 later.
  const changed = bytes.slice()
  changed[new TextDecoder('latin1').decode(bytes).indexOf('wordcut-edl')] ^= 1
  await assert.rejects(open(changed), /damaged|损坏/)
  // The same content without a project.
  const other = bytes.slice()
  const text = new TextDecoder('latin1').decode(other)
  for (let i = text.indexOf('.json'); i >= 0; i = text.indexOf('.json', i + 1)) other[i + 1] = 120
  await assert.rejects(open(other), /no WordCut project|没有 WordCut/)
})

test('a project with a thousand recordings can be opened again', async () => {
  const many = Array.from({ length: 1000 }, (_, i) => file(`采访 ${i}.wav`, String(i)))
  const files = await unpackProject(await pack(...many))
  assert.equal(files.length, 1001)
  assert.equal(await files[1000].text(), '999')
  // What cannot be opened again is refused before it is saved.
  await assert.rejects(pack(...Array.from({ length: 10000 }, () => many[0])), /too many|太多/i)
})

test('a project with an extension in capitals is found and checked, too', async () => {
  const open = (crc: number) => {
    const { local, central } = zipHeaders([
      { path: 'PROJECT.WORDCUT.JSON', size: Buffer.byteLength(json), crc },
    ])
    return unpackProject(new File([local[0], json, central], 'x.wordcut.zip'))
  }
  const [project] = await open(crc32(json))
  assert.equal(await project.text(), json)
  assert.equal(project.type, 'application/json')
  await assert.rejects(open(1), /damaged|损坏/)
})

test('packing reports progress and can be canceled', async () => {
  const steps: number[] = []
  const big = new File([new Uint8Array(9 * 2 ** 20)], 'big.wav')
  await packProject(json, [big], undefined, (f) => steps.push(f))
  assert.ok(steps.length >= 2)
  assert.deepEqual(
    steps,
    [...steps].sort((a, b) => a - b),
  )
  assert.equal(steps.at(-1), 1)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(packProject(json, [big], controller.signal), { name: 'AbortError' })
})

test('the package has exactly the recordings that the project refers to', async () => {
  const asset = (name: string) => ({ name, file: file(name, name), duration: 5 }) as Track
  const assets = ['a.wav', 'b.wav', 'c.wav'].map(asset)
  const single = assets[0]
  assert.deepEqual(usedRecordings(single), [single])
  const sequence = [
    { asset: 2, start: 0, end: 1 },
    { asset: 2, start: 2, end: 3 },
  ]
  // The first one is the base of the project, also when it is not used.
  assert.deepEqual(usedRecordings({ ...single, assets, sequence } as Track), [assets[0], assets[2]])
})

test('a recording that was moved or changed is named in the error', async () => {
  class Gone extends File {
    override slice(): Blob {
      throw new DOMException('The file could not be read', 'NotReadableError')
    }
  }
  await assert.rejects(packProject(json, [new Gone(['x'], '会议.wav')]), /会议\.wav.*(?:moved|移动)/)
})
