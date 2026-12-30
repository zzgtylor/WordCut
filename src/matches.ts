import { doubtful } from './doubt'
import { lastBefore, needsSpace, type Token } from './edl'
import { continuesOriginal, relinkOriginals } from './originals'

export type TextHit = { offset: number; length: number }
export type Sel = { anchor: number; edge: number; partial?: TextHit; mixed?: true }
export type QuickStepKind = 'doubt' | 'cut' | 'chapter'
const normalized = (s: string) => s.toLowerCase().replace(/\s/gu, '')

// A search result points into labels. A media operation consumes whole
// timestamps, including any gaps in between. Preserve both coordinates.
function indexText(tokens: readonly Token[], show: boolean) {
  let text = ''
  const mapping: number[] = [],
    starts: number[] = [],
    firstContent: number[] = [],
    lastContent: number[] = [],
    skipped: number[] = [],
    removed = [0]
  let gaps = 0
  tokens.forEach((t, i) => {
    removed.push(removed[i] + Number(t.deleted))
    if (t.kind !== 'word' || (!show && t.deleted) || t.mediaOnly) {
      gaps++
      return
    }
    skipped[i] = gaps
    starts[i] = text.length
    const s = normalized(t.text)
    text += s
    for (let j = 0; j < s.length; j++) mapping.push(i)
    // Repeated matches in a single long cue must not rescan the prefix and suffix.
    let cursor = starts[i]
    firstContent[i] = text.length
    lastContent[i] = cursor
    for (const ch of s) {
      if (/[\p{L}\p{N}\p{S}]/u.test(ch)) {
        firstContent[i] = Math.min(firstContent[i], cursor)
        lastContent[i] = cursor + ch.length
      }
      cursor += ch.length
    }
  })
  function hit(pos: number, length: number): Sel {
    const anchor = mapping[pos],
      edge = mapping[pos + length - 1]
    const result: Sel = { anchor, edge }
    const cuts = removed[edge + 1] - removed[anchor]
    if (cuts > 0 && cuts < edge - anchor + 1) result.mixed = true
    if (
      skipped[anchor] !== skipped[edge] ||
      firstContent[anchor] < pos ||
      lastContent[edge] > pos + length
    ) {
      result.partial = { offset: pos - starts[anchor], length }
    }
    return result
  }
  return { text, hit }
}
export function findMatches(tokens: readonly Token[], query: string, show = false) {
  const result: Sel[] = []
  const q = normalized(query)
  if (!q) return result
  const { text, hit } = indexText(tokens, show)
  let pos = text.indexOf(q)
  while (pos !== -1) {
    result.push(hit(pos, q.length))
    pos = text.indexOf(q, pos + q.length)
  }
  return result
}

const compareHits = (a: Sel, b: Sel) =>
  a.anchor - b.anchor || (a.partial?.offset ?? 0) - (b.partial?.offset ?? 0)

/** Find the visited hit again after the list changes, or its nearest neighbor. */
export function resumeMatch(matches: readonly Sel[], from: Sel | undefined) {
  if (!from) return matches.length ? 0 : -1
  return Math.min(lastBefore(matches, (m) => compareHits(m, from) < 0) + 1, matches.length - 1)
}

/** Step from the last hit the user visited. A cut can remove that hit from the
 * list, so its position in the transcript decides what comes next, not its index. */
export function stepMatch(matches: readonly Sel[], from: Sel | undefined, step: 1 | -1) {
  if (!matches.length) return -1
  if (!from) return step > 0 ? 0 : matches.length - 1
  const index = matches.indexOf(from)
  if (index >= 0) return (index + step + matches.length) % matches.length
  const order = (m: Sel) => compareHits(m, from)
  // Hits are in transcript order, so both neighbors come from binary searches.
  if (step > 0) return (lastBefore(matches, (m) => order(m) <= 0) + 1) % matches.length
  const before = lastBefore(matches, (m) => order(m) < 0)
  return before >= 0 ? before : matches.length - 1
}

export function rematch(tokens: readonly Token[], first: number, count: number, { offset, length }: TextHit) {
  const { text, hit } = indexText(tokens.slice(first, first + count), true)
  if (offset < 0 || length <= 0 || offset + length > text.length) return null
  const sel = hit(offset, length)
  return { ...sel, anchor: first + sel.anchor, edge: first + sel.edge }
}

function mapNormalized(raw: string) {
  let norm = ''
  const rawStart: number[] = []
  const rawEnd: number[] = []
  for (let i = 0; i < raw.length;) {
    const cp = raw.codePointAt(i)!
    const ch = String.fromCodePoint(cp)
    const next = i + ch.length
    if (!/\s/u.test(ch)) {
      const low = ch.toLowerCase()
      for (let k = 0; k < low.length; k++) {
        rawStart.push(i)
        rawEnd.push(next)
      }
      norm += low
    }
    i = next
  }
  return { norm, rawStart, rawEnd }
}

function splitUnits(text: string): string[] {
  const units: string[] = []
  for (const chunk of text.trim().split(/\s+/u)) {
    if (!chunk) continue
    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(chunk)) {
      units.push(chunk)
      continue
    }
    for (const ch of chunk) {
      if (units.length && /^[\p{P}\p{M}⋯]+$/u.test(ch)) units[units.length - 1] += ch
      else units.push(ch)
    }
  }
  return units
}

function textOfRange(list: Token[], a: number, b: number, raw = false) {
  let out = ''
  for (let i = a; i <= b; i++) {
    const w = list[i]
    if (raw && i > a && continuesOriginal(list, i)) continue
    const part = raw ? (w.originalText ?? w.text) : w.text
    out += (needsSpace(out, part, w.spaceBefore) ? ' ' : '') + part
  }
  return out
}

function updateWordToken(old: Token, text: string): Token {
  const originalText = old.originalText ?? old.text
  const { unsure: _, ...rest } = old
  const next: Token = { ...rest, text, originalText }
  if (text === originalText && next.originalPart === undefined) delete next.originalText
  return next
}

function crossesBoundary(tokens: readonly Token[], anchor: number, i: number) {
  const t = tokens[i]
  return i > anchor && (
    t.speaker !== tokens[anchor].speaker || t.breakBefore || t.leadIn ||
    t.reviewBefore || t.waveCut || t.start < tokens[i - 1].end - 1e-7
  )
}

export function planMatchReplacements(
  tokens: readonly Token[],
  query: string,
  replacement: string,
  options?: { target?: Sel; includeDeleted?: boolean },
): { tokens: Token[]; count: number; skipped: number; firstIndex: number } {
  const list = tokens.slice()
  const q = normalized(query)
  const rep = replacement.trim()
  if (!q || !rep || rep.length > 120 || /[\r\n]/u.test(replacement))
    return { tokens: list, count: 0, skipped: 0, firstIndex: -1 }

  const includeDeleted = options?.includeDeleted === true
  const all = findMatches(list, query, includeDeleted)
  const target = options?.target
  const candidates = target
    ? (() => {
        const found = all.filter(
          (m) =>
            m.anchor === target.anchor &&
            m.edge === target.edge &&
            (m.partial?.offset ?? -1) === (target.partial?.offset ?? -1) &&
            (m.partial?.length ?? -1) === (target.partial?.length ?? -1),
        )
        return found.length ? [found[0]] : [target]
      })()
    : all

  type RawEdit = { anchor: number; startChar: number; edge: number; endChar: number }
  const mapCache = new Map<number, ReturnType<typeof mapNormalized>>()
  const getMap = (i: number) => {
    let m = mapCache.get(i)
    if (!m) {
      m = mapNormalized(list[i].text)
      mapCache.set(i, m)
    }
    return m
  }

  const rawEdits: RawEdit[] = []
  // Report fully deleted hits separately so they cannot consume visible text.
  let skipped = includeDeleted || target || !list.some((t) => t.deleted)
    ? 0
    : findMatches(list, query, true).filter((m) => !m.mixed && list[m.anchor].deleted).length
  let lastToken = -1
  let lastChar = 0

  for (const sel of candidates) {
    const { anchor, edge } = sel
    if (!Number.isInteger(anchor) || !Number.isInteger(edge) || anchor < 0 || edge < anchor || edge >= list.length) {
      skipped++
      continue
    }
    let ok = !sel.mixed
    for (let i = anchor; ok && i <= edge; i++) {
      const t = list[i]
      if (
        t.kind !== 'word' ||
        t.protected ||
        t.mediaOnly ||
        (!includeDeleted && t.deleted) ||
        t.deleted !== list[anchor].deleted ||
        crossesBoundary(list, anchor, i)
      ) {
        ok = false
      }
    }
    if (!ok) {
      skipped++
      continue
    }

    const maps: ReturnType<typeof mapNormalized>[] = []
    const bases: number[] = []
    let concat = ''
    for (let i = anchor; i <= edge; i++) {
      bases.push(concat.length)
      const m = getMap(i)
      maps.push(m)
      concat += m.norm
    }
    const normPos = sel.partial ? sel.partial.offset : concat.indexOf(q)
    const normLen = sel.partial ? sel.partial.length : q.length
    const normEnd = normPos + normLen
    const firstMap = maps[0]
    const lastMap = maps[maps.length - 1]
    const lastLocalEnd = normEnd - bases[maps.length - 1]
    if (
      normPos < 0 ||
      normLen !== q.length ||
      concat.slice(normPos, normEnd) !== q ||
      normPos >= firstMap.norm.length ||
      lastLocalEnd <= 0 ||
      lastLocalEnd > lastMap.norm.length ||
      (normPos > 0 && firstMap.rawStart[normPos] === firstMap.rawStart[normPos - 1]) ||
      (lastLocalEnd < lastMap.norm.length && lastMap.rawEnd[lastLocalEnd - 1] === lastMap.rawEnd[lastLocalEnd])
    ) {
      skipped++
      continue
    }
    const startChar = firstMap.rawStart[normPos]
    const endChar = lastMap.rawEnd[lastLocalEnd - 1]
    if (anchor < lastToken || (anchor === lastToken && startChar < lastChar)) {
      skipped++
      continue
    }
    rawEdits.push({ anchor, startChar, edge, endChar })
    lastToken = edge
    lastChar = endChar
  }

  if (!rawEdits.length) return { tokens: list, count: 0, skipped, firstIndex: -1 }

  const out: Token[] = []
  const collapses: { first: number; last: number; count: number }[] = []
  const repUnits = splitUnits(rep)
  let count = 0
  let firstIndex = -1
  let cursorToken = 0

  for (let idx = 0; idx < rawEdits.length;) {
    const groupStart = rawEdits[idx].anchor
    let groupEnd = rawEdits[idx].edge
    const group: RawEdit[] = [rawEdits[idx++]]
    while (idx < rawEdits.length && rawEdits[idx].anchor <= groupEnd) {
      groupEnd = Math.max(groupEnd, rawEdits[idx].edge)
      group.push(rawEdits[idx++])
    }

    while (cursorToken < groupStart) out.push(list[cursorToken++])

    if (groupStart === groupEnd) {
      const old = list[groupStart]
      let c = 0
      let built = ''
      for (const e of group) {
        built += old.text.slice(c, e.startChar) + rep
        c = e.endChar
      }
      built += old.text.slice(c)
      if (!built.trim() || built.length > 1200) {
        skipped += group.length
        out.push(old)
      } else if (built === old.text && !doubtful(old)) {
        out.push(old)
      } else {
        if (firstIndex < 0) firstIndex = out.length
        out.push(updateWordToken(old, built))
        count += group.length
      }
      cursorToken = groupEnd + 1
      continue
    }

    const n = groupEnd - groupStart + 1
    if (group.length === 1 && repUnits.length === n) {
      const [e] = group
      const prefix = list[groupStart].text.slice(0, e.startChar)
      const suffix = list[groupEnd].text.slice(e.endChar)
      const perToken = repUnits.map((u, k) => (k === 0 ? prefix : '') + u + (k === n - 1 ? suffix : ''))
      if (perToken.every((s) => !!s.trim() && s.length <= 1200)) {
        const nextSlice = perToken.map((s, k) => {
          const old = list[groupStart + k]
          return s === old.text && !doubtful(old) ? old : updateWordToken(old, s)
        })
        const expectedPhrase = prefix + rep + suffix
        if (textOfRange(nextSlice, 0, n - 1) === expectedPhrase) {
          if (nextSlice.some((t, k) => t !== list[groupStart + k])) {
            if (firstIndex < 0) firstIndex = out.length
            count += 1
          }
          out.push(...nextSlice)
          cursorToken = groupEnd + 1
          continue
        }
      }
    }

    if (
      list.slice(groupStart + 1, groupEnd + 1).some((t) => t.chapter) ||
      list.slice(groupStart, groupEnd + 1).some((t) => t.trim) ||
      continuesOriginal(list, groupStart) ||
      continuesOriginal(list, groupEnd + 1)
    ) {
      skipped += group.length
      for (let k = groupStart; k <= groupEnd; k++) out.push(list[k])
      cursorToken = groupEnd + 1
      continue
    }

    let combined = ''
    let tok = groupStart
    let charPos = 0
    for (const e of group) {
      while (tok < e.anchor) {
        const tail = list[tok].text.slice(charPos)
        combined += (charPos === 0 && needsSpace(combined, tail, list[tok].spaceBefore) ? ' ' : '') + tail
        tok++
        charPos = 0
      }
      const head = list[tok].text.slice(charPos, e.startChar)
      combined += (charPos === 0 && needsSpace(combined, head || rep, list[tok].spaceBefore) ? ' ' : '') + head + rep
      tok = e.edge
      charPos = e.endChar
    }
    while (tok <= groupEnd) {
      const tail = list[tok].text.slice(charPos)
      combined += (charPos === 0 && needsSpace(combined, tail, list[tok].spaceBefore) ? ' ' : '') + tail
      tok++
      charPos = 0
    }

    if (!combined.trim() || combined.length > 1200) {
      skipped += group.length
      for (let k = groupStart; k <= groupEnd; k++) out.push(list[k])
      cursorToken = groupEnd + 1
      continue
    }

    const originalText = textOfRange(list, groupStart, groupEnd, true)
    const { unsure: _, originalPart: __, ...rest } = list[groupStart]
    const merged: Token = {
      ...rest,
      end: list[groupEnd].end,
      text: combined,
      originalText,
    }
    if (combined === originalText) delete merged.originalText
    if (firstIndex < 0) firstIndex = out.length
    out.push(merged)
    collapses.push({ first: groupStart, last: groupEnd, count: 1 })
    count += group.length
    cursorToken = groupEnd + 1
  }

  while (cursorToken < list.length) out.push(list[cursorToken++])
  if (!count) return { tokens: list, count: 0, skipped, firstIndex: -1 }
  if (collapses.length) relinkOriginals(list, out, collapses)
  return { tokens: out, count, skipped, firstIndex }
}

export function quickStepIndex(
  tokens: readonly Token[],
  kind: QuickStepKind,
  fromIndex: number,
  dir: -1 | 1,
  showDeleted = false,
): { index: number; total: number; ordinal: number } | null {
  const targets: number[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (kind === 'doubt') {
      if (t.kind === 'word' && !t.protected && !t.mediaOnly && doubtful(t)) targets.push(i)
    } else if (kind === 'cut') {
      if (t.deleted && (i === 0 || !tokens[i - 1].deleted)) targets.push(i)
    } else if (kind === 'chapter') {
      if (t.kind === 'word' && !t.mediaOnly && Boolean(t.chapter?.trim()) && (showDeleted || !t.deleted))
        targets.push(i)
    }
  }
  if (!targets.length) return null
  let from = Number.isFinite(fromIndex) ? Math.trunc(fromIndex) : -1
  if (kind === 'cut' && dir < 0) {
    while (from > 0 && tokens[from]?.deleted && tokens[from - 1]?.deleted) from--
  }
  let pos: number
  if (dir > 0) {
    pos = (lastBefore(targets, (idx) => idx <= from) + 1) % targets.length
  } else {
    const before = lastBefore(targets, (idx) => idx < from)
    pos = before >= 0 ? before : targets.length - 1
  }
  return { index: targets[pos], total: targets.length, ordinal: pos + 1 }
}

export function collectCutMatchIndices(
  tokens: readonly Token[],
  query: string,
): { indices: number[]; matches: number; skipped: number } {
  if (!normalized(query)) return { indices: [], matches: 0, skipped: 0 }
  const found = findMatches(tokens, query, false)
  const picked = new Set<number>()
  let matches = 0
  let skipped = 0
  for (const m of found) {
    let safe = !m.partial && !m.mixed
    for (let i = m.anchor; safe && i <= m.edge; i++) {
      const t = tokens[i]
      if (!t || t.kind !== 'word' || t.deleted || t.protected || t.mediaOnly || crossesBoundary(tokens, m.anchor, i))
        safe = false
    }
    if (!safe) {
      skipped++
      continue
    }
    matches++
    for (let i = m.anchor; i <= m.edge; i++) picked.add(i)
  }
  return {
    indices: [...picked].sort((a, b) => a - b),
    matches,
    skipped,
  }
}
