import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import { mainNS, makeSheet, writeWord } from '../src/wordFile'
import { wordParts } from '../src/wordZip'
import { fromTrack } from '../src/sequence'
import { tokenize } from '../src/edl'

test('Word reader accepts real run boundaries, deletions, moves, comments and highlights, and blocks a damaged label', async ({
  page,
}) => {
  const source = fromTrack(
    tokenize(
      ['yes', 'yes', 'Hello.', '你好。'].map((text, i) => ({
        text,
        speaker: i === 3 ? 'B' : 'A',
        start: i,
        end: i + 0.85,
      })),
      4,
    ),
    4,
  )
  const sheet = await makeSheet(source, ['A'])
  const { document } = await wordParts(await writeWord(sheet, 'en'))
  const text = '<w:t xml:space="preserve">yes yes Hello.</w:t>'
  const replacement =
    '<w:t></w:t></w:r><w:del w:id="1"><w:r><w:delText>yes </w:delText></w:r></w:del><w:commentRangeStart w:id="9"/><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>yes</w:t></w:r><w:commentRangeEnd w:id="9"/><w:r><w:t> Hello.</w:t>'
  const changed = document.replace(text, replacement)
  const comments =
    '<w:comments xmlns:w="' +
    mainNS +
    '"><w:comment w:id="9"><w:p><w:r><w:t>Join?</w:t></w:r></w:p></w:comment></w:comments>'
  const { outputFiles } = await build({
    entryPoints: ['src/wordReader.ts'],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'WordReader',
  })
  await page.addScriptTag({ content: outputFiles[0].text })
  const read = (doc: string, notes = '') =>
    page.evaluate(
      ({ doc, notes, sheet }) => {
        const parser = (window as unknown as { WordReader: typeof import('../src/wordReader') }).WordReader
        return parser.readXml(doc, notes, sheet)
      },
      { doc, notes, sheet },
    )
  expect((await read(document)).rows.map((r) => r.text)).toEqual(['yes yes Hello.', '你好。'])
  const first = (await read(changed, comments)).rows[0]
  expect(first.text).toBe('yes Hello.')
  expect(first.original).toBe('yes yes Hello.')
  expect(first.changes).toEqual([{ start: 0, end: 4, insert: '' }])
  expect(first.comments).toEqual([{ text: 'Join?', offset: 0 }])
  expect(first.highlights).toEqual([{ start: 0, end: 3 }])
  const moved = changed.replace(
    '<w:t xml:space="preserve">你好。</w:t>',
    '<w:t/></w:r><w:moveFrom w:id="8"><w:r><w:delText>原来</w:delText></w:r></w:moveFrom><w:moveTo w:id="12"><w:r><w:t>你好。</w:t></w:r></w:moveTo><w:r><w:t/>',
  )
  expect((await read(moved, comments)).rows[1].text).toBe('你好。')
  for (const invalid of [
    document.replace('WC-001', 'WC-999'),
    document.replace(sheet.key, 'unknown'),
    document.replace('END-', 'BAD-'),
    document.replace('<w:body>', '<w:body><w:altChunk/>'),
    '<invalid>',
  ]) {
    await expect(read(invalid)).rejects.toThrow()
  }
})

test('browser DOMParser and prepareWord preserve split Chinese names across multi-del tags and cut standalone fillers next to replacements', async ({
  page,
}) => {
  const { outputFiles } = await build({
    stdin: {
      contents: `export { readXml } from './src/wordReader'; export { prepareWord } from './src/wordEdits';`,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'WordBridge',
  })
  await page.addScriptTag({ content: outputFiles[0].text })
  const nameDoc = fromTrack(
    tokenize(
      ['林', '夏', '。继续'].map((text, i) => ({
        text,
        speaker: 'A',
        start: i * 0.5,
        end: (i + 1) * 0.5,
      })),
      1.5,
    ),
    1.5,
  )
  const nameSheet = await makeSheet(nameDoc, ['A'])
  const { document: nameXml } = await wordParts(await writeWord(nameSheet, 'zh'))
  for (const body of [
    '<w:del w:id="1"><w:r><w:delText>林</w:delText></w:r></w:del><w:del w:id="2"><w:r><w:delText>夏</w:delText></w:r></w:del><w:ins w:id="3"><w:r><w:t>林霞</w:t></w:r></w:ins><w:r><w:t>。继续</w:t></w:r>',
    '<w:del w:id="1"><w:r><w:delText>林</w:delText></w:r></w:del><w:del w:id="1"><w:r><w:delText>夏</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>林霞</w:t></w:r></w:ins><w:r><w:t>。继续</w:t></w:r>',
    '<w:ins w:id="1"><w:r><w:t>林霞</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>林</w:delText></w:r></w:del><w:del w:id="3"><w:r><w:delText>夏</w:delText></w:r></w:del><w:r><w:t>。继续</w:t></w:r>',
  ]) {
    const edited = nameXml.replace(
      '<w:t xml:space="preserve">林夏。继续</w:t>',
      `<w:t/></w:r>${body}<w:r><w:t/>`,
    )
    const res = await page.evaluate(
      ({ edited, nameSheet, nameDoc }) => {
        const bridge = (window as unknown as {
          WordBridge: {
            readXml: typeof import('../src/wordReader').readXml
            prepareWord: typeof import('../src/wordEdits').prepareWord
          }
        }).WordBridge
        return bridge.prepareWord(nameDoc, nameSheet, bridge.readXml(edited, '', nameSheet), [1.5])
      },
      { edited, nameSheet, nameDoc },
    )
    expect(res.removed).toBe(0)
    expect(res.total).toBeCloseTo(1.5, 5)
  }
})
