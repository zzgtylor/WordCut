import { tr } from './i18n'
import { mainNS, type WordSheet } from './wordFile'
import { ambiguous, mismatch, type ImportedWord, type ImportedRow, type WordPatch, type WordStep } from './wordEdits'
import { wordParts } from './wordZip'

const invalid = () =>
  new Error(
    tr(
      '无法读取 Word 的文字或修订。请从原工程重新导出 .docx 并保留段落编号。',
      'Cannot read this Word text or its revisions. Export a fresh .docx and keep the paragraph labels.',
    ),
  )
function parse(xml: string, root: string) {
  // Reject entity declarations before handing anything to the XML parser.
  if (/<!\s*(?:DOCTYPE|ENTITY)|\0/i.test(xml)) throw invalid()
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const el = doc.documentElement
  if (el.localName !== root || el.namespaceURI !== mainNS || doc.getElementsByTagName('parsererror').length)
    throw invalid()
  return el
}
const all = (el: Element, name: string) => Array.from(el.getElementsByTagNameNS(mainNS, name))
const attr = (el: Element, name: string) => el.getAttributeNS(mainNS, name) ?? ''
function annotations(xml: string) {
  const map = new Map<string, string>()
  if (xml) {
    const root = parse(xml, 'comments')
    for (const comment of all(root, 'comment')) {
      const text = all(comment, 'p')
        .map((p) =>
          all(p, 't')
            .filter((t) => !t.closest('*|del, *|moveFrom'))
            .map((t) => t.textContent)
            .join(''),
        )
        .join('\n')
        .trim()
      const id = attr(comment, 'id')
      if (text && id) map.set(id, text)
    }
  }
  return map
}

type Mode = 'both' | 'old' | 'new'
function paragraph(p: Element) {
  let original = '',
    text = ''
  const changes: WordPatch[] = []
  const highlights: { start: number; end: number }[] = []
  const anchors = new Map<string, number>()
  let pending: (WordPatch & { rawSteps: WordStep[]; hadDelBeforeIns: boolean }) | undefined
  let currentStep: WordStep | undefined
  const finish = () => {
    if (pending) {
      const { rawSteps, hadDelBeforeIns: _, ...patch } = pending
      changes.push(rawSteps.length > 1 ? { ...patch, steps: rawSteps } : patch)
    }
    pending = undefined
    currentStep = undefined
  }
  function beginStep(kind: 'del' | 'ins', id: string) {
    currentStep = { kind, id, start: original.length, end: original.length, text: '' }
  }
  function append(value: string, mode: Mode, highlight: boolean) {
    if (!value) return
    if (mode === 'both') finish()
    else {
      if (mode === 'old' && pending && pending.hadDelBeforeIns && pending.insert) finish()
      pending ??= {
        start: original.length,
        end: original.length,
        insert: '',
        rawSteps: [],
        hadDelBeforeIns: mode === 'old',
      }
      if (mode === 'old' && !pending.insert) pending.hadDelBeforeIns = true
      const kind = mode === 'old' ? 'del' : 'ins'
      if (!currentStep || currentStep.kind !== kind) beginStep(kind, '')
      if (!currentStep!.text) {
        currentStep!.start = original.length
        currentStep!.end = original.length
        pending.rawSteps.push(currentStep!)
      }
      currentStep!.text += value
      if (mode === 'old') {
        pending.end += value.length
        currentStep!.end += value.length
      } else pending.insert += value
    }
    if (mode !== 'new') original += value
    if (mode === 'old') return
    const start = text.length
    text += value
    if (highlight) {
      const prev = highlights.at(-1)
      if (prev && prev.end === start) prev.end = text.length
      else highlights.push({ start, end: text.length })
    }
  }
  function visit(el: Element, mode: Mode, highlight: boolean, depth: number) {
    if (depth > 80) throw invalid()
    if (el.namespaceURI !== mainNS) {
      if (all(el, 't').length) throw invalid()
      return
    }
    let startedStep = false
    switch (el.localName) {
      case 'pPr':
      case 'rPr':
      case 'proofErr':
      case 'bookmarkStart':
      case 'bookmarkEnd':
        return
      case 'r': {
        const props = Array.from(el.children).find((c) => c.localName === 'rPr')
        highlight =
          !!props &&
          Array.from(props.children).some(
            (c) =>
              c.namespaceURI === mainNS &&
              ((c.localName === 'highlight' && attr(c, 'val') === 'yellow') ||
                (c.localName === 'shd' && attr(c, 'fill').toUpperCase() === 'FFFF00')),
          )
        break
      }
      case 't':
        append(el.textContent ?? '', mode, highlight)
        return
      case 'delText':
        append(el.textContent ?? '', 'old', false)
        return
      case 'br':
      case 'cr':
        append('\n', mode, false)
        return
      case 'tab':
        append('\t', mode, false)
        return
      case 'noBreakHyphen':
        append('‑', mode, highlight)
        return
      case 'del':
      case 'moveFrom':
        if (mode === 'new') return
        if (mode === 'both') {
          beginStep('del', attr(el, 'id'))
          startedStep = true
        }
        mode = 'old'
        break
      case 'ins':
      case 'moveTo':
        if (mode === 'old') return
        if (mode === 'both') {
          beginStep('ins', attr(el, 'id'))
          startedStep = true
        }
        mode = 'new'
        break
      case 'commentRangeStart':
      case 'commentReference': {
        const id = attr(el, 'id')
        if (mode !== 'old' && !anchors.has(id)) anchors.set(id, text.length)
        return
      }
      case 'drawing':
      case 'object':
      case 'pict':
      case 'fldSimple':
      case 'instrText':
      case 'sym':
        throw invalid()
    }
    for (const child of el.children) visit(child, mode, highlight, depth + 1)
    if (startedStep) currentStep = undefined
  }
  visit(p, 'both', false, 0)
  finish()
  return { original, text, changes, highlights, anchors }
}

export function readXml(xml: string, commentsXml: string, sheet: WordSheet): ImportedWord {
  const root = parse(xml, 'document')
  const body = all(root, 'body')
  if (
    body.length !== 1 ||
    ['altChunk', 'tbl', 'txbxContent', 'subDoc'].some((name) => all(root, name).length)
  )
    throw invalid()
  const notes = annotations(commentsXml)
  const expected = new Map(sheet.rows.map((row) => [row.id, row]))
  const rows: ImportedRow[] = []
  const seen = new Set<number>(),
    usedNotes = new Set<string>()
  let opened = false,
    closed = false
  for (const p of all(body[0], 'p')) {
    const parsed = paragraph(p)
    const line = parsed.text.trim()
    if (!line) continue
    if (!opened) {
      if (line === sheet.key) {
        opened = true
        continue
      }
      if (/^\[WC-|^WC1-|^END-WC1-/.test(line)) throw mismatch()
      continue
    }
    if (closed) throw mismatch()
    if (line === 'END-' + sheet.key) {
      closed = true
      continue
    }
    const match = /^\[WC-(\d+)\]/.exec(parsed.text)
    if (!match) throw invalid()
    const id = Number(match[1]) - 1
    const ref = expected.get(id)
    if (!ref || seen.has(id) || !parsed.text.startsWith(ref.label)) throw mismatch()
    seen.add(id)
    const start = ref.label.length + (parsed.text[ref.label.length] === '\n' ? 1 : 0)
    const text = parsed.text.slice(start)
    if (text.length > Math.max(5000, ref.text.length + 1000) || /[\r\n]/u.test(text.trim()))
      throw ambiguous(id)
    const row: ImportedRow = { id, text }
    const prefix = ref.label + '\n'
    if (parsed.original === prefix + ref.text && parsed.changes.every((c) => c.start >= prefix.length)) {
      row.original = ref.text
      row.changes = parsed.changes.map((c) => ({
        start: c.start - prefix.length,
        end: c.end - prefix.length,
        insert: c.insert,
        ...(c.steps
          ? {
              steps: c.steps.map((s) => ({
                ...s,
                start: s.start - prefix.length,
                end: s.end - prefix.length,
              })),
            }
          : {}),
      }))
    }
    row.highlights = parsed.highlights
      .filter((h) => h.end > start)
      .map((h) => ({ start: Math.max(0, h.start - start), end: h.end - start }))
    row.comments = []
    for (const [key, at] of parsed.anchors) {
      const note = notes.get(key)
      if (note && !usedNotes.has(key)) {
        usedNotes.add(key)
        row.comments.push({ offset: Math.max(0, at - start), text: note })
      }
    }
    rows.push(row)
  }
  if (!opened || !closed) throw mismatch()
  return { key: sheet.key, rows }
}

export async function readWord(file: Blob, sheet: WordSheet) {
  const parts = await wordParts(file)
  return readXml(parts.document, parts.comments, sheet)
}
