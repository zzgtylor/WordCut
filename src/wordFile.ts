import { fmt, needsSpace, paragraphs, editedAt, buildPlan, type Arrangement } from './edl'
import { sequenceLength } from './sequence'
import { tr, type Language } from './i18n'
import { packWord } from './wordZip'

export type SheetWord = { index: number; start: number; end: number }
export type WordRow = { id: number; label: string; text: string; words: SheetWord[]; start: number }
export type WordSheet = { key: string; rows: WordRow[] }
// XML cannot carry lone surrogates or most C0 controls. Use the same text
// for the in-memory offsets and the serialized document.
const safe = (s: string) =>
  s.replace(/[\r\n\t]/gu, ' ').replace(/[\u0000-\u001F\uFFFE\uFFFF\p{Cs}]/gu, '\uFFFD')
const xml = (s: string) => safe(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export const mainNS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const relation = (type: string, target: string) =>
  declaration +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/${type}" Target="${target}"/></Relationships>`
const required = () =>
  new Error(
    tr(
      '请先完成原片校验，并保留至少一个带时间的词。',
      'Finish verifying the recording and keep at least one timed word.',
    ),
  )

// The key binds this copy to the exact cut and the original recordings, even
// when two takes share the same words. It never embeds media paths or hashes.
export async function makeSheet(doc: Arrangement, hashes: string[]): Promise<WordSheet> {
  if (!doc.sequence.length || doc.sequence.some((s) => !hashes[s.asset])) throw required()
  const text = JSON.stringify(
    [
      'WC1',
      doc.sequence.map((s) => [hashes[s.asset], s.start, s.end, ...(s.noBorrow ? [true] : [])]),
      doc.tokens.map((t) =>
        Object.entries(t)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    ],
    (_, v) => (typeof v === 'number' ? Math.round(v * 1e7) / 1e7 : v),
  )
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  const key = 'WC1-' + Array.from(digest.slice(0, 16), (n) => n.toString(16).padStart(2, '0')).join('')
  const plan = buildPlan(doc.tokens, sequenceLength(doc.sequence))
  const rows: WordRow[] = []
  for (const [id, p] of paragraphs(doc.tokens).entries()) {
    const words: SheetWord[] = []
    let content = ''
    for (let i = p.first; i <= p.last; i++) {
      const t = doc.tokens[i]
      if (t.deleted || t.kind !== 'word' || t.mediaOnly || !t.text.trim()) continue
      if (needsSpace(content, t.text, t.spaceBefore)) content += ' '
      const start = content.length
      content += safe(t.text)
      words.push({ index: i, start, end: content.length })
    }
    if (!words.length) continue
    const start = editedAt(plan, doc.tokens[words[0].index].start)
    const speaker = Array.from(safe(p.speaker).trim()).slice(0, 90).join('')
    const label = `[WC-${String(id + 1).padStart(3, '0')}]  ${fmt(start, true)}  ·  ${speaker || '—'}`
    rows.push({ id, label, text: content, words, start })
  }
  if (!rows.length) throw required()
  return { key, rows }
}

function run(text: string, size: number, color: string, bold = false) {
  return `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/>${bold ? '<w:b/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${xml(text)}</w:t></w:r>`
}
function line(runs: string, after: number, keep = false) {
  return `<w:p><w:pPr>${keep ? '<w:keepNext/>' : ''}<w:keepLines/><w:spacing w:after="${after}" w:line="310" w:lineRule="auto"/></w:pPr>${runs}</w:p>`
}

export function writeWord(sheet: WordSheet, lang: Language) {
  const zh = lang === 'zh'
  const top = [
    line(run('WORDCUT    /    ' + (zh ? '文稿剪辑' : 'TRANSCRIPT EDIT'), 19, '146458', true), 140, true),
    line(run(zh ? '在 Word 里剪辑' : 'Edit the transcript', 42, '162A39', true), 120, true),
    line(
      run(
        zh
          ? '删去完整的词或句子会剪掉原声，改字只更新字幕。移动整段请带上蓝绿色段落编号。标黄摘取片段，批注标记时间。'
          : 'Delete whole words to cut media. Correct spelling to edit captions. Move a full paragraph with its teal label. Highlight in yellow for clips. Add comments for time markers.',
        22,
        '334D60',
      ),
      90,
      true,
    ),
    line(
      run(
        zh
          ? '保留编号和两端校验码。保存为 .docx，回到同一工程，导入后试听确认。'
          : 'Keep labels and both codes. Save as .docx and return to the same WordCut project to review the result.',
        21,
        '334D60',
      ),
      130,
      true,
    ),
    line(run(sheet.key, 16, '526D7A'), 240, true),
  ].join('')
  const rows = sheet.rows
    .map((row) =>
      line(run(row.label, 19, '126356', true) + '<w:r><w:br/></w:r>' + run(row.text, 25, '172B38'), 235),
    )
    .join('')
  const footer = line(run('END-' + sheet.key, 16, '526D7A'), 0)
  const document =
    declaration +
    `<w:document xmlns:w="${mainNS}"><w:body>${top}${rows}${footer}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1200" w:bottom="1080" w:left="1200" w:header="600" w:footer="600" w:gutter="0"/></w:sectPr></w:body></w:document>`
  return packWord([
    {
      path: '[Content_Types].xml',
      content:
        declaration +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>',
    },
    { path: '_rels/.rels', content: relation('officeDocument', 'word/document.xml') },
    { path: 'word/document.xml', content: document },
    { path: 'word/_rels/document.xml.rels', content: relation('settings', 'settings.xml') },
    {
      path: 'word/settings.xml',
      content: declaration + `<w:settings xmlns:w="${mainNS}"><w:trackRevisions/></w:settings>`,
    },
  ])
}
