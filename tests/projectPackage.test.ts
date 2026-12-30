import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import type { Track } from '../src/project'
import {
  isPackage,
  packageDirectory,
  packProject,
  unpackProject,
  usedRecordings,
  zipHeaders,
} from '../src/projectPackage'

const document = {
  format: 'wordcut-edl',
  version: 2,
  title: '访谈',
  audio: { name: 'talk.wav', sha256: 'a'.repeat(64), duration: 1 },
  tokens: [{ start: 0, end: 1, text: 'Hello', kind: 'word' }],
}
const json = JSON.stringify(document)
const file = (name: string, text: string) => new File([text], name, { type: 'audio/wav' })
const pack = async (...files: File[]) => new File([await packProject(json, files)], 'x.wordcut.zip')

function archive(...sources: [string, string][]) {
  const { local, central } = zipHeaders(
    sources.map(([path, body]) => ({ path, size: Buffer.byteLength(body), crc: crc32(body) })),
  )
  return new File([...sources.flatMap(([, body], i) => [local[i], body]), central], 'edited.zip')
}

test('notes, loose transcripts, invalid JSON and several projects cannot select a package', async () => {
  const media: [string, string] = ['clip.wav', 'recording']
  for (const [name, content] of [
    ['notes.json', '{"title":"notes"}'],
    ['project.wordcut.json', '[]'],
    ['talk.json', '[{"text":"loose"}]'],
    ['notes.json', '{'],
    ['x.json', '{"format":"wordcut-edl"}'],
  ]) {
    const progress: number[] = []
    await assert.rejects(
      unpackProject(archive([name, content], media), undefined, (p) => progress.push(p)),
      /no WordCut project|没有 WordCut/,
    )
    assert.ok(!progress.includes(1))
  }
  await assert.rejects(
    unpackProject(archive(['project.wordcut.json', json], media, ['copy/project.wordcut.json', json])),
    /multiple WordCut|多个 WordCut/i,
  )
})

test('renamed and legacy projects survive, unrelated notes and subtitles never enter batch import', async () => {
  for (const version of [1, 2, 3, 4, 5]) {
    const text = JSON.stringify({
      ...document,
      version,
      ...(version === 5 ? { assets: [document.audio], sequence: [{ asset: 0, start: 0, end: 1 }] } : {}),
    })
    const input = archive(
      ['notes.json', '{}'],
      ['folder/renamed.JSON', text],
      ['media/talk.wav', 'audio'],
      ['words.json', '[]'],
      ['talk.SRT', 'sidecar'],
      ['talk.vtt', 'WEBVTT'],
    )
    const files = await unpackProject(input)
    assert.deepEqual(
      files.map((f) => f.name),
      ['renamed.JSON', 'talk.wav'],
    )
    assert.equal(await files[0].text(), text)
    const bytes = Buffer.from(await input.arrayBuffer())
    bytes[bytes.indexOf('sidecar')] ^= 1
    await assert.rejects(unpackProject(new File([bytes], 'bad.zip')), /damaged|损坏/)
  }
})

test('large JSON is refused before reading the body, separately from recording sizes', async () => {
  const mb = new Blob([new Uint8Array(1024 ** 2)])
  const { local, central } = zipHeaders([{ path: 'notes.json', size: 129 * mb.size, crc: 0 }])
  const tooLarge = new File([local[0], ...Array<Blob>(129).fill(mb), central], 'oversized.zip')
  await assert.rejects(unpackProject(tooLarge), /128 MiB/)
})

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
      assert.ok(to - from <= 2 ** 20, 'reading a ZIP64 directory must not materialize the video')
      const out = new Uint8Array(to - from)
      for (const { at, data } of parts)
        for (let i = Math.max(0, from - at); i < data.length && at + i < to; i++)
          out[at + i - from] = data[i]
      return new Blob([out])
    }
  }
  const sparse = new Sparse([], 'x.wordcut.zip')
  const files = await packageDirectory(sparse)
  const payload = (i: number) => sparse.slice(files[i].from, files[i].from + files[i].length)
  assert.equal(await payload(0).text(), json)
  assert.deepEqual([files[1].from, files[1].length], [parts[3].at, size])
  assert.equal(new Uint8Array(await payload(2).arrayBuffer())[0], 2)
  assert.equal(files[2].length, 20)
  // Corrupt only the ZIP64 count, the locator or one of the non-sentinel legacy counts.
  for (const i of [central.length - 98 + 24, central.length - 42 + 16, central.length - 12]) {
    central[i] ^= 1
    await assert.rejects(packageDirectory(sparse), /damaged|损坏/)
    central[i] ^= 1
  }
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
  // One changed letter in the project.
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

test('a one-byte media error is rejected before unpacked files become available', async () => {
  const payload = 'backup-content-after-the-first-recording'
  const packed = await pack(file('ok.wav', 'first recording'), file('tail.wav', payload))
  const bytes = Buffer.from(await packed.arrayBuffer())
  const at = bytes.indexOf(payload)
  assert.ok(at > 0)
  bytes[at + payload.length - 1] ^= 1
  await assert.rejects(unpackProject(new File([bytes], 'changed.wordcut.zip')), /damaged|损坏/)
})

test('unpacking checks large recordings in bounded reads with progress and cancellation', async () => {
  const size = 9 * 1024 * 1024
  const media = new File([new Uint8Array(size)], 'recording.mp4')
  const packed = await pack(media)
  const steps: number[] = []
  const files = await unpackProject(packed, undefined, (n) => steps.push(n))
  assert.equal(files[1].size, size)
  assert.ok(steps.length >= 4)
  assert.equal(steps.at(-1), 1)
  assert.ok(steps.every((n, i) => n > 0 && n <= 1 && (i === 0 || steps[i - 1] < n)))
  const controller = new AbortController()
  await assert.rejects(
    unpackProject(packed, controller.signal, (n) => {
      if (n > 0.1) controller.abort()
    }),
    { name: 'AbortError' },
  )
  await assert.rejects(unpackProject(packed, controller.signal), { name: 'AbortError' })
  const bytes = Buffer.from(await packed.arrayBuffer())
  const end = bytes.readUInt32LE(bytes.length - 6)
  bytes[end - 1] ^= 1
  await assert.rejects(unpackProject(new File([bytes], 'tail.zip')), /damaged|损坏/)
})

test('two directory entries cannot reuse the same payload or claim incompatible stored sizes', async () => {
  const bytes = Buffer.from(await (await pack(file('a.wav', 'same'), file('b.wav', 'same'))).arrayBuffer())
  const directory = bytes.readUInt32LE(bytes.length - 6)
  const next = (p: number) =>
    p + 46 + bytes.readUInt16LE(p + 28) + bytes.readUInt16LE(p + 30) + bytes.readUInt16LE(p + 32)
  const first = next(directory)
  const second = next(first)
  const overlap = Buffer.from(bytes)
  overlap.writeUInt32LE(bytes.readUInt32LE(first + 42), second + 42)
  await assert.rejects(unpackProject(new File([overlap], 'overlap.zip')), /damaged|损坏/)
  const size = Buffer.from(bytes)
  size.writeUInt32LE(1, first + 20)
  await assert.rejects(unpackProject(new File([size], 'sizes.zip')), /damaged|损坏/)
})

test('inconsistent counts, a partially consumed directory or a hidden entry cannot report success', async () => {
  const bytes = Buffer.from(await (await pack(file('track.wav', 'recording'))).arrayBuffer())
  for (const fields of [[8], [10], [8, 10]]) {
    const altered = Buffer.from(bytes)
    for (const field of fields) altered.writeUInt16LE(1, altered.length - 22 + field)
    const progress: number[] = []
    await assert.rejects(
      unpackProject(new File([altered], 'count.zip'), undefined, (n) => progress.push(n)),
      /damaged|损坏/,
    )
    assert.ok(!progress.includes(1))
  }
  const short = Buffer.from(bytes)
  const at = bytes.length - 6
  short.writeUInt32LE(bytes.readUInt32LE(at) - 1, at)
  await assert.rejects(unpackProject(new File([short], 'offset.zip')), /damaged|损坏/)
})

test('the local header agrees with the central directory for each recording', async () => {
  const bytes = Buffer.from(await (await pack(file('track.wav', 'recording'))).arrayBuffer())
  const local = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), 4)
  assert.ok(local > 0)
  for (const field of [6, 8, 14, 18, 22, 26, 30]) {
    const broken = Buffer.from(bytes)
    broken[local + field] ^= 1
    await assert.rejects(unpackProject(new File([broken], 'header.zip')), /damaged|损坏/)
  }
  const changed = Buffer.from(bytes)
  changed[changed.indexOf('recording')] ^= 1
  const progress: number[] = []
  await assert.rejects(
    unpackProject(new File([changed], 'bad.zip'), undefined, (n) => progress.push(n)),
    /damaged|损坏/,
  )
  assert.ok(!progress.includes(1))
})

test('a valid stored file with a data descriptor and archive comment can still be opened', async () => {
  const bytes = Buffer.from(await (await pack()).arrayBuffer())
  const at = bytes.readUInt32LE(bytes.length - 6)
  const descriptor = Buffer.alloc(16)
  descriptor.writeUInt32LE(0x08074b50)
  bytes.copy(descriptor, 4, 14, 26)
  bytes[6] |= 8
  bytes[at + 8] |= 8
  bytes.fill(0, 14, 26)
  const comment = Buffer.from('Notes PK\u0005\u0006 that are not another directory footer')
  bytes.writeUInt16LE(comment.length, bytes.length - 2)
  bytes.writeUInt32LE(at + 16, bytes.length - 6)
  const file = new File([bytes.subarray(0, at), descriptor, bytes.subarray(at), comment], 'desc.zip')
  const [project] = await unpackProject(file)
  assert.equal(await project.text(), json)
})

test('projectData, packProject, edlSchema and openDocument round-trip portable named versions while omitting versions referencing unbundled media', async () => {
  const { edit, initial, tokenize } = await import('../src/edl')
  const { fromTrack } = await import('../src/sequence')
  const { openDocument, partitionPortableVersions, projectData, versionScopeNote } = await import(
    '../src/project'
  )
  const { edlSchema } = await import('../src/job')
  const { versionFor } = await import('../src/studio')
  const { withLanguage } = await import('../src/i18n')

  const makeAsset = (name: string, char: string, duration: number) =>
    ({
      title: name,
      name,
      hash: char.repeat(64),
      duration,
      demo: false,
      file: file(name, 'bytes:' + name),
      buffer: {
        sampleRate: 8000,
        numberOfChannels: 1,
        length: 8000 * duration,
        duration,
        peaks: new Float32Array(8),
        read: async () => [new Float32Array(0)],
      },
    }) as Track

  const a = makeAsset('intro.wav', 'a', 5)
  const b = makeAsset('unused-broll.wav', 'b', 4)
  const c = makeAsset('outro.wav', 'c', 3)

  const tokensA = tokenize(
    [
      { text: 'First', start: 0, end: 2, speaker: 'Host' },
      { text: 'part', start: 2.5, end: 5, speaker: 'Host' },
    ],
    5,
  )
  const tokensAB = tokenize(
    [
      { text: 'First', start: 0, end: 4, speaker: 'Host' },
      { text: 'Broll', start: 5, end: 8.5, speaker: 'Guest' },
    ],
    9,
  )
  const tokensAC = tokenize(
    [
      { text: 'First', start: 0, end: 2, speaker: 'Host' },
      { text: 'Outro', start: 5, end: 7.5, speaker: 'Host' },
    ],
    8,
  )
  const currentTokens = edit(initial(tokensAC), { type: 'toggle', indices: [0] }).tokens

  const v1 = {
    name: 'Intro only',
    createdAt: 100,
    hashes: [a.hash],
    document: fromTrack(tokensA, 5),
  }
  const v2 = {
    name: 'With abandoned B-roll',
    createdAt: 200,
    hashes: [a.hash, b.hash],
    document: {
      tokens: tokensAB,
      sequence: [
        { asset: 0, start: 0, end: 5 },
        { asset: 1, start: 0, end: 4 },
      ],
    },
  }
  const v3 = {
    name: 'Intro plus outro',
    createdAt: 300,
    hashes: [a.hash, c.hash],
    document: {
      tokens: tokensAC,
      sequence: [
        { asset: 0, start: 0, end: 5 },
        { asset: 1, start: 0, end: 3 },
      ],
    },
  }

  const activeTrack = {
    ...a,
    title: 'Episode 12',
    assets: [a, b, c],
    sequence: [
      { asset: 0, start: 0, end: 5 },
      { asset: 2, start: 0, end: 3 },
    ],
  } as Track

  const partitioned = partitionPortableVersions(activeTrack, [v1, v2, v3])
  assert.deepEqual(
    partitioned.portable.map((v) => v.name),
    ['Intro only', 'Intro plus outro'],
  )
  assert.deepEqual(
    partitioned.omitted.map((v) => v.name),
    ['With abandoned B-roll'],
  )
  assert.match(withLanguage('zh', () => versionScopeNote(2, 1)), /包含 2 个历史版本.*1 个版本.*仅留在本机/)
  assert.match(
    withLanguage('en', () => versionScopeNote(2, 1)),
    /Includes 2 saved versions.*1 referencing other unbundled media stays on this device/,
  )

  const serialized = projectData(activeTrack, currentTokens, [v1, v2, v3])
  const parsed = JSON.parse(serialized)
  assert.equal(edlSchema.safeParse(parsed).success, true)

  const recordings = usedRecordings(activeTrack)
  assert.deepEqual(
    recordings.map((t) => t.name),
    ['intro.wav', 'outro.wav'],
  )
  const zipBlob = await packProject(
    serialized,
    recordings.map((t) => t.file),
  )
  const unpacked = await unpackProject(new File([zipBlob], 'episode-12.wordcut.zip'))
  assert.deepEqual(
    unpacked.map((f) => f.name),
    ['project.wordcut.json', 'intro.wav', 'outro.wav'],
  )

  const reopened = openDocument(JSON.parse(await unpacked[0].text()), a, [c])
  assert.equal(reopened.versions?.length, 2)
  assert.deepEqual(versionFor(reopened.versions![0], [a, c]).tokens, tokensA)
  assert.deepEqual(versionFor(reopened.versions![1], [a, c]).tokens, tokensAC)

  // Single-source v2 round-trip also preserves portable named versions.
  const singleJson = JSON.parse(projectData(a, tokensA, [v1, v2]))
  assert.equal(singleJson.version, 2)
  assert.equal(singleJson.versions.length, 1)
  const singleReopened = openDocument(singleJson, a)
  assert.equal(singleReopened.versions?.length, 1)
  assert.deepEqual(versionFor(singleReopened.versions![0], [a]).tokens, tokensA)

  // Partial transcripts omit all named versions and reject versions on import.
  const partialTrack = { ...a, partial: { seconds: 2, language: 'en' as const, model: 'tiny' as const } }
  const partialPartition = partitionPortableVersions(partialTrack, [v1])
  assert.equal(partialPartition.portable.length, 0)
  assert.equal(partialPartition.omitted.length, 1)
  const partialTokens = tokenize([{ text: 'First', start: 0, end: 1.5, speaker: 'Host' }], 2)
  partialTokens.push({
    kind: 'pause',
    text: '',
    start: 1.5,
    end: 5,
    speaker: 'Host',
    deleted: false,
    protected: true,
  })
  const partialDoc = JSON.parse(projectData(partialTrack, partialTokens, [v1]))
  assert.equal(partialDoc.versions, undefined)
  assert.throws(() => openDocument({ ...partialDoc, versions: [v1] }, a))

  // Tampered version hashes, unlocked >120s tails, or >10 versions are strictly rejected.
  assert.throws(() =>
    openDocument({ ...singleJson, versions: [{ ...v1, hashes: ['f'.repeat(64)] }] }, a),
  )
  const longAsset = makeAsset('long.wav', 'd', 200)
  const longTokens = tokenize([{ text: 'Opening', start: 0, end: 1, speaker: 'Host' }], 200)
  const longJson = JSON.parse(
    projectData(longAsset, longTokens, [
      { name: 'Protected tail', createdAt: 1, hashes: [longAsset.hash], document: fromTrack(longTokens, 200) },
    ]),
  )
  assert.equal(openDocument(longJson, longAsset).versions?.length, 1)
  const unlockedTail = structuredClone(longJson)
  unlockedTail.versions[0].document.tokens[1].protected = false
  assert.throws(() => openDocument(unlockedTail, longAsset))
  assert.throws(() =>
    openDocument(
      { ...singleJson, versions: Array.from({ length: 11 }, (_, i) => ({ ...v1, createdAt: i })) },
      a,
    ),
  )
})
