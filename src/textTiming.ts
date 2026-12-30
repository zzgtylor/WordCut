import { doubtful } from './doubt'
import { buildPlan, needsSpace, type Arrangement, type Token } from './edl'
import { hasProtectedPause, relocate, sequenceLength } from './sequence'
import { oneSpan } from './acoustics'
import { tr } from './i18n'
import { relinkOriginals } from './originals'
import { textOf } from './terms'

// Preserve grapheme clusters and apostrophes, decimal points and hyphens
// inside Latin words. Punctuation belongs to its neighbour, never its own cut.
function graphemes(text: string) {
  if (typeof Intl.Segmenter === 'function')
    return Array.from(
      new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
      (s) => s.segment,
    )
  const result: string[] = []
  for (const c of text) {
    const last = result.at(-1)
    if (
      last &&
      (/^[\p{M}\p{Cf}\p{Emoji_Modifier}]$/u.test(c) ||
        last.endsWith('\u200d') ||
        (/^\p{Regional_Indicator}$/u.test(c) && /^\p{Regional_Indicator}$/u.test(last)))
    )
      result[result.length - 1] += c
    else result.push(c)
  }
  return result
}

export function wordUnits(text: string) {
  const result: string[] = []
  let prefix = ''
  for (const phrase of text.match(/\S+/gu) ?? []) {
    const units = splitRun(phrase)
    if (!units.length) {
      if (result.length) result[result.length - 1] += ' ' + phrase
      else prefix += phrase + ' '
      continue
    }
    units[0] = prefix + units[0]
    prefix = ''
    result.push(...units)
  }
  return result
}
function splitRun(text: string) {
  const chars = graphemes(text)
  const result: string[] = []
  const runs = (c: string) =>
    /^[\p{L}\p{N}_]/u.test(c) && !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c)
  let prefix = '',
    join = false
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i],
      next = chars[i + 1] ?? ''

    if (
      /^[“‘「『《（(【[]/u.test(c) ||
      (/^['"]$/u.test(c) && (!i || /^\s+$/u.test(chars[i - 1])) && next)
    ) {
      prefix += c
      join = false
      continue
    }
    if (
      join &&
      runs(next) &&
      (/^['’\-]$/u.test(c) || (/^[.,]$/u.test(c) && /\d/u.test(chars[i - 1]) && /\d/u.test(next)))
    ) {
      result[result.length - 1] += c
      continue
    }
    if (/^[\p{P}\p{M}⋯]/u.test(c)) {
      if (result.length && !prefix) result[result.length - 1] += c
      else prefix += c
      join = false
    } else {
      if (join && runs(c)) result[result.length - 1] += c
      else result.push(prefix + c)
      prefix = ''
      join = runs(c)
    }
  }
  if (prefix && result.length) result[result.length - 1] += prefix
  return result
}

export function selectionIssue(doc: Arrangement, a: number, b: number) {
  const { tokens } = doc
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    b < a ||
    !tokens[a] ||
    !tokens[b] ||
    b - a >= 240 ||
    tokens[b].end - tokens[a].start > 180
  )
    return tr(
      '请选择不超过 180 秒和 240 项的连续文字。',
      'Choose a continuous passage up to 180 seconds and 240 items.',
    )
  for (let i = a; i <= b; i++) {
    const t = tokens[i]
    if (
      t.kind !== 'word' ||
      t.deleted ||
      t.mediaOnly ||
      t.protected ||
      t.trim ||
      (i > a && (t.reviewBefore || tokens[i - 1].reviewAfter)) ||
      t.keep !== undefined ||
      t.waveCut ||
      t.speaker !== tokens[a].speaker ||
      (i > a && (t.breakBefore || t.leadIn || t.start < tokens[i - 1].end - 1e-7))
    )
      return tr(
        '请选择同一人连续说的话，避开停顿、已删内容和锁定片段。',
        'Select one speaker without pauses, cuts or locked speech.',
      )
  }
  if (!oneSpan(doc, tokens[a].start, tokens[b].end))
    return tr('请勿跨原片接缝校正。', 'Keep the selection inside one source clip.')
  return ''
}

function replaceRange(
  doc: Arrangement,
  a: number,
  b: number,
  parts: Token[],
  splits?: { first: number; last: number; count: number }[],
) {
  const tokens = doc.tokens.slice(0, a).concat(parts, doc.tokens.slice(b + 1))
  if (doc.tokens[b].reviewAfter) {
    const last = a + parts.length - 1
    tokens[last] = { ...tokens[last], reviewAfter: true }
  }
  if (parts.length !== b - a + 1)
    relinkOriginals(doc.tokens, tokens, splits ?? [{ first: a, last: b, count: parts.length }])
  const duration = sequenceLength(doc.sequence)
  const old = buildPlan(doc.tokens, duration).cuts,
    next = buildPlan(tokens, duration).cuts
  if (
    old.length !== next.length ||
    old.some((c, i) => Math.abs(c.start - next[i].start) > 1e-7 || Math.abs(c.end - next[i].end) > 1e-7)
  )
    throw new Error(
      tr(
        '此操作会改变原剪口，请先复位相邻剪口的微调。',
        'This would move an existing cut. Reset the neighbouring trim first.',
      ),
    )
  return { ...doc, tokens }
}

function confirmed(t: Token): Token {
  if (!doubtful(t)) return t
  const { unsure: _, ...rest } = t
  return rest
}

export function replaceText(doc: Arrangement, a: number, b: number, value: string) {
  const issue = selectionIssue(doc, a, b)
  if (issue) throw new Error(issue)
  const text = value.trim(),
    { tokens } = doc
  if (!text || text.length > 120 || /[\r\n]/u.test(text))
    throw new Error(
      tr(
        '请输入 1 至 120 个字符。剪掉声音请退出校正再按退格。',
        'Use 1 to 120 characters. Exit correction and press Backspace to cut audio.',
      ),
    )
  if (textOf(tokens, a, b) === text) {
    // Saving the same text confirms words that were marked as doubtful.
    const range = tokens.slice(a, b + 1)
    return range.some(doubtful) ? replaceRange(doc, a, b, range.map(confirmed)) : doc
  }
  // Collapsing two labelled words to one would move or lose a chapter silently.
  if (tokens.slice(a+1,b+1).some(t=>t.chapter))
    throw new Error(tr('请在章节处分开校正。','Correct the text on each side of a chapter separately.'))
  const units = wordUnits(text)
  const same = units.length === b - a + 1 && units.length > 1
  const labels = same ? units : [text]
  const replacements = labels.map((label, i) => {
    const old = tokens[a + i]
    const originalText = same ? (old.originalText ?? old.text) : textOf(tokens, a, b, true)
    const t = { ...old, text: label, end: same ? old.end : tokens[b].end, originalText } as Token
    if (!same && a !== b) delete t.originalPart
    if (originalText === label && t.originalPart === undefined) delete t.originalText
    return label === old.text ? confirmed(t) : t
  })
  // If the spacing rules would rewrite a corrected name, keep the exact
  // spelling as a single unit until the user chooses to retime it.
  if (same && textOf(replacements, 0, replacements.length - 1) !== text) {
    const originalText = textOf(tokens, a, b, true)
    const merged = { ...tokens[a], text, end: tokens[b].end, originalText }
    delete merged.originalPart
    return replaceRange(doc, a, b, [merged])
  }
  return replaceRange(doc, a, b, replacements)
}

export type Part = {
  text: string
  start: number
  end: number
  spaceBefore?: boolean
  originalText?: string
  originalPart?: number
  chapter?: string
  unsure?: boolean
}
const badTiming = () =>
  new Error(
    tr(
      '边界无效或过于密集，请缩小选区或重新转写。',
      'Invalid or crowded boundaries. Select less text or retranscribe.',
    ),
  )
export function fineTiming(doc: Arrangement, a: number, b: number) {
  return prepareTiming(doc, a, b).parts
}
function prepareTiming(doc: Arrangement, a: number, b: number) {
  const issue = selectionIssue(doc, a, b)
  if (issue) throw new Error(issue)
  const parts: Part[] = []
  const splits = []
  for (let i = a; i <= b; i++) {
    const t = doc.tokens[i]
    if (t.text.length > 1200) throw badTiming()
    const label = t.text.trim().replace(/\s+/gu, ' ')
    const units = wordUnits(label)
    if ((t.originalText?.length ?? 0) > 1200 && units.length > 1) throw badTiming()
    if (!units.length || parts.length + units.length > 240) throw badTiming()
    if (units.length > 1) splits.push({ first: i, last: i, count: units.length })
    // A long Latin word usually needs more speech than one character.
    const weights = units.map((u) =>
      Math.min(4, Math.max(1, (u.match(/[\p{Script=Latin}\p{N}]/gu)?.length ?? 0) / 3)),
    )
    const total = weights.reduce((n, w) => n + w, 0)
    const original = t.originalText ? wordUnits(t.originalText) : []
    const firstIndex = parts.length
    let start = t.start,
      cursor = 0,
      sum = 0
    for (const [j, text] of units.entries()) {
      sum += weights[j]
      const end = j === units.length - 1 ? t.end : t.start + ((t.end - t.start) * sum) / total
      if (end - start < 0.02 - 1e-7) throw badTiming()
      // Only store exceptions to the normal join rule. Leave untouched
      // spellings intact when two existing words are just retimed.
      const part: Part = { text, start, end, ...(doubtful(t) ? { unsure: true } : {}) }
      const offset = label.indexOf(text, cursor)
      if (offset < 0 || label.slice(cursor, offset).trim()) throw badTiming()
      if(!j&&t.chapter)part.chapter=t.chapter
      if (!j && t.spaceBefore !== undefined) part.spaceBefore = t.spaceBefore
      if (j && offset >= cursor) {
        const space = /\s/u.test(label.slice(cursor, offset))
        if (space !== needsSpace(units[j - 1], text)) part.spaceBefore = space
      }
      cursor = offset + text.length
      if (original.length === units.length && original[j] !== text) part.originalText = original[j]
      parts.push(part)
      start = end
    }
    if (cursor !== label.length) throw badTiming()
    if (t.originalText) {
      const range = parts.slice(firstIndex)
      const raw = range.reduce((s, p) => {
        const label = p.originalText ?? p.text
        return s + (needsSpace(s, label, p.spaceBefore) ? ' ' : '') + label
      }, '')
      if (t.originalPart !== undefined || raw !== t.originalText) {
        // Without a one-to-one mapping each child retains the shared
        // pre-correction spelling. Reading the whole group emits it once.
        range.forEach((p, j) => {
          p.originalText = t.originalText
          if (range.length > 1) p.originalPart = j
          else if (t.originalPart !== undefined) p.originalPart = t.originalPart
        })
      }
    }
  }
  return { parts, splits }
}

export function limits(p: Part[], i: number) {
  if (!p[i] || !p[i + 1]) throw badTiming()
  return {
    min: Math.ceil((p[i].start + 0.02) * 1000 - 1e-6) / 1000,
    max: Math.floor((p[i + 1].end - 0.02) * 1000 + 1e-6) / 1000,
  }
}
export function movePoint(parts: Part[], i: number, point: number) {
  const { min, max } = limits(parts, i)
  if (!Number.isFinite(point) || point < min || point > max) throw badTiming()
  const next = parts.slice()
  next[i] = { ...parts[i], end: point }
  next[i + 1] = { ...parts[i + 1], start: point }
  return next
}

// At 5 ms resolution prefer the closest sustained dip to each estimated
// boundary. Never turn a flat envelope into evidence of an exact word.
export function refine(parts: Part[], peaks?: Float32Array) {
  if (!peaks?.length || parts.length < 2) return parts
  let result = parts
  const origin = parts[0].start
  for (let i = 0; i < parts.length - 1; i++) {
    const a = parts[i],
      b = parts[i + 1]
    if (b.start - a.end > 1e-7) continue
    const radius = Math.min(0.15, (a.end - a.start) * 0.4, (b.end - b.start) * 0.4)
    const center = Math.round((a.end - origin) * 200)
    const steps = Math.floor(radius * 200)
    if (steps < 4) continue
    const lo = Math.max(2, center - steps),
      hi = Math.min(peaks.length - 3, center + steps)
    let high = 0
    for (let j = lo; j <= hi; j++) high = Math.max(high, peaks[j])
    if (high < 0.01) continue
    let best = 0.45,
      at = center
    for (let j = lo; j <= hi; j++) {
      const cost = Math.max(...peaks.subarray(j - 2, j + 3)) / high + (0.15 * Math.abs(j - center)) / steps
      if (cost < best) {
        best = cost
        at = j
      }
    }
    const t = Math.round((origin + at / 200) * 1000) / 1000
    const { min, max } = limits(result, i)
    if (at !== center && t >= min && t <= max) result = movePoint(result, i, t)
  }
  return result
}

export function applyTiming(doc: Arrangement, a: number, b: number, parts: Part[]) {
  const { parts: initial, splits } = prepareTiming(doc, a, b)
  if (
    parts.length !== initial.length ||
    parts[0].start !== initial[0].start ||
    parts.at(-1)!.end !== initial.at(-1)!.end
  )
    throw badTiming()
  const first = doc.tokens[a]
  const next = parts.map(({ start, end, text }, i): Token => {
    if (
      text !== initial[i].text ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end - start < 0.02 - 1e-7 ||
      (i > 0 &&
        (start < parts[i - 1].end - 1e-7 ||
          (start > parts[i - 1].end + 1e-7 &&
            (start !== initial[i].start || parts[i - 1].end !== initial[i - 1].end))))
    )
      throw badTiming()
    return {
      kind: 'word',
      text,
      start,
      end,
      deleted: false,
      speaker: first.speaker,
      ...(initial[i].spaceBefore !== undefined ? { spaceBefore: initial[i].spaceBefore } : {}),
      ...(initial[i].originalText ? { originalText: initial[i].originalText } : {}),
      ...(initial[i].originalPart !== undefined ? { originalPart: initial[i].originalPart } : {}),
      ...(initial[i].chapter ? { chapter:initial[i].chapter } : {}),
      ...(initial[i].unsure ? { unsure: true } : {}),
      ...(!i && first.breakBefore ? { breakBefore: true } : {}),
      ...(!i && first.reviewBefore ? { reviewBefore: true } : {}),
      ...(!i && first.leadIn ? { leadIn: first.leadIn } : {}),
    }
  })
  return replaceRange(doc, a, b, next, splits)
}

export function clipMove(doc: Arrangement, a: number, b: number, at: number) {
  if (hasProtectedPause(doc))
    throw new Error(tr('请先完成尾段转写。', 'Finish transcribing the protected tail first.'))
  const next = relocate(doc, a, b, at)
  return { doc: next, at: at > b ? at - (b - a + 1) : at }
}
