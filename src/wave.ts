import { buildPlan, type Arrangement, type Range, type Token } from './edl'
import { mediaStart } from './cutRanges'
import { sequenceLength } from './sequence'
import { tr } from './i18n'

export type WaveRegion = Range & { index: number; implicit: boolean; marker: boolean; head?: boolean }
const eps = 1e-7
export const waveMinimum = 0.02
const invalid = () =>
  new Error(
    tr(
      '请在一个没有对齐文字的区间内选择至少 20 毫秒。已剪、已缩短或锁定的内容请先恢复或完成转写。',
      'Select at least 20 ms within one unlabelled interval. Restore existing edits or finish transcription first.',
    ),
  )

/** Include short unlabelled holes omitted from the text view. Track the
 * furthest spoken end, not the last reply, so nested speech stays intact. */
export function waveRegions(doc: Arrangement): WaveRegion[] {
  const out: WaveRegion[] = []
  const { tokens } = doc
  let cursor = 0
  const duration = sequenceLength(doc.sequence)
  for (let i = 0; i <= tokens.length; i++) {
    const t = tokens[i],
      prev = tokens[i - 1]
    const bound = t ? mediaStart(t) : duration
    if (
      bound - cursor >= waveMinimum - eps &&
      !prev?.deleted &&
      // An exact cut starting the next clip cannot consume this clip's tail.
      (!t?.deleted || (t.waveCut && t.breakBefore)) &&
      !t?.protected &&
      !prev?.protected
    )
      out.push({ index: i, start: cursor, end: bound, implicit: true, marker: false })
    if (!t) break
    // The previous file's tail and this file's pre-roll are separate, even
    // when there's no text between them. Never select across the splice.
    if (!t.deleted && !t.protected && t.start - bound >= waveMinimum - eps && bound >= cursor - eps)
      out.push({ index: i, start: bound, end: t.start, implicit: true, marker: false, head: true })
    if (
      (t.kind === 'pause' || t.mediaOnly) &&
      !t.protected &&
      !t.deleted &&
      t.keep === undefined &&
      t.start >= cursor - eps &&
      t.end - t.start >= waveMinimum - eps
    )
      out.push({ index: i, start: t.start, end: t.end, implicit: false, marker: !!t.mediaOnly })
    cursor = Math.max(cursor, t.end)
  }
  return out
}

export function nearestRegion(regions: WaveRegion[], at: number) {
  let best = -1,
    dist = Infinity
  regions.forEach(({ start, end }, i) => {
    const delta = Math.max(0, start - at, at - end)
    if (delta < dist) {
      dist = delta
      best = i
    }
  })
  return best
}

export function cutWave(doc: Arrangement, start: number, end: number) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < waveMinimum - eps) throw invalid()
  const slot = waveRegions(doc).find((r) => r.start <= start + eps && r.end >= end - eps)
  if (!slot) throw invalid()
  start = Math.max(slot.start, start)
  end = Math.min(slot.end, end)
  const source = doc.tokens
  const n = slot.index
  const base: Token = slot.implicit
    ? {
        kind: 'pause',
        text: '',
        speaker: (slot.head ? source[n] : (source[n - 1] ?? source[n])).speaker,
        ...(slot.head && source[n].breakBefore ? { breakBefore: true } : {}),
        start: slot.start,
        end: slot.end,
        deleted: false,
      }
    : source[n]
  const parts: Token[] = []
  function add(a: number, b: number, remove: boolean) {
    if (b - a <= eps) return
    const part: Token = { ...base, start: a, end: b, deleted: remove }
    if (parts.length) {
      delete part.breakBefore
      delete part.leadIn
    }
    delete part.trim
    delete part.keepSide
    delete part.waveCut
    if (remove) part.waveCut = true
    if (!part.mediaOnly) part.reviewBefore = true
    parts.push(part)
  }
  add(slot.start, start, false)
  const index = n + parts.length
  add(start, end, true)
  add(end, slot.end, false)
  const tokens = source.slice()
  if (slot.head) {
    // The new first pause now owns the pre-roll and the paragraph boundary.
    tokens[n] = { ...source[n] }
    delete tokens[n].leadIn
    delete tokens[n].breakBefore
  }
  tokens.splice(n, slot.implicit ? 0 : 1, ...parts)
  const duration = sequenceLength(doc.sequence)
  // A nearby adjusted cut must never move silently.
  const previous = buildPlan(source, duration)
  if (previous.cuts.some((c) => c.start < end - eps && c.end > start + eps)) throw invalid()
  const expected: Range[] = []
  for (const c of [...previous.cuts, { start, end }].sort((a, b) => a.start - b.start)) {
    const prev = expected.at(-1)
    if (prev && prev.end >= c.start - eps) prev.end = Math.max(prev.end, c.end)
    else expected.push({ ...c })
  }
  const plan = buildPlan(tokens, duration)
  if (
    plan.total <= eps ||
    plan.cuts.length !== expected.length ||
    plan.cuts.some(
      (c, i) => Math.abs(c.start - expected[i].start) > eps || Math.abs(c.end - expected[i].end) > eps,
    )
  )
    throw new Error(
      tr(
        '这个范围会影响已有剪口或剪掉全部素材，请缩小范围。',
        'Narrow the range to retain audio and preserve existing cuts.',
      ),
    )
  return { document: { ...doc, tokens }, index, plan }
}
