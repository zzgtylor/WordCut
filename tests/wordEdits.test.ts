import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildPlan, edit, initial, tokenize, transcript, type Arrangement, type Token } from '../src/edl'
import { withWordPauses } from '../src/autoPause'
import { extractHighlights } from '../src/highlights'
import { withLanguage, type Language } from '../src/i18n'
import { fromTrack, sequenceLength, splitPlan, validateArrangement } from '../src/sequence'
import type { AudioSource } from '../src/source'
import { mainNS, makeSheet, writeWord } from '../src/wordFile'
import { readXml } from '../src/wordReader'
import { wordParts } from '../src/wordZip'
import { prepareWord, retainedReviewGaps, type ImportedRow, type ImportedWord } from '../src/wordEdits'
import type { Track } from '../src/project'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: 'export default {}' }
    return nextLoad(url, context)
  },
})

function demo(text = ['Keep', 'the', 'first.', 'Move', 'me.', '结束。']): Arrangement {
  const tokens: Token[] = text.map((text, i) => ({
    text,
    start: i,
    end: i + 1,
    speaker: i < 3 ? 'Amy' : i < 5 ? 'Benjamin' : 'Lin',
    deleted: false,
    kind: 'word',
  }))
  return { tokens, sequence: [{ asset: 0, start: 0, end: text.length }] }
}
async function prepare(doc = demo()) {
  const sheet = await makeSheet(doc, ['source A'])
  const rows: ImportedRow[] = sheet.rows.map(({ id, text }) => ({ id, text }))
  const input: ImportedWord = { key: sheet.key, rows }
  const duration = sequenceLength(doc.sequence)
  const review = () => prepareWord(doc, sheet, input, [duration])
  return { input, sheet, rows, doc, review }
}
test('plain Word deletion cuts media, correction keeps speech and changing paragraph order moves source spans in a single undo', async () => {
  const { input, rows, doc, review } = await prepare()
  rows[0].text = 'Keep first.'
  rows[1].text = 'Move you.'
  input.rows = [rows[1], rows[0], rows[2]]
  const result = review()
  const { next } = result
  assert.equal(result.removed, 1)
  assert.equal(result.corrections, 1)
  assert.equal(result.moved, true)
  assert.equal(transcript(next.tokens), 'Benjamin　Move you.\n\nAmy　Keep first.\n\nLin　结束。')
  assert.equal(next.tokens[1].originalText, 'me.')
  const clips = splitPlan(next.sequence, buildPlan(next.tokens, 6))
  assert.deepEqual(
    clips.map((c) => [c.start, c.end]),
    [
      [3, 5],
      [0, 1],
      [2, 3],
      [5, 6],
    ],
  )
  const applied = edit(initial(doc.tokens), { type: 'compose', document: next })
  assert.equal(applied.undo.length, 1)
  const restored = edit(applied, { type: 'undo' })
  assert.deepEqual(restored.tokens, doc.tokens)
  assert.deepEqual(edit(restored, { type: 'redo' }).tokens, next.tokens)
})
test('tracked offsets distinguish the first of two identical takes, together with another spelling correction', async () => {
  const { rows, review } = await prepare(demo(['yes', 'yes', 'keep.', '再见。']))
  rows[0].text = 'yes kept.'
  rows[0].original = 'yes yes keep.'
  rows[0].changes = [
    { start: 0, end: 4, insert: '' },
    { start: 8, end: 13, insert: 'kept.' },
  ]
  const result = review()
  assert.deepEqual(
    result.next.tokens.map((t) => t.deleted),
    [true, false, false, false],
  )
  assert.equal(result.next.tokens[2].text, 'kept.')
  assert.equal(result.next.tokens[2].originalText, 'keep.')
})
test('untracked repeated words, duplicated rows, unmatched edits and stale keys fail without changing the project', async () => {
  const { rows, review, doc, input } = await prepare(demo(['yes', 'yes', 'keep.', '再见。']))
  const copy = structuredClone(doc)
  rows[0].text = 'yes keep.'
  assert.throws(review)
  rows[0].text = 'yes yes keep. Added speech'
  assert.throws(review)
  rows[0].text = 'yes yes keep.'
  rows.push(rows[0])
  assert.throws(review)
  rows.pop()
  input.key += 'bad'
  assert.throws(review)
  assert.deepEqual(doc, copy)
})
test('a removed paragraph is a reviewed cut. Whole-recording cuts, protected words and invalid moves are blocked', async () => {
  const { input, review, rows } = await prepare()
  input.rows = rows.slice(1)
  assert.equal(review().removed, 3)
  input.rows = []
  assert.throws(review)
  const locked = demo()
  locked.tokens[0].protected = true
  const p = await prepare(locked)
  p.input.rows = p.rows.slice(1)
  assert.throws(p.review)
  p.input.rows = [p.rows[1], p.rows[0], p.rows[2]]
  assert.throws(p.review)
})
test('Chinese tracked deletions, notes and highlights map onto the edited timeline after a paragraph move', async () => {
  const { input, rows, review } = await prepare(demo(['今天', '真的', '好。', '下次', '再见。', '完。']))
  rows[0].text = '今天好。'
  rows[0].original = '今天真的好。'
  rows[0].changes = [{ start: 2, end: 4, insert: '' }]
  rows[0].highlights = [{ start: 0, end: 2 }]
  rows[0].comments = [{ offset: 2, text: '切在这里' }]
  input.rows = [rows[1], rows[0], rows[2]]
  const result = review()
  assert.deepEqual(result.highlights, [{ first: 2, last: 2 }])
  assert.equal(result.comments[0].text, '切在这里')
  assert.equal(result.comments[0].at, 3)
  const clip = extractHighlights(result.next, result.highlights)
  assert.equal(transcript(clip.tokens), 'Amy　今天')
  assert.deepEqual(clip.sequence, [{ asset: 0, start: 0, end: 1 }])
})
test('partial word replacements keep audio, deletions skip audible gaps and do not restore a hidden word', async () => {
  const same = await prepare()
  same.rows[0].text = 'Kee the first.'
  assert.equal(same.review().removed, 0)
  assert.equal(same.review().next.tokens[0].text, 'Kee')
  const d = demo()
  d.tokens[1] = { ...d.tokens[1], kind: 'pause', text: '', audible: true }
  d.tokens[4].deleted = true
  const p = await prepare(d)
  p.rows[0].text = ''
  const { next } = p.review()
  assert.equal(next.tokens[1].deleted, false)
  assert.equal(next.tokens[4].deleted, true)
  assert.equal(next.tokens[0].deleted, true)
  assert.equal(next.tokens[2].deleted, true)
})
test('a plain edit may drop multiple words. A solid highlight spans a pause but never includes unrelated words', async () => {
  const { rows, review } = await prepare(demo(['one', 'two', 'three', 'four']))
  rows[0].text = 'two'
  const result = review()
  assert.deepEqual(
    result.next.tokens.map((t) => t.deleted),
    [true, false, true, false],
  )
  assert.equal(result.removed, 2)
  const d = demo()
  d.tokens[1] = { ...d.tokens[1], kind: 'pause', text: '' }
  const p = await prepare(d)
  p.rows[0].highlights = [{ start: 0, end: p.rows[0].text.length }]
  const same = p.review()
  assert.deepEqual(same.highlights, [{ first: 0, last: 2 }])
  p.rows[0].text = ''
  const cut = p.review()
  assert.equal(cut.next.tokens[1].deleted, true)
})
test('unchanged copies preserve every token, including a previous deletion and its protected tail', async () => {
  const d = demo()
  d.tokens[0].deleted = true
  d.tokens[5].protected = true
  const { review } = await prepare(d)
  const result = review()
  assert.equal(result.changed, false)
  assert.deepEqual(result.next, d)
  assert.deepEqual(result.changes, [])
})

test('crossing an audible gap blocks the highlight clip without discarding other edits', async () => {
  const doc = demo()
  doc.tokens[1] = { ...doc.tokens[1], kind: 'pause', text: '', audible: true }
  const { rows, review } = await prepare(doc)
  rows[0].highlights = [{ start: 0, end: rows[0].text.length }]
  rows[1].text = 'Move'
  const result = review()
  assert.ok(result.clipError)
  assert.equal(result.removed, 1)
  assert.equal(result.highlights.length, 0)
})

test('moving unequal length paragraphs reports the destination even when a token index coincides', async () => {
  const doc = demo(['A', 'a', 'B', 'C', 'D'])
  doc.tokens.forEach((t, i) => {
    t.speaker = i === 0 ? '1' : String(i)
  })
  const { input, rows, review } = await prepare(doc)
  input.rows = [rows[2], rows[3], rows[1], rows[0]]
  assert.equal(review().changes.filter((c) => c.kind === 'move').length, 4)
})

test('annotations on a cleared paragraph point to its join rather than disappearing', async () => {
  const { rows, review } = await prepare()
  rows[0].text = ''
  rows[0].comments = [{ text: 'Listen to join', offset: 0 }]
  assert.equal(review().comments[0].at, 0)
})

test('aligned adjacent replacements preserve both timestamps and reject invented timing', async () => {
  const { rows, review } = await prepare()
  rows[0].text = 'Find my first.'
  assert.equal(review().removed, 0)
  assert.deepEqual(
    review()
      .next.tokens.slice(0, 2)
      .map((t) => [t.text, t.start, t.end]),
    [
      ['Find', 0, 1],
      ['my', 1, 2],
    ],
  )
  rows[0].text = 'This is an entirely new phrase.'
  assert.throws(review)
})
test('a spelling suffix keeps its timestamp, but pasted new words cannot invent source media', async () => {
  const { rows, review } = await prepare(demo(['cat', 'plays.']))
  rows[0].text = 'cats plays.'
  const result = review()
  assert.equal(result.removed, 0)
  assert.deepEqual(
    result.next.tokens.map((t) => [t.text, t.start, t.end]),
    [
      ['cats', 0, 1],
      ['plays.', 1, 2],
    ],
  )
  rows[0].text = 'cat suddenly plays.'
  assert.throws(review)
})

test('a moved paragraph reports its actual position among retained paragraphs', async () => {
  const { input, rows, review } = await prepare()
  input.rows = [rows[2], rows[0]]
  const moves = review().changes.filter((c) => c.kind === 'move')
  assert.deepEqual(
    moves.map((c) => [c.id, c.position]),
    [
      [0, 1],
      [2, 0],
    ],
  )
})

test('multiple safely tracked changes can coexist with repeated words, but a fractured timing stays intact', async () => {
  const { rows, review } = await prepare(demo(['I', 'like', 'like', 'like', 'cats.']))
  rows[0].original = rows[0].text
  rows[0].text = 'I like'
  rows[0].changes = [{ start: 2, end: 7, insert: '' }]
  const value = review()
  assert.deepEqual(
    value.next.tokens.map((t) => t.deleted),
    [false, true, false, false, false],
  )
  const one = await prepare(demo(['I like cats.', 'Hello.']))
  one.rows[0].text = 'I cats. Hello.'
  assert.equal(one.review().removed, 0)
  assert.equal(one.review().next.tokens[0].end, 1)
})

test('review strikes only the lost words and offers a separate listen at every distinct cut', async () => {
  const { rows, review } = await prepare()
  rows[0].text = 'the'
  const cuts = review().changes.filter((c) => c.kind === 'cut')
  assert.deepEqual(
    cuts.map((c) => [c.before, c.after, c.sourceIndex]),
    [
      ['Keep', 'the', 0],
      ['first.', 'the', 2],
    ],
  )
  rows[0].text = 'Keep'
  assert.deepEqual(
    review().changes.map((c) => c.before),
    ['the first.'],
  )
})

test('a spoken word may be deleted without its punctuation, in tracked or accepted text', async () => {
  for (const [words, end, remaining] of [
    [['咱们', '今天。'], '。', '咱们'],
    [['咱们', '今', '天。'], '。', '咱们'],
    [['Go', 'right', 'now.'], '.', 'Go'],
    [['Keep', 'Friday.'], '.', 'Keep'],
    [['去', '这里，', '坐。'], '，', '去'],
    [['Go', 'now,', 'please.'], ',', 'Go'],
  ] as const) {
    for (const tracked of [false, true]) {
      const { rows, review, sheet } = await prepare(demo([...words]))
      const old = rows[0].text
      const at = old.indexOf(end)
      const start = remaining.length
      rows[0].text = remaining + old.slice(at)
      if (tracked) {
        rows[0].original = old
        rows[0].changes = [{ start, end: at, insert: '' }]
      }
      const result = review()
      const count = sheet.rows[0].words.filter((w) => w.start >= start && w.start < at).length
      assert.ok(count > 0)
      assert.equal(result.removed, count)
      assert.equal(result.total, words.length - count)
      assert.equal(result.next.tokens[0].text, remaining + end)
      assert.equal(result.next.tokens[0].end, 1)
      assert.ok(result.next.tokens.slice(1, count + 1).every((t) => t.deleted))
    }
  }
})

test('sentence punctuation cannot identify which repeated take was kept. Revisions can', async () => {
  for (const [a, b] of [
    ['yes', 'yes.'],
    ['好', '好。'],
  ]) {
    const { rows, review } = await prepare(demo([a, b]))
    const old = rows[0].text
    rows[0].text = b
    assert.throws(review)
    rows[0].original = old
    rows[0].changes = [{ start: a.length, end: old.length - 1, insert: '' }]
    assert.deepEqual(
      review().next.tokens.map((t) => t.deleted),
      [false, true],
    )
    rows[0].changes = [{ start: 0, end: old.length - b.length, insert: '' }]
    assert.deepEqual(
      review().next.tokens.map((t) => t.deleted),
      [true, false],
    )
  }
})

test('a leftover mark never silently replaces speech or jumps to another paragraph', async () => {
  const example = demo(['Go', 'now.', 'Next.'])
  const twoStops = await prepare(example)
  twoStops.rows[0].text = 'Go .'
  assert.throws(twoStops.review)
  example.tokens[2].speaker = 'Lin'
  const { rows, review } = await prepare(example)
  assert.equal(rows.length, 2)
  rows[0].text = 'Go .'
  rows[0].comments = [{ offset: 3, text: 'mark' }]
  rows[0].highlights = [{ start: 3, end: 4 }]
  assert.equal(review().removed, 1)
  assert.equal(review().next.tokens[0].text, 'Go.')
  assert.equal(review().comments[0].index, 0)
  assert.deepEqual(review().highlights, [{ first: 0, last: 0 }])
  rows[0].text = '.'
  assert.throws(review)
  rows[0].text = 'Go !'
  assert.throws(review)
  rows[0].text = 'Go now'
  assert.equal(review().removed, 0)
  const protectedDoc = demo(['Go', 'now.'])
  protectedDoc.tokens[1].protected = true
  const protectedRow = await prepare(protectedDoc)
  protectedRow.rows[0].text = 'Go.'
  assert.throws(protectedRow.review)
})

test('control whitespace round-trips without rewriting original timestamps, highlights or comment anchors', async () => {
  const source = 'A\r\nB\tC & <汉> 🎧'
  const original = demo([source, 'here', 'ok.'])
  original.tokens[1].spaceBefore = true
  const { rows, review, doc, sheet } = await prepare(original)
  assert.equal(rows[0].text, 'A  B C & <汉> 🎧 here ok.')
  assert.deepEqual(review().next, doc)
  const oneLine = structuredClone(original)
  oneLine.tokens[0].text = source.replace(/[\r\n\t]/gu, ' ')
  const flat = await prepare(oneLine)
  assert.equal(flat.rows[0].text, rows[0].text)
  assert.notEqual(flat.sheet.key, sheet.key)
  rows[0].original = rows[0].text
  const i = rows[0].text.indexOf('here')
  rows[0].changes = [{ start: i, end: i + 5, insert: '' }]
  rows[0].text = rows[0].text.replace('here ', '')
  rows[0].highlights = [{ start: i, end: i + 1 }]
  rows[0].comments = [{ offset: i, text: 'mark' }]
  const result = review()
  assert.equal(result.next.tokens[0].text, source)
  assert.equal(result.removed, 1)
  assert.deepEqual(result.highlights, [{ first: 2, last: 2 }])
  assert.equal(result.comments[0].index, 2)
})

test('a correction of a single timed word cannot introduce a free-standing phrase', async () => {
  const { rows, review } = await prepare(demo(['I', 'am', 'fine.']))
  rows[0].original = rows[0].text
  rows[0].changes = [{ start: 2, end: 4, insert: 'am not really feeling' }]
  rows[0].text = 'I am not really feeling fine.'
  assert.throws(review)
})

test('an untracked repeated character can be either a correction or a whole take', async () => {
  const first = demo(['谢谢', '谢', '大家。'])
  first.tokens[2].speaker = first.tokens[0].speaker
  const { rows, review } = await prepare(first)
  const old = rows[0].text
  rows[0].text = '谢谢大家。'
  assert.throws(review, /Track Changes|修订/)
  rows[0].original = old
  rows[0].changes = [{ start: 0, end: 1, insert: '' }]
  assert.equal(review().removed, 0)
  assert.equal(review().corrections, 1)
  rows[0].changes = [{ start: 2, end: 3, insert: '' }]
  assert.deepEqual(
    review().next.tokens.map((t) => t.deleted),
    [false, true, false],
  )
})

test('accepted English word deletions preserve explicit spaces even with shared prefixes', async () => {
  for (const [words, text, index] of [
    [['Um,', 'we', 'will', 'see'], 'Um, will see', 1],
    [['the', 'theme', 'is', 'easy'], 'theme is easy', 0],
  ] as const) {
    const doc = demo([...words])
    for (const t of doc.tokens) t.speaker = 'A'
    const { rows, review } = await prepare(doc)
    rows[0].text = text
    const cut = review()
    assert.equal(cut.removed, 1)
    assert.equal(cut.next.tokens[index].deleted, true)
  }
})

test('each untracked cut must be unambiguous even when two separate phrases change', async () => {
  for (const [words, text] of [
    [['谢谢', '谢', '大家', '嗯', '今天'], '谢谢大家今天'],
    [['谢谢', '嗯', '大家', '谢', '谢谢'], '谢谢大家谢谢'],
    [['𠀀𠀀', '𠀀', '大家', '嗯', '今天'], '𠀀𠀀大家今天'],
  ] as const) {
    const doc = demo([...words])
    for (const t of doc.tokens) t.speaker = 'A'
    const { rows, review } = await prepare(doc)
    assert.equal(rows[0].text, words.join(''))
    rows[0].text = text
    assert.throws(review, /Track Changes|修订/)
  }
})

test('distinct Mandarin cuts and different non-BMP characters do not require revision marks', async () => {
  const doc = demo(['谢谢', '嗯', '大家', '啊', '今天'])
  for (const t of doc.tokens) t.speaker = 'A'
  const { rows, review } = await prepare(doc)
  rows[0].text = '谢谢大家今天'
  assert.equal(review().removed, 2)
  const other = demo(['咱们', '𠮟', '𠮠大家'])
  const revised = await prepare(other)
  revised.rows[0].text = '咱们𠮠大家'
  assert.equal(revised.review().removed, 1)
})

function ensureXmlParser() {
  if (typeof globalThis.DOMParser !== 'undefined') return
  const unescapeXml = (s: string) =>
    s
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&apos;', "'")
      .replaceAll('&amp;', '&')
  class MiniElement {
    localName: string
    namespaceURI: string
    parent: MiniElement | null
    attrs = new Map<string, string>()
    nodes: (MiniElement | string)[] = []
    constructor(localName: string, namespaceURI: string, parent: MiniElement | null) {
      this.localName = localName
      this.namespaceURI = namespaceURI
      this.parent = parent
    }
    get children(): MiniElement[] {
      return this.nodes.filter((n): n is MiniElement => typeof n !== 'string')
    }
    get textContent(): string {
      return this.nodes.map((n) => (typeof n === 'string' ? n : n.textContent)).join('')
    }
    getAttributeNS(ns: string, name: string) {
      return this.attrs.get(`${ns}|${name}`) ?? null
    }
    getElementsByTagNameNS(ns: string, name: string): MiniElement[] {
      const out: MiniElement[] = []
      const walk = (el: MiniElement) => {
        for (const c of el.children) {
          if ((ns === '*' || c.namespaceURI === ns) && (name === '*' || c.localName === name)) out.push(c)
          walk(c)
        }
      }
      walk(this)
      return out
    }
    getElementsByTagName(name: string): MiniElement[] {
      return this.getElementsByTagNameNS('*', name)
    }
    closest(selector: string): MiniElement | null {
      const names = new Set(
        selector.split(',').map((s) => s.trim().replace(/^\*\|/, '')),
      )
      for (let cur: MiniElement | null = this; cur; cur = cur.parent) {
        if (names.has(cur.localName)) return cur
      }
      return null
    }
  }
  globalThis.DOMParser = class {
    parseFromString(xml: string) {
      const cleaned = xml.replace(/^\s*<\?xml[^?]*\?>\s*/, '')
      const stack: { el: MiniElement; ns: Map<string, string> }[] = []
      let root: MiniElement | null = null
      let broken = false
      const tokenRe = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g
      let pos = 0
      for (const m of cleaned.matchAll(tokenRe)) {
        if (m.index !== pos) {
          broken = true
          break
        }
        pos += m[0].length
        if (m[5] !== undefined) {
          if (stack.length) stack.at(-1)!.el.nodes.push(unescapeXml(m[5]))
          else if (m[5].trim()) broken = true
          continue
        }
        const [, closing, rawTag, rawAttrs, selfClose] = m
        const colon = rawTag.indexOf(':')
        const prefix = colon >= 0 ? rawTag.slice(0, colon) : ''
        const local = colon >= 0 ? rawTag.slice(colon + 1) : rawTag
        if (closing) {
          const top = stack.pop()
          if (!top || top.el.localName !== local) {
            broken = true
            break
          }
          continue
        }
        const ns = new Map(stack.at(-1)?.ns ?? [])
        const attrPairs: [string, string, string][] = []
        for (const a of rawAttrs.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
          const [, k, v] = a
          const val = unescapeXml(v)
          if (k === 'xmlns') ns.set('', val)
          else if (k.startsWith('xmlns:')) ns.set(k.slice(6), val)
          else {
            const c = k.indexOf(':')
            attrPairs.push([c >= 0 ? k.slice(0, c) : '', c >= 0 ? k.slice(c + 1) : k, val])
          }
        }
        const uri = ns.get(prefix) ?? ''
        const parent = stack.at(-1)?.el ?? null
        const el = new MiniElement(local, uri, parent)
        for (const [ap, al, av] of attrPairs) el.attrs.set(`${ap ? (ns.get(ap) ?? '') : ''}|${al}`, av)
        if (parent) parent.nodes.push(el)
        else if (!root) root = el
        else broken = true
        if (!selfClose) stack.push({ el, ns })
      }
      if (broken || !root || stack.length || pos !== cleaned.length) {
        const errRoot = new MiniElement('parsererror', '', null)
        errRoot.nodes.push(new MiniElement('parsererror', '', errRoot))
        return {
          documentElement: errRoot,
          getElementsByTagName: (name: string) => errRoot.getElementsByTagName(name),
        } as unknown as Document
      }
      return {
        documentElement: root,
        getElementsByTagName: (name: string) => root!.getElementsByTagName(name),
      } as unknown as Document
    }
  } as unknown as typeof DOMParser
}

function withLang<T>(lang: Language, fn: () => T): T {
  return withLanguage(lang, fn)
}

async function roundTripXml(
  words: string[],
  rewriteBody: (bodyXml: string) => string,
  commentsXml = '',
  mutateDoc?: (doc: Arrangement) => void,
) {
  ensureXmlParser()
  const tokens: Token[] = words.map((text, i) => ({
    text,
    start: i,
    end: i + 1,
    speaker: '林主播',
    deleted: false,
    kind: 'word',
  }))
  const doc = fromTrack(tokens, words.length)
  mutateDoc?.(doc)
  const sheet = await makeSheet(doc, ['a'.repeat(64)])
  const { document } = await wordParts(await writeWord(sheet, 'zh'))
  const originalRun = `<w:t xml:space="preserve">${sheet.rows[0].text}</w:t>`
  assert.ok(document.includes(originalRun))
  const editedXml = document.replace(originalRun, `<w:t></w:t></w:r>${rewriteBody(sheet.rows[0].text)}<w:r><w:t></w:t>`)
  const imported = readXml(editedXml, commentsXml, sheet)
  return {
    doc,
    sheet,
    imported,
    review: () => prepareWord(doc, sheet, imported, [words.length]),
  }
}

test('Chinese Word tracked revisions pass all five review benchmarks: adjacent cut+replace, cross-token name with punctuation, single-token replace, shared-timing half-word delete and full delete', async () => {
  // 1. 连续删除“嗯，”并把“这是”改为“那是” (cut audio for “嗯，”, keep audio & update caption for “这是” -> “那是”)
  const case1 = await roundTripXml(
    ['嗯，', '这是', '重点。'],
    () =>
      '<w:del w:id="1"><w:r><w:delText>嗯，</w:delText></w:r></w:del>' +
      '<w:del w:id="2"><w:r><w:delText>这是</w:delText></w:r></w:del>' +
      '<w:ins w:id="3"><w:r><w:t>那是</w:t></w:r></w:ins>' +
      '<w:r><w:t>重点。</w:t></w:r>',
  )
  const r1 = case1.review()
  assert.equal(r1.removed, 1)
  assert.equal(r1.corrections, 1)
  assert.equal(r1.total, 2)
  assert.equal(r1.next.tokens[0].deleted, true)
  assert.equal(r1.next.tokens[1].deleted, false)
  assert.equal(r1.next.tokens[1].text, '那是')
  assert.equal(r1.next.tokens[1].originalText, '这是')
  assert.deepEqual(
    r1.changes.map((c) => [c.kind, c.before, c.after, !!c.sharedTiming]),
    [
      ['cut', '嗯，', '那是重点。', false],
      ['correct', '这是', '那是', false],
    ],
  )
  const applied1 = edit(initial(case1.doc.tokens), { type: 'compose', document: r1.next })
  assert.deepEqual(edit(applied1, { type: 'undo' }).tokens, case1.doc.tokens)

  // Also verify reverse order (replace “这是” -> “那是” immediately followed by deleting “嗯，”) and split del tags
  const case1Reverse = await roundTripXml(
    ['这是', '嗯，', '重点。'],
    () =>
      '<w:del w:id="1"><w:r><w:delText>这是</w:delText></w:r></w:del>' +
      '<w:ins w:id="2"><w:r><w:t>那是</w:t></w:r></w:ins>' +
      '<w:del w:id="3"><w:r><w:delText>嗯</w:delText></w:r></w:del>' +
      '<w:del w:id="4"><w:r><w:delText>，</w:delText></w:r></w:del>' +
      '<w:r><w:t>重点。</w:t></w:r>',
  )
  const r1Rev = case1Reverse.review()
  assert.equal(r1Rev.removed, 1)
  assert.equal(r1Rev.corrections, 1)
  assert.equal(r1Rev.total, 2)
  assert.equal(r1Rev.next.tokens[0].text, '那是')
  assert.equal(r1Rev.next.tokens[1].deleted, true)

  // 2. “林”“夏。”分属两个时间段，把整个“林夏”替换为“林霞”（含句末标点），以及跨词改名“林夏” -> “欧阳夏”
  const case2 = await roundTripXml(
    ['林', '夏。'],
    () =>
      '<w:del w:id="1"><w:r><w:delText>林夏</w:delText></w:r></w:del>' +
      '<w:ins w:id="2"><w:r><w:t>林霞</w:t></w:r></w:ins>' +
      '<w:r><w:t>。</w:t></w:r>',
  )
  const r2 = case2.review()
  assert.equal(r2.removed, 0)
  assert.equal(r2.corrections, 1)
  assert.equal(r2.total, 2)
  assert.equal(transcript(r2.next.tokens), '林主播　林霞。')
  assert.deepEqual(
    r2.next.tokens.map((t) => [t.text, t.start, t.end]),
    [
      ['林', 0, 1],
      ['霞。', 1, 2],
    ],
  )

  const commentsXml = `<w:comments xmlns:w="${mainNS}"><w:comment w:id="7"><w:p><w:r><w:t>确认姓名</w:t></w:r></w:p></w:comment></w:comments>`
  const case2Compound = await roundTripXml(
    ['林', '夏。', '你好。'],
    () =>
      '<w:del w:id="1"><w:r><w:delText>林夏</w:delText></w:r></w:del>' +
      '<w:ins w:id="2"><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>欧阳夏</w:t></w:r></w:ins>' +
      '<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>。</w:t></w:r>' +
      '<w:commentRangeStart w:id="7"/><w:r><w:t>你好。</w:t></w:r><w:commentRangeEnd w:id="7"/>',
    commentsXml,
  )
  const r2Compound = case2Compound.review()
  assert.equal(r2Compound.removed, 0)
  assert.equal(r2Compound.corrections, 1)
  assert.equal(r2Compound.total, 3)
  assert.equal(transcript(r2Compound.next.tokens), '林主播　欧阳夏。你好。')
  assert.deepEqual(r2Compound.highlights, [{ first: 0, last: 0 }])
  assert.equal(r2Compound.comments[0].text, '确认姓名')
  assert.equal(r2Compound.comments[0].at, 2)

  // 3. 同一例子只将“夏”改为“霞”
  const case3 = await roundTripXml(
    ['林', '夏。'],
    () =>
      '<w:r><w:t>林</w:t></w:r>' +
      '<w:del w:id="1"><w:r><w:delText>夏</w:delText></w:r></w:del>' +
      '<w:ins w:id="2"><w:r><w:t>霞</w:t></w:r></w:ins>' +
      '<w:r><w:t>。</w:t></w:r>',
  )
  const r3 = case3.review()
  assert.equal(r3.removed, 0)
  assert.equal(r3.corrections, 1)
  assert.equal(r3.total, 2)
  assert.equal(transcript(r3.next.tokens), '林主播　林霞。')

  // 4. “就是这家”共用一个时间段，只删“就是” -> 只改字幕，不猜时间剪声，并标记 sharedTiming 以引导逐字对齐
  const case4 = await roundTripXml(
    ['就是这家', '好。'],
    () => '<w:del w:id="1"><w:r><w:delText>就是</w:delText></w:r></w:del><w:r><w:t>这家好。</w:t></w:r>',
  )
  const r4 = case4.review()
  assert.equal(r4.removed, 0)
  assert.equal(r4.corrections, 1)
  assert.equal(r4.total, 2)
  assert.equal(r4.next.tokens[0].text, '这家')
  assert.equal(r4.next.tokens[0].start, 0)
  assert.equal(r4.next.tokens[0].end, 1)
  assert.equal(r4.changes.length, 1)
  assert.equal(r4.changes[0].kind, 'correct')
  assert.equal(r4.changes[0].sharedTiming, true)

  // 5. 删除整个“就是这家”时间段 -> 剪掉 1 段，2 秒变 1 秒
  const case5 = await roundTripXml(
    ['就是这家', '好。'],
    () => '<w:del w:id="1"><w:r><w:delText>就是这家</w:delText></w:r></w:del><w:r><w:t>好。</w:t></w:r>',
  )
  const r5 = case5.review()
  assert.equal(r5.removed, 1)
  assert.equal(r5.corrections, 0)
  assert.equal(r5.total, 1)
  assert.equal(r5.next.tokens[0].deleted, true)
})

test('ambiguous or protected cross-token merges are refused with specific conflict details, and preview UI distinguishes audio cuts, caption-only fixes and shared-timing alignment', async () => {
  // Single merged <w:del> across clause punctuation “嗯，这是” -> “那是” cannot safely know whether “嗯，” was meant to be cut
  const clauseAmbiguous = await roundTripXml(
    ['嗯，', '这是', '重点。'],
    () =>
      '<w:del w:id="1"><w:r><w:delText>嗯，这是</w:delText></w:r></w:del>' +
      '<w:ins w:id="2"><w:r><w:t>那是</w:t></w:r></w:ins>' +
      '<w:r><w:t>重点。</w:t></w:r>',
  )
  assert.throws(() => withLang('zh', () => clauseAmbiguous.review()), /第 1 段.*嗯，这是/)

  // Protected token cannot be merged into a cross-token compound replacement
  const lockedMerge = await roundTripXml(
    ['林', '夏。'],
    () =>
      '<w:del w:id="1"><w:r><w:delText>林夏</w:delText></w:r></w:del>' +
      '<w:ins w:id="2"><w:r><w:t>欧阳夏</w:t></w:r></w:ins>' +
      '<w:r><w:t>。</w:t></w:r>',
    '',
    (doc) => {
      doc.tokens[1].protected = true
    },
  )
  assert.throws(() => withLang('zh', () => lockedMerge.review()), /锁定|受保护|locked/i)

  // Preview UI clearly marks audio cut vs caption-only (audio kept) vs shared-timing half-word deletion + Align words button
  const { WordDialog } = await import('../src/WordDialog')
  const mixed = await roundTripXml(
    ['嗯，', '这是', '就是这家'],
    () =>
      '<w:del w:id="1"><w:r><w:delText>嗯，</w:delText></w:r></w:del>' +
      '<w:del w:id="2"><w:r><w:delText>这是</w:delText></w:r></w:del>' +
      '<w:ins w:id="3"><w:r><w:t>那是</w:t></w:r></w:ins>' +
      '<w:del w:id="4"><w:r><w:delText>就是</w:delText></w:r></w:del>' +
      '<w:r><w:t>这家</w:t></w:r>',
  )
  const review = mixed.review()
  const buffer: AudioSource = {
    duration: 3,
    numberOfChannels: 1,
    sampleRate: 8000,
    length: 24000,
    peaks: new Float32Array(32),
    async read(a, b) {
      return [new Float32Array(Math.max(0, b - a))]
    },
  }
  const track: Track = {
    title: '中文访谈',
    name: 'interview.wav',
    demo: false,
    file: new File([], 'interview.wav'),
    duration: 3,
    hash: 'a'.repeat(64),
    buffer,
    sequence: mixed.doc.sequence,
  }
  const zhHtml = withLang('zh', () =>
    renderToStaticMarkup(
      createElement(WordDialog, {
        autoPause: false,
        pauses: { threshold: 0.8, keep: 0.3 },
        doc: mixed.doc,
        track,
        assets: [track],
        files: [],
        locked: false,
        initialReview: { base: mixed.doc, plain: review, tight: review },
        align: () => '',
        close: () => {},
        done: () => {},
        apply: () => {},
      }),
    ),
  )
  assert.match(zhHtml, /剪掉原声/)
  assert.match(zhHtml, /仅改字幕 · 原声保留/)
  assert.match(zhHtml, /共用时间段/)
  assert.match(zhHtml, /逐字对齐/)

  const enHtml = withLang('en', () =>
    renderToStaticMarkup(
      createElement(WordDialog, {
        autoPause: false,
        pauses: { threshold: 0.8, keep: 0.3 },
        doc: mixed.doc,
        track,
        assets: [track],
        files: [],
        locked: false,
        initialReview: { base: mixed.doc, plain: review, tight: review },
        align: () => '',
        close: () => {},
        done: () => {},
        apply: () => {},
      }),
    ),
  )
  assert.match(enHtml, /Cut media/)
  assert.match(enHtml, /Captions only · Audio kept/)
  assert.match(enHtml, /Shared timing/i)
  assert.match(enHtml, /Align words/)
})

test('withWordPauses uses post-merge coordinates, preserves words after merged names, ignores old deletions and tightens only pauses next to newly cut words', async () => {
  ensureXmlParser()
  // Exact reproduction: 林 (0..0.5), 夏 (0.5..1.0), 静音 1.19s (1.0..2.19), 前 (2.19..2.69), 删 (2.69..3.19), 后 (3.19..3.69)
  const words = [
    { text: '林', start: 0, end: 0.5, speaker: 'A' },
    { text: '夏', start: 0.5, end: 1.0, speaker: 'A' },
    { text: '前', start: 2.19, end: 2.69, speaker: 'A' },
    { text: '删', start: 2.69, end: 3.19, speaker: 'A' },
    { text: '后', start: 3.19, end: 3.69, speaker: 'A' },
  ]
  const duration = 3.69
  const tokens = tokenize(words, duration)
  assert.equal(tokens[2].kind, 'pause')
  const doc = fromTrack(tokens, duration)
  const pcm = new Float32Array(Math.round(duration * 8000))
  for (const w of words) pcm.fill(0.15, Math.round(w.start * 8000), Math.round(w.end * 8000))
  const silentGapSource: AudioSource = {
    duration,
    numberOfChannels: 1,
    sampleRate: 8000,
    length: pcm.length,
    peaks: new Float32Array(64),
    async read(a, b) {
      return [pcm.slice(a, b)]
    },
  }
  const sheet = await makeSheet(doc, ['a'.repeat(64)])
  const { document } = await wordParts(await writeWord(sheet, 'zh'))
  const editedXml = document.replace(
    `<w:t xml:space="preserve">${sheet.rows[0].text}</w:t>`,
    '<w:t></w:t></w:r>' +
      '<w:del w:id="1"><w:r><w:delText>林夏</w:delText></w:r></w:del>' +
      '<w:ins w:id="2"><w:r><w:t>欧阳夏</w:t></w:r></w:ins>' +
      '<w:r><w:t>前</w:t></w:r>' +
      '<w:del w:id="3"><w:r><w:delText>删</w:delText></w:r></w:del>' +
      '<w:r><w:t>后</w:t></w:r><w:r><w:t></w:t>',
  )
  const imported = readXml(editedXml, '', sheet)
  const plain = prepareWord(doc, sheet, imported, [duration])
  const tight = await withWordPauses(doc, plain, silentGapSource)
  assert.doesNotThrow(() => validateArrangement(tight.next, [duration]))
  assert.equal(transcript(tight.next.tokens), 'A　欧阳夏前后')
  assert.deepEqual(
    tight.next.tokens.map((t) => [t.kind, t.text, t.deleted, t.keep]),
    [
      ['word', '欧阳夏', false, undefined],
      ['pause', '', false, undefined],
      ['word', '前', false, undefined],
      ['word', '删', true, undefined],
      ['word', '后', false, undefined],
    ],
  )
  assert.ok(Math.abs(tight.total - 3.19) < 1e-6)

  // Now add an old pre-deleted word next to an unrelated 1.19s pause, PLUS a 1.19s pause adjacent to “删”, with highlight & comment
  const wordsWithPauses = [
    { text: '旧前', start: 0, end: 0.5, speaker: 'A' },
    { text: '旧删', start: 0.5, end: 1.0, speaker: 'A' },
    { text: '林', start: 2.19, end: 2.69, speaker: 'A' },
    { text: '夏', start: 2.69, end: 3.19, speaker: 'A' },
    { text: '前', start: 4.38, end: 4.88, speaker: 'A' },
    { text: '删', start: 4.88, end: 5.38, speaker: 'A' },
    { text: '后', start: 6.57, end: 7.07, speaker: 'A' },
  ]
  const dur2 = 7.07
  const tok2 = tokenize(wordsWithPauses, dur2)
  tok2[1].deleted = true // Old deletion before Word export! tok2[2] is 1.19s pause next to old deletion
  const doc2 = fromTrack(tok2, dur2)
  const pcm2 = new Float32Array(Math.round(dur2 * 8000))
  for (const w of wordsWithPauses) pcm2.fill(0.15, Math.round(w.start * 8000), Math.round(w.end * 8000))
  const source2: AudioSource = {
    duration: dur2,
    numberOfChannels: 1,
    sampleRate: 8000,
    length: pcm2.length,
    peaks: new Float32Array(64),
    async read(a, b) {
      return [pcm2.slice(a, b)]
    },
  }
  const sheet2 = await makeSheet(doc2, ['b'.repeat(64)])
  const { document: docXml2 } = await wordParts(await writeWord(sheet2, 'zh'))
  const commentsXml2 = `<w:comments xmlns:w="${mainNS}"><w:comment w:id="5"><w:p><w:r><w:t>结尾点</w:t></w:r></w:p></w:comment></w:comments>`
  const editedXml2 = docXml2.replace(
    `<w:t xml:space="preserve">${sheet2.rows[0].text}</w:t>`,
    '<w:t></w:t></w:r>' +
      '<w:r><w:t>旧前</w:t></w:r>' +
      '<w:del w:id="1"><w:r><w:delText>林夏</w:delText></w:r></w:del>' +
      '<w:ins w:id="2"><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>欧阳夏</w:t></w:r></w:ins>' +
      '<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>前</w:t></w:r>' +
      '<w:del w:id="3"><w:r><w:delText>删</w:delText></w:r></w:del>' +
      '<w:commentRangeStart w:id="5"/><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>后</w:t></w:r><w:commentRangeEnd w:id="5"/>' +
      '<w:r><w:t></w:t>',
  )
  const plain2 = prepareWord(doc2, sheet2, readXml(editedXml2, commentsXml2, sheet2), [dur2])
  const tight2 = await withWordPauses(doc2, plain2, source2)
  assert.doesNotThrow(() => validateArrangement(tight2.next, [dur2]))
  assert.equal(transcript(tight2.next.tokens), 'A　旧前欧阳夏前后')
  // Pause next to old deletion (1.0..2.19) and pause after 林夏 (3.19..4.38) stay untouched;
  // only the pause next to newly deleted “删” (5.38..6.57) is tightened to 0.3s!
  const pauses2 = tight2.next.tokens.filter((t) => t.kind === 'pause')
  assert.deepEqual(
    pauses2.map((t) => t.keep),
    [undefined, undefined, 0.3],
  )
  assert.ok(Math.abs(tight2.total - (plain2.total - 0.89)) < 1e-6)
  assert.ok(Math.abs(tight2.comments[0].at - (plain2.comments[0].at - 0.89)) < 1e-6)
  const excerpt2 = extractHighlights(tight2.next, tight2.highlights)
  assert.doesNotThrow(() => validateArrangement(excerpt2, [dur2]))
  assert.equal(transcript(excerpt2.tokens), 'A　欧阳夏前后')
})

test('adjacent w:del tags for a split name never cut audio regardless of w:id or insertion order, while filler + replacement still cuts only the filler', async () => {
  for (const tokens of [
    ['林', '夏', '。继续'],
    ['林', '夏。', '继续'],
  ]) {
    const tail = tokens[1].endsWith('。') ? '。继续' : '。继续'
    for (const xmlBody of [
      // Different w:id, insertion after
      `<w:del w:id="1"><w:r><w:delText>林</w:delText></w:r></w:del><w:del w:id="2"><w:r><w:delText>夏</w:delText></w:r></w:del><w:ins w:id="3"><w:r><w:t>林霞</w:t></w:r></w:ins><w:r><w:t>${tail}</w:t></w:r>`,
      // Same w:id, insertion after
      `<w:del w:id="1"><w:r><w:delText>林</w:delText></w:r></w:del><w:del w:id="1"><w:r><w:delText>夏</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>林霞</w:t></w:r></w:ins><w:r><w:t>${tail}</w:t></w:r>`,
      // Insertion before, different w:id
      `<w:ins w:id="1"><w:r><w:t>林霞</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>林</w:delText></w:r></w:del><w:del w:id="3"><w:r><w:delText>夏</w:delText></w:r></w:del><w:r><w:t>${tail}</w:t></w:r>`,
      // Insertion before, same w:id
      `<w:ins w:id="1"><w:r><w:t>林霞</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>林</w:delText></w:r></w:del><w:del w:id="2"><w:r><w:delText>夏</w:delText></w:r></w:del><w:r><w:t>${tail}</w:t></w:r>`,
      // Compound surname expansion across split w:del tags (both orders)
      `<w:del w:id="1"><w:r><w:delText>林</w:delText></w:r></w:del><w:del w:id="2"><w:r><w:delText>夏</w:delText></w:r></w:del><w:ins w:id="3"><w:r><w:t>欧阳夏</w:t></w:r></w:ins><w:r><w:t>${tail}</w:t></w:r>`,
      `<w:ins w:id="1"><w:r><w:t>欧阳夏</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>林</w:delText></w:r></w:del><w:del w:id="3"><w:r><w:delText>夏</w:delText></w:r></w:del><w:r><w:t>${tail}</w:t></w:r>`,
    ]) {
      const res = (await roundTripXml(tokens, () => xmlBody)).review()
      assert.equal(res.removed, 0, `expected 0 audio cuts for ${tokens.join('|')} with ${xmlBody}`)
      assert.equal(res.total, 3)
      assert.ok(res.next.tokens.every((t) => !t.deleted))
    }

    // Shrinking two separately deleted content words into 1 char must refuse ambiguity rather than cutting “林”
    const ambiguousShrink = await roundTripXml(
      tokens,
      () =>
        `<w:del w:id="1"><w:r><w:delText>林</w:delText></w:r></w:del>` +
        `<w:del w:id="2"><w:r><w:delText>夏</w:delText></w:r></w:del>` +
        `<w:ins w:id="3"><w:r><w:t>霞</w:t></w:r></w:ins>` +
        `<w:r><w:t>${tail}</w:t></w:r>`,
    )
    assert.throws(() => ambiguousShrink.review())
  }
})

for (const [a, b, value] of [
  ['额', '尔古纳', '额尔古纳市'],
  ['啊', '明', '阿明哥'],
  ['嗯，', '这是', '嗯，是'],
  ['林', '夏', '林霞'],
  ['金', '额', '钱'],
]) {
  test('adjacent revisions preserve speech or report ambiguity ' + value, async () => {
    const doc = fromTrack(
      tokenize(
        [a, b, '继续'].map((text, start) => ({ text, start, end: start + 1, speaker: 'A' })),
        3,
      ),
      3,
    )
    const sheet = await makeSheet(doc, ['a'.repeat(64)])
    const row = sheet.rows[0]
    const end = a.length + b.length
    for (const id of ['1', '2'])
      for (const split of [false, true]) {
        const left = { kind: 'del' as const, id: '1', start: 0, end: a.length, text: a }
        const right = { kind: 'del' as const, id, start: a.length, end, text: b }
        const changes: import('../src/wordEdits').WordPatch[] = split
          ? [
              {
                start: 0,
                end: a.length,
                insert: value,
                steps: [left, { kind: 'ins', id: '3', start: a.length, end: a.length, text: value }],
              },
              { start: a.length, end, insert: '' },
            ]
          : [
              {
                start: 0,
                end,
                insert: value,
                steps: [left, right, { kind: 'ins', id: '3', start: end, end, text: value }],
              },
            ]
        let review
        try {
          review = prepareWord(
            doc,
            sheet,
            { key: sheet.key, rows: [{ id: row.id, original: row.text, text: value + '继续', changes }] },
            [3],
          )
        } catch (e) {
          assert.match(String(e), /第 1 段|Paragraph 1/i)
          continue
        }
        assert.equal(review.removed, 0)
        assert.equal(review.total, 3)
      }
  })
}

test('independent filler deletion followed by two corrections cuts only the filler', async () => {
  const doc = fromTrack(
    tokenize(
      ['嗯，', '这是', '林', '夏'].map((text, start) => ({ text, start, end: start + 1, speaker: 'A' })),
      4,
    ),
    4,
  )
  const sheet = await makeSheet(doc, ['a'.repeat(64)])
  const changes: import('../src/wordEdits').WordPatch[] = [
    {
      start: 0,
      end: 4,
      insert: '那是',
      steps: [
        { kind: 'del', id: '1', start: 0, end: 2, text: '嗯，' },
        { kind: 'del', id: '2', start: 2, end: 4, text: '这是' },
        { kind: 'ins', id: '3', start: 4, end: 4, text: '那是' },
      ],
    },
    { start: 4, end: 6, insert: '欧阳夏' },
  ]
  const review = prepareWord(
    doc,
    sheet,
    { key: sheet.key, rows: [{ id: 0, original: sheet.rows[0].text, text: '那是欧阳夏', changes }] },
    [4],
  )
  assert.deepEqual([review.removed, review.corrections, review.total], [1, 2, 3])
  assert.deepEqual(
    review.next.tokens.filter((t) => t.deleted).map((t) => t.text),
    ['嗯，'],
  )
})

for (const [prefix, insert] of [
  ['金', '经费，'],
  ['名', '人数，'],
])
  for (const seconds of [0.26, 1])
    test('compound ending in 额 retains every clock ' + prefix + seconds, async () => {
      const duration = 3 * seconds
      const doc = fromTrack(
        tokenize(
          [prefix, '额，', '不能变。'].map((text, i) => ({
            text,
            start: i * seconds,
            end: (i + 1) * seconds,
            speaker: 'A',
          })),
          duration,
        ),
        duration,
      )
      const sheet = await makeSheet(doc, ['a'.repeat(64)])
      for (const changes of [
        [
          { start: 0, end: 1, insert },
          { start: 1, end: 3, insert: '' },
        ],
        [{ start: 0, end: 3, insert }],
      ]) {
        const row = { id: 0, original: sheet.rows[0].text, text: insert + '不能变。', changes }
        const review = prepareWord(doc, sheet, { key: sheet.key, rows: [row] }, [duration])
        assert.equal(review.removed, 0)
        assert.equal(review.total, duration)
        assert.deepEqual(
          review.next.tokens.map((t) => [t.start, t.end]),
          doc.tokens.map((t) => [t.start, t.end]),
        )
        assert.equal(review.next.tokens.map((t) => t.text).join(''), row.text)
      }
    })

for (const [seconds, gap] of [
  [1, 0.21],
  [1, 0.25],
  [1, 0.4],
  [0.26, 0.24],
]) {
  test('a short pause inside 金额 retains both clocks ' + seconds + '/' + gap, async () => {
    const duration = seconds * 3 + gap
    const doc = fromTrack(
      tokenize(
        ['金', '额，', '不能变。'].map((text, i) => ({
          text,
          start: i * seconds + (i ? gap : 0),
          end: (i + 1) * seconds + (i ? gap : 0),
          speaker: 'A',
        })),
        duration,
      ),
      duration,
    )
    const sheet = await makeSheet(doc, ['a'.repeat(64)])
    for (const changes of [
      [
        { start: 0, end: 1, insert: '经费，' },
        { start: 1, end: 3, insert: '' },
      ],
      [{ start: 0, end: 3, insert: '经费，' }],
    ]) {
      const row = { id: 0, original: sheet.rows[0].text, text: '经费，不能变。', changes }
      const review = prepareWord(doc, sheet, { key: sheet.key, rows: [row] }, [duration])
      assert.equal(review.removed, 0)
      assert.equal(review.total, duration)
      assert.deepEqual(
        review.next.tokens.map((t) => [t.start, t.end]),
        doc.tokens.map((t) => [t.start, t.end]),
      )
      assert.equal(review.next.tokens.map((t) => t.text).join(''), row.text)
    }
  })
}

for (const [a, b, value, tail] of [
  ['唢', '呐，', '喇叭，', '吹得好。'],
  ['天', '啊，', '天哪，', '真棒。'],
]) {
  for (const seconds of [1, 0.26])
    for (const gap of [0, 0.25]) {
      test('compound revision ' + a + b + ' ' + seconds + '/' + gap, async () => {
        const duration = seconds * 3 + gap
        const doc = fromTrack(
          tokenize(
            [a, b, tail].map((text, i) => ({
              text,
              start: i * seconds + (i ? gap : 0),
              end: (i + 1) * seconds + (i ? gap : 0),
              speaker: 'A',
            })),
            duration,
          ),
          duration,
        )
        const sheet = await makeSheet(doc, ['a'.repeat(64)])
        for (const changes of [
          [
            { start: 0, end: 1, insert: value },
            { start: 1, end: 3, insert: '' },
          ],
          [{ start: 0, end: 3, insert: value }],
        ]) {
          const row = { id: 0, original: sheet.rows[0].text, text: value + tail, changes }
          const review = prepareWord(doc, sheet, { key: sheet.key, rows: [row] }, [duration])
          assert.equal(review.removed, 0)
          assert.equal(review.total, duration)
          assert.deepEqual(
            review.next.tokens.map((t) => [t.start, t.end]),
            doc.tokens.map((t) => [t.start, t.end]),
          )
          assert.equal(review.next.tokens.map((t) => t.text).join(''), row.text)
        }
      })
    }
}

test('a real pause survives a distributed correction, and a short ambiguous shrink cannot cut speech', async () => {
  for (const gap of [0, 0.75]) {
    const duration = 3 + gap
    const doc = fromTrack(
      tokenize(
        ['唢', '呐，', '吹得好。'].map((text, i) => ({
          text,
          start: i + (i ? gap : 0),
          end: i + 1 + (i ? gap : 0),
          speaker: 'A',
        })),
        duration,
      ),
      duration,
    )
    const sheet = await makeSheet(doc, ['a'.repeat(64)])
    const original = sheet.rows[0].text
    function review(insert: string) {
      const row = {
        id: 0,
        original,
        text: insert + '吹得好。',
        changes: [
          { start: 0, end: 1, insert },
          { start: 1, end: 3, insert: '' },
        ],
      }
      return prepareWord(doc, sheet, { key: sheet.key, rows: [row] }, [duration])
    }
    const result = review('喇叭，')
    assert.equal(result.removed, 0)
    assert.equal(result.total, duration)
    assert.deepEqual(
      result.next.tokens.map((t) => [t.kind, t.start, t.end]),
      doc.tokens.map((t) => [t.kind, t.start, t.end]),
    )
    if (!gap) assert.throws(() => review('笛，'), /第 1 段|Paragraph 1/i)
  }
})

for (const [a, b, tail, start, insert] of [
  ['吹唢', '呐，', '吹得好。', 1, '喇叭'],
  ['somebody', 'um,', 'next.', 4, 'one else'],
] as const) {
  for (const punctuation of [false, true]) {
    test('inside adjacent revision ' + a + ' ' + punctuation, async () => {
      const doc = fromTrack(
        tokenize(
          [a, b, tail].map((text, i) => ({ text, start: i, end: i + 1, speaker: 'A' })),
          3,
        ),
        3,
      )
      const sheet = await makeSheet(doc, ['a'.repeat(64)])
      const original = sheet.rows[0].text
      const middle = original.indexOf(b)
      const end = middle + b.length - (punctuation ? 0 : 1)
      const value = insert + (punctuation ? b.slice(-1) : '')
      const text = original.slice(0, start) + value + original.slice(end)
      const del = (start: number, end: number, id: string) => ({
        kind: 'del' as const,
        id,
        start,
        end,
        text: original.slice(start, end),
      })
      const left = del(start, middle, '1'),
        right = del(middle, end, '2')
      const ins = (at: number) => ({ kind: 'ins' as const, id: '3', start: at, end: at, text: value })
      for (const changes of [
        [
          { start, end: middle, insert: value, steps: [left, ins(middle)] },
          { start: middle, end, insert: '', steps: [right] },
        ],
        [{ start, end, insert: value, steps: [left, right, ins(end)] }],
      ]) {
        const review = prepareWord(
          doc,
          sheet,
          { key: sheet.key, rows: [{ id: 0, original, text, changes }] },
          [3],
        )
        assert.equal(review.removed, 0)
        assert.equal(review.total, 3)
        assert.deepEqual(
          review.next.tokens.map((t) => [t.start, t.end]),
          [
            [0, 1],
            [1, 2],
            [2, 3],
          ],
        )
        assert.equal((await makeSheet(review.next, ['a'.repeat(64)])).rows[0].text, text)
      }
    })
  }
}

test('a partial change cannot prove an independent suffix cut when the replacement shrinks', async () => {
  const doc = fromTrack(
    tokenize(
      ['吹唢', '呐，', '吹得好。'].map((text, i) => ({ text, start: i, end: i + 1, speaker: 'A' })),
      3,
    ),
    3,
  )
  const sheet = await makeSheet(doc, ['a'.repeat(64)])
  const original = sheet.rows[0].text
  const changes = [
    { start: 1, end: 2, insert: '笛，' },
    { start: 2, end: 4, insert: '' },
  ]
  assert.throws(
    () =>
      prepareWord(
        doc,
        sheet,
        { key: sheet.key, rows: [{ id: 0, original, text: '吹笛，吹得好。', changes }] },
        [3],
      ),
    /第 1 段|Paragraph 1/i,
  )
})

test('separate deletion steps before insertion cannot cut an ambiguous partial word', async () => {
  const doc = fromTrack(
    tokenize(
      ['吹唢', '呐，', '吹得好。'].map((text, i) => ({ text, start: i, end: i + 1, speaker: 'A' })),
      3,
    ),
    3,
  )
  const sheet = await makeSheet(doc, ['a'.repeat(64)])
  const original = sheet.rows[0].text
  const changes: ImportedRow['changes'] = [
    {
      start: 1,
      end: 4,
      insert: '笛，',
      steps: [
        { kind: 'del', id: '1', start: 1, end: 2, text: '唢' },
        { kind: 'del', id: '2', start: 2, end: 4, text: '呐，' },
        { kind: 'ins', id: '3', start: 4, end: 4, text: '笛，' },
      ],
    },
  ]
  assert.throws(
    () =>
      prepareWord(
        doc,
        sheet,
        { key: sheet.key, rows: [{ id: 0, original, text: '吹笛，吹得好。', changes }] },
        [3],
      ),
    /第 1 段|Paragraph 1/i,
  )
})

test('multi-step compound suffix rewrite (吹唢|呐， -> 吹笛，) never cuts audio as a filler', async () => {
  const doc = fromTrack(
    tokenize(
      ['吹唢', '呐，', '吹得好。'].map((text, i) => ({ text, start: i, end: i + 1, speaker: 'A' })),
      3,
    ),
    3,
  )
  const sheet = await makeSheet(doc, ['a'.repeat(64)])
  const original = sheet.rows[0].text
  const d1 = { kind: 'del' as const, id: '1', start: 0, end: 2, text: '吹唢' }
  const d2 = { kind: 'del' as const, id: '2', start: 2, end: 4, text: '呐，' }
  const insAt = (at: number) => ({ kind: 'ins' as const, id: '3', start: at, end: at, text: '吹笛，' })

  const single = prepareWord(
    doc,
    sheet,
    {
      key: sheet.key,
      rows: [{ id: 0, original, text: '吹笛，吹得好。', changes: [{ start: 0, end: 4, insert: '吹笛，' }] }],
    },
    [3],
  )
  assert.equal(single.removed, 0)
  assert.equal(single.total, 3)

  const multiStepCases: NonNullable<ImportedRow['changes']>[] = [
    [
      { start: 0, end: 2, insert: '吹笛，', steps: [d1, insAt(2)] },
      { start: 2, end: 4, insert: '', steps: [d2] },
    ],
    [{ start: 0, end: 4, insert: '吹笛，', steps: [d1, d2, insAt(4)] }],
    [{ start: 0, end: 4, insert: '吹笛，', steps: [insAt(0), d1, d2] }],
  ]
  for (const changes of multiStepCases) {
    assert.throws(
      () =>
        prepareWord(
          doc,
          sheet,
          { key: sheet.key, rows: [{ id: 0, original, text: '吹笛，吹得好。', changes }] },
          [3],
        ),
      /第 1 段|Paragraph 1/i,
    )
  }

  for (const [parts, ins, nextText] of [
    [['学唢', '呐，', '很有趣。'], '学笛，', '学笛，很有趣。'],
    [['请吹唢', '呐，', '吹得好。'], '请吹笛，', '请吹笛，吹得好。'],
  ] as const) {
    const d = fromTrack(tokenize(parts.map((text, i) => ({ text, start: i, end: i + 1, speaker: 'A' })), 3), 3)
    const s = await makeSheet(d, ['a'.repeat(64)])
    const p0 = parts[0].length
    const p1 = p0 + parts[1].length
    const del1 = { kind: 'del' as const, id: '1', start: 0, end: p0, text: parts[0] }
    const del2 = { kind: 'del' as const, id: '2', start: p0, end: p1, text: parts[1] }
    const insertAt = (at: number) => ({ kind: 'ins' as const, id: '3', start: at, end: at, text: ins })
    for (const changes of [
      [
        { start: 0, end: p0, insert: ins, steps: [del1, insertAt(p0)] },
        { start: p0, end: p1, insert: '', steps: [del2] },
      ],
      [{ start: 0, end: p1, insert: ins, steps: [del1, del2, insertAt(p1)] }],
      [{ start: 0, end: p1, insert: ins, steps: [insertAt(0), del1, del2] }],
    ] as NonNullable<ImportedRow['changes']>[]) {
      assert.throws(
        () => prepareWord(d, s, { key: s.key, rows: [{ id: 0, original: s.rows[0].text, text: nextText, changes }] }, [3]),
        /第 1 段|Paragraph 1/i,
      )
    }
  }
})

test('cross-pause multi-step mixed edit and protected or overlapping words are refused safely', async () => {
  const hash = ['0'.repeat(64)]
  const gapped = fromTrack(
    tokenize(
      [
        { text: '不要', start: 0, end: 0.4, speaker: 'S1' },
        { text: '林', start: 2.4, end: 2.7, speaker: 'S1' },
        { text: '去', start: 2.7, end: 3.0, speaker: 'S1' },
      ],
      3.2,
    ),
    3.2,
  )
  const gappedSheet = await makeSheet(gapped, hash)
  assert.throws(
    () =>
      prepareWord(
        gapped,
        gappedSheet,
        {
          key: gappedSheet.key,
          rows: [
            {
              id: 0,
              original: gappedSheet.rows[0].text,
              text: '欧阳明去',
              changes: [
                {
                  start: 0,
                  end: 3,
                  insert: '欧阳明',
                  steps: [
                    { kind: 'del', id: '1', start: 0, end: 2, text: '不要' },
                    { kind: 'del', id: '2', start: 2, end: 3, text: '林' },
                    { kind: 'ins', id: '3', start: 3, end: 3, text: '欧阳明' },
                  ],
                },
              ],
            },
          ],
        },
        [3.2],
      ),
    /第 1 段|Paragraph 1/i,
  )

  for (const secondStart of [0.4, 0.35]) {
    const tokens = tokenize(
      [
        { text: '不要', start: 0, end: 0.4, speaker: 'S1' },
        { text: '林', start: secondStart, end: 0.7, speaker: 'S1' },
        { text: '去', start: 0.7, end: 1.0, speaker: 'S1' },
      ],
      1.0,
    )
    if (secondStart === 0.4) tokens[0].protected = true
    const doc = fromTrack(tokens, 1.0)
    const sheet = await makeSheet(doc, hash)
    for (const [end, insert] of [
      [2, '必须'],
      [3, '欧阳明'],
    ] as const) {
      assert.throws(
        () =>
          prepareWord(
            doc,
            sheet,
            {
              key: sheet.key,
              rows: [
                {
                  id: 0,
                  original: sheet.rows[0].text,
                  text: insert + sheet.rows[0].text.slice(end),
                  changes: [{ start: 0, end, insert }],
                },
              ],
            },
            [1.0],
          ),
        /锁定|重叠|locked|overlapping/i,
      )
    }
  }
})

test('unpunctuated Chinese followed by a filler-like suffix refuses multi-step rewrites even when punctuation changes or drops', async () => {
  const hash = ['a'.repeat(64)]
  for (const [parts, insert] of [
    [['我的天', '啊，', '太棒了。'], '天哪！'],
    [['我的天', '啊，', '太棒了。'], '天哪'],
    [['总打', '呃，', '怎么办？'], '打嗝！'],
    [['他在咿', '唔，', '听不清。'], '他在哼。'],
    [['吹唢', '呐，', '好听。'], '吹笛'],
  ] as const) {
    const doc = fromTrack(
      tokenize(
        parts.map((text, i) => ({ text, start: i, end: i + 1, speaker: 'A' })),
        3,
      ),
      3,
    )
    const sheet = await makeSheet(doc, hash)
    const original = sheet.rows[0].text
    const split = parts[0].length
    const end = split + parts[1].length
    const d1 = { kind: 'del' as const, id: '1', start: 0, end: split, text: parts[0] }
    const d2 = { kind: 'del' as const, id: '2', start: split, end, text: parts[1] }
    const ins = (at: number) => ({ kind: 'ins' as const, id: '3', start: at, end: at, text: insert })
    for (const changes of [
      [{ start: 0, end, insert, steps: [d1, d2, ins(end)] }],
      [{ start: 0, end, insert, steps: [ins(0), d1, d2] }],
      [
        { start: 0, end: split, insert, steps: [d1, ins(split)] },
        { start: split, end, insert: '', steps: [d2] },
      ],
    ] as NonNullable<ImportedRow['changes']>[]) {
      assert.throws(
        () =>
          prepareWord(
            doc,
            sheet,
            { key: sheet.key, rows: [{ id: 0, original, text: insert + parts[2], changes }] },
            [3],
          ),
        /第 1 段|Paragraph 1/i,
      )
    }
  }
})

test('split filler deletion plus replacement refuses locked or overlapping targets and cross-pause DID refuses consistently', async () => {
  const hash = ['a'.repeat(64)]
  for (const variant of ['unlocked', 'locked', 'overlap'] as const) {
    const tokens = tokenize(
      ['嗯，', '抹茶', '甜点。'].map((text, i) => ({
        text,
        start: i === 2 && variant === 'overlap' ? 1.9 : i,
        end: i + 1,
        speaker: 'A',
      })),
      3,
    )
    if (variant === 'locked') tokens[1].protected = true
    const doc = fromTrack(tokens, 3)
    const sheet = await makeSheet(doc, hash)
    const original = sheet.rows[0].text
    const d1 = { kind: 'del' as const, id: '1', start: 0, end: 2, text: '嗯，' }
    const d2 = { kind: 'del' as const, id: '2', start: 2, end: 4, text: '抹茶' }
    const ins = (at: number) => ({ kind: 'ins' as const, id: '3', start: at, end: at, text: '龙井' })
    for (const changes of [
      [{ start: 0, end: 4, insert: '龙井', steps: [d1, d2, ins(4)] }],
      [{ start: 0, end: 4, insert: '龙井', steps: [ins(0), d1, d2] }],
    ] as NonNullable<ImportedRow['changes']>[]) {
      const run = () =>
        prepareWord(
          doc,
          sheet,
          { key: sheet.key, rows: [{ id: 0, original, text: '龙井甜点。', changes }] },
          [3],
        )
      if (variant === 'unlocked') {
        const res = run()
        assert.equal(res.removed, 1)
        assert.equal(res.total, 2)
        assert.equal(res.next.tokens[1].text, '龙井')
      } else {
        assert.throws(run, /锁定|重叠|locked|overlapping/i)
      }
    }
  }

  const gapped = fromTrack(
    tokenize(
      [
        { text: '不要', start: 0, end: 1, speaker: 'S' },
        { text: '林', start: 3, end: 4, speaker: 'S' },
        { text: '去。', start: 4, end: 5, speaker: 'S' },
      ],
      5,
    ),
    5,
  )
  const gappedSheet = await makeSheet(gapped, hash)
  assert.throws(
    () =>
      prepareWord(
        gapped,
        gappedSheet,
        {
          key: gappedSheet.key,
          rows: [
            {
              id: 0,
              original: gappedSheet.rows[0].text,
              text: '欧阳明去。',
              changes: [
                {
                  start: 0,
                  end: 2,
                  insert: '欧阳明',
                  steps: [
                    { kind: 'del', id: '1', start: 0, end: 2, text: '不要' },
                    { kind: 'ins', id: '3', start: 2, end: 2, text: '欧阳明' },
                  ],
                },
                {
                  start: 2,
                  end: 3,
                  insert: '',
                  steps: [{ kind: 'del', id: '2', start: 2, end: 3, text: '林' }],
                },
              ],
            },
          ],
        },
        [5],
      ),
    /第 1 段|Paragraph 1/i,
  )
})

test('retainedReviewGaps selects only kept needsGapReview pauses between newly dropped tokens', async () => {
  const words = [
    { text: 'Keep', start: 0, end: 0.5, speaker: 'A' },
    { text: 'old', start: 1.1, end: 1.5, speaker: 'A', reviewBefore: true },
    { text: 'cutA', start: 2.1, end: 2.6, speaker: 'A', reviewBefore: true },
    { text: 'cutB', start: 3.2, end: 3.7, speaker: 'A', reviewBefore: true },
    { text: 'cutC', start: 4.4, end: 4.9, speaker: 'A' },
    { text: 'cutD', start: 5.5, end: 6.0, speaker: 'A' },
    { text: 'tail', start: 6.7, end: 7.2, speaker: 'A', reviewBefore: true },
    { text: 'end.', start: 7.8, end: 8.3, speaker: 'A', reviewBefore: true },
  ]
  const duration = 8.3
  const tokens = tokenize(words, duration)
  const idx = (text: string) => tokens.findIndex((t) => t.kind === 'word' && t.text === text)
  tokens[idx('old')].deleted = true
  tokens[idx('cutC') - 1].audible = true
  const doc = fromTrack(tokens, duration)
  const sheet = await makeSheet(doc, ['a'.repeat(64)])
  const rows: ImportedRow[] = sheet.rows.map(({ id, text }) => ({ id, text }))
  rows[0].text = 'Keep tail end.'
  const review = prepareWord(doc, sheet, { key: sheet.key, rows }, [duration])

  const found = retainedReviewGaps(review.next.tokens, review.dropped)
  assert.deepEqual(
    found.map((g) => g.index),
    [idx('cutB') - 1, idx('cutC') - 1],
  )
  assert.equal(review.next.tokens[idx('cutD') - 1].deleted, true)

  const synthetic: Token[] = [
    { text: 'a', start: 0, end: 1, speaker: 'A', kind: 'word', deleted: true },
    { text: '', start: 1, end: 1.6, speaker: 'A', kind: 'pause', deleted: true, audible: true },
    { text: 'b', start: 1.6, end: 2.6, speaker: 'A', kind: 'word', deleted: true },
    { text: '', start: 2.6, end: 3.4, speaker: 'A', kind: 'pause', deleted: false, keep: 0.3 },
    { text: 'c', start: 3.4, end: 4.4, speaker: 'A', kind: 'word', deleted: true },
  ]
  assert.deepEqual(retainedReviewGaps(synthetic, [0, 2, 4]), [])
  assert.deepEqual(retainedReviewGaps(review.next.tokens, []), [])
  assert.deepEqual(retainedReviewGaps(review.next.tokens, undefined), [])
})

test('WordDialog shows retained review-gap notice with listen controls only when needed and bounds many buttons', async () => {
  const { WordDialog } = await import('../src/WordDialog')
  const makeTrack = (doc: Arrangement, duration: number): Track => ({
    title: 'Sample',
    name: 'sample.wav',
    demo: false,
    file: new File([], 'sample.wav'),
    duration,
    hash: 'a'.repeat(64),
    buffer: {
      duration,
      numberOfChannels: 1,
      sampleRate: 8000,
      length: Math.round(duration * 8000),
      peaks: new Float32Array(32),
      async read(a, b) {
        return [new Float32Array(Math.max(0, b - a))]
      },
    },
    sequence: doc.sequence,
  })
  const render = (lang: Language, doc: Arrangement, review: ReturnType<typeof prepareWord>, duration: number) => {
    const track = makeTrack(doc, duration)
    return withLang(lang, () =>
      renderToStaticMarkup(
        createElement(WordDialog, {
          autoPause: false,
          pauses: { threshold: 0.8, keep: 0.3 },
          doc,
          track,
          assets: [track],
          files: [],
          locked: false,
          initialReview: { base: doc, plain: review, tight: review },
          close: () => {},
          done: () => {},
          apply: () => {},
        }),
      ),
    )
  }

  const tokens2 = tokenize(
    [
      { text: 'Start', start: 0, end: 1, speaker: 'A' },
      { text: 'drop1', start: 1, end: 2, speaker: 'A' },
      { text: 'drop2', start: 2.6, end: 3.6, speaker: 'A', reviewBefore: true },
      { text: 'drop3', start: 4.3, end: 5.3, speaker: 'A' },
      { text: 'End.', start: 5.3, end: 6.3, speaker: 'A' },
    ],
    6.3,
  )
  tokens2[tokens2.findIndex((t) => t.kind === 'word' && t.text === 'drop3') - 1].audible = true
  const doc2 = fromTrack(tokens2, 6.3)
  const sheet2 = await makeSheet(doc2, ['a'.repeat(64)])
  const rev2 = prepareWord(
    doc2,
    sheet2,
    { key: sheet2.key, rows: [{ id: 0, text: 'Start End.' }] },
    [6.3],
  )
  const zhHtml = render('zh', doc2, rev2, 6.3)
  assert.match(zhHtml, /有 2 处可能包含人声，已保留，应用后可以在文稿中单独处理/)
  assert.match(zhHtml, /00:01\.0/)
  assert.match(zhHtml, /00:01\.6/)

  const enHtml = render('en', doc2, rev2, 6.3)
  assert.match(enHtml, /(?:Listen to gap|Review gap)[\s\S]*?00:01\.0/)
  assert.match(enHtml, /(?:Listen to gap|Review gap)[\s\S]*?00:01\.6/)

  const tokensPlain = tokenize(
    [
      { text: 'Start', start: 0, end: 1, speaker: 'A' },
      { text: 'drop1', start: 1, end: 2, speaker: 'A' },
      { text: 'drop2', start: 2.6, end: 3.6, speaker: 'A' },
      { text: 'End.', start: 3.6, end: 4.6, speaker: 'A' },
    ],
    4.6,
  )
  const docPlain = fromTrack(tokensPlain, 4.6)
  const sheetPlain = await makeSheet(docPlain, ['a'.repeat(64)])
  const revPlain = prepareWord(
    docPlain,
    sheetPlain,
    { key: sheetPlain.key, rows: [{ id: 0, text: 'Start End.' }] },
    [4.6],
  )
  assert.doesNotMatch(render('zh', docPlain, revPlain, 4.6), /可能包含人声/)
  assert.doesNotMatch(render('en', docPlain, revPlain, 4.6), /Listen to gap|Review gap/)

  const manyWords = [{ text: 'Keep', start: 0, end: 0.5, speaker: 'A' }]
  let cursor = 0.5
  for (let k = 0; k < 9; k++) {
    if (k > 0) cursor += 0.6
    manyWords.push({
      text: `d${k}`,
      start: cursor,
      end: cursor + 0.5,
      speaker: 'A',
      ...(k > 0 ? { reviewBefore: true } : {}),
    } as (typeof manyWords)[number])
    cursor += 0.5
  }
  const docMany = fromTrack(tokenize(manyWords, cursor), cursor)
  const sheetMany = await makeSheet(docMany, ['a'.repeat(64)])
  const revMany = prepareWord(
    docMany,
    sheetMany,
    { key: sheetMany.key, rows: [{ id: 0, text: 'Keep' }] },
    [cursor],
  )
  const manyEn = render('en', docMany, revMany, cursor)
  const listenButtons = manyEn.match(/Listen to gap|Review gap/g) ?? []
  assert.ok(listenButtons.length > 0 && listenButtons.length < 8)
})
