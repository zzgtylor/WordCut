import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync, crc32 } from 'node:zlib'
import { zipHeaders } from '../src/projectPackage'
import { packWord, wordParts } from '../src/wordZip'
import { makeSheet, writeWord } from '../src/wordFile'
import { tokenize } from '../src/edl'
import { fromTrack } from '../src/sequence'
const hash = 'a'.repeat(64)
const tokens = tokenize(
  ['Lina & <co>', 'secret', '你好。'].map((text, i) => ({
    text,
    speaker: i === 2 ? '李茜' : 'Sam',
    start: i,
    end: i + 0.8,
  })),
  3,
)
tokens[1].deleted = true
const doc = fromTrack(tokens, 3)
const sheet = () => makeSheet(doc, [hash])
const xmlName = 'word/document.xml'
test('a Word review copy is local, tracked, readable and carries no cut speech or raw media key', async () => {
  const s = await sheet()
  const { document, comments } = await wordParts(await writeWord(s, 'en'))
  assert.match(document, /w:document/)
  assert.match(document, /Lina &amp; &lt;co&gt;/)
  assert.match(document, /你好。/)
  assert.ok(document.includes(s.key))
  assert.ok(!document.includes('secret'))
  assert.ok(!document.includes(hash))
  assert.ok(!comments)
  assert.equal(s.rows.length, 2)
  assert.match(s.rows[0].label, /WC-001/)
  assert.equal(s.rows[0].words[0].index, 0)
  assert.equal(s.rows[1].words[0].index, 2)
  assert.equal(s.key, (await sheet()).key)
  assert.notEqual(s.key, (await makeSheet(doc, ['b'.repeat(64)])).key)
  assert.notEqual(
    s.key,
    (
      await makeSheet(
        fromTrack(
          tokens.map((t) => ({ ...t, deleted: false })),
          3,
        ),
        [hash],
      )
    ).key,
  )
  await assert.rejects(makeSheet(doc, ['']))
  await assert.rejects(
    makeSheet(
      fromTrack(
        tokens.map((t) => ({ ...t, deleted: true })),
        3,
      ),
      [hash],
    ),
  )
})
test('local ZIP reader accepts Word-style raw deflate with data descriptors and checks both sizes and CRC', async () => {
  const body = Buffer.from('<document>编辑</document>')
  const compressed = deflateRawSync(body)
  const make = (size = body.length, crc = crc32(body), method = 8) => {
    const { local, central } = zipHeaders([{ path: xmlName, size, crc }])
    const a = Buffer.from(local[0]),
      b = Buffer.from(central)
    a.writeUInt16LE(0x808, 6)
    a.writeUInt16LE(method, 8)
    a.fill(0, 14, 26)
    b.writeUInt16LE(0x808, 8)
    b.writeUInt16LE(method, 10)
    b.writeUInt32LE(compressed.length, 20)
    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50)
    descriptor.writeUInt32LE(crc, 4)
    descriptor.writeUInt32LE(compressed.length, 8)
    descriptor.writeUInt32LE(size, 12)
    b.writeUInt32LE(a.length + compressed.length + 16, b.length - 6)
    return new Blob([a, compressed, descriptor, b])
  }
  assert.equal((await wordParts(make())).document, body.toString())
  await assert.rejects(wordParts(make(body.length - 1)))
  await assert.rejects(wordParts(make(body.length + 1)))
  await assert.rejects(wordParts(make(1 << 27)))
  await assert.rejects(wordParts(make(body.length, 0)))
  await assert.rejects(wordParts(make(body.length, 0, 12)))
})
test('reject incomplete, duplicated, executable or ambiguous documents without fetching references', async () => {
  const pack = (names: string[], content = '<doc/>') => packWord(names.map((path) => ({ path, content })))
  const ok = await pack([xmlName, 'word/comments.xml'])
  assert.equal((await wordParts(ok)).comments, '<doc/>')
  for (const names of [
    ['doc.xml'],
    [xmlName, xmlName],
    [xmlName, 'word/vbaProject.bin'],
    [xmlName, '../x'],
    [xmlName, 'word/embeddings/hidden.dat'],
  ])
    await assert.rejects(async () => wordParts(await pack(names)))
  for (const text of ['<!DOCTYPE a><doc/>', '<!ENTITY x SYSTEM "file:///tmp/test">', '<doc>\0</doc>'])
    await assert.rejects(async () => wordParts(await pack([xmlName], text)))
  for (const bad of [
    new Blob(),
    new Blob(['PK bad']),
    ok.slice(0, -4),
    new Blob([new Uint8Array(26 * 1024 * 1024)]),
  ])
    await assert.rejects(wordParts(bad))
  const data = new Uint8Array(await ok.arrayBuffer())
  data[30 + xmlName.length] ^= 1
  await assert.rejects(wordParts(new Blob([data])))
})

test('a Word download must fit the same document size budget as a later import', async () => {
  await assert.rejects(packWord([{ path: xmlName, content: 'a'.repeat(16 * 1024 * 1024 + 1) }]))
})

test('long speaker names, lone surrogates and non-printing input survive Word XML serialization', async () => {
  const source = structuredClone(doc)
  source.tokens[0].speaker = 'x'.repeat(89) + '🎧'
  source.tokens[0].text = 'A\ud834B'
  const out = await makeSheet(source, [hash])
  const { document } = await wordParts(await writeWord(out, 'en'))
  assert.ok(out.rows[0].label.endsWith('🎧'))
  assert.ok(document.includes(out.rows[0].label))
  assert.ok(document.includes(out.rows[0].text))
  source.tokens[0].text = '\u0001'
  const hidden = await makeSheet(source, [hash])
  assert.ok(hidden.rows.every((r) => r.text.trim()))
})
