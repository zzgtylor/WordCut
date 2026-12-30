import {
  validLabel,
  paragraphs,
  buildPlan,
  TAIL_LIMIT,
  lastBefore,
  type Token,
  type Plan,
  type Span,
  type Arrangement,
} from './edl'
import { anchorGap, mediaStart, validTrim } from './cutRanges'
import { relinkOriginals } from './originals'
import { tr } from './i18n'
import type { Track } from './project'
import { isDownmixed, type AudioSource } from './source'
import { converter, PAD } from './resample'

// Three clocks: immutable file time, document time (including deletions),
// and edited time. Only spans cross from the document into the source files.
const eps = 1e-7
const invalid = () =>
  new Error(tr('片段与原片不匹配，请核对工程和素材。', 'Invalid sequence or mismatched source media.'))
function safeIndex(i: number, count: number) {
  return Number.isInteger(i) && i >= 0 && i < count
}
export const fromTrack = (tokens: Token[], end: number, asset = 0): Arrangement => ({
  tokens,
  sequence: [{ asset, start: 0, end }],
})
export const sequenceLength = (sequence: Span[]) => sequence.reduce((s, t) => s + (t.end - t.start), 0)

export function validateArrangement(doc: Arrangement, durations: number[]) {
  if (
    !Array.isArray(doc.sequence) ||
    !doc.sequence.length ||
    !Array.isArray(doc.tokens) ||
    !doc.tokens.length
  )
    throw invalid()
  for (const s of doc.sequence) {
    if (
      !s ||
      !safeIndex(s.asset, durations.length) ||
      (s.noBorrow !== undefined && s.noBorrow !== true) ||
      !Number.isFinite(s.start) ||
      !Number.isFinite(s.end) ||
      s.start < 0 ||
      s.end <= s.start ||
      !Number.isFinite(durations[s.asset]) ||
      s.end > durations[s.asset] + eps
    )
      throw invalid()
  }
  const duration = sequenceLength(doc.sequence)
  if (!Number.isSafeInteger(Math.round(duration * 384000))) throw invalid()
  // Only a true source EOF implies a long, untranscribed tail. After
  // a cut a reviewed internal gap may legitimately end the document.
  const originalEnds = timed(doc.sequence)
    .filter((s) => Math.abs(s.end - durations[s.asset]) <= eps)
    .map((s) => s.stop)
  let last = 0,
    furthest: Token | undefined
  for (const t of doc.tokens) {
    if (
      !t ||
      !Number.isFinite(t.start) ||
      !Number.isFinite(t.end) ||
      t.start < last ||
      t.start - (furthest?.end ?? 0) > TAIL_LIMIT + eps ||
      t.end <= t.start ||
      t.end > duration + eps ||
      (t.kind === 'pause' &&
        !t.protected &&
        t.end - t.start > TAIL_LIMIT + eps &&
        Math.abs(originalEnds[lastBefore(originalEnds, (end) => end <= t.end + eps)] - t.end) <= eps) ||
      typeof t.speaker !== 'string' ||
      !t.speaker.trim() ||
      typeof t.deleted !== 'boolean' ||
      (t.kind !== 'word' && t.kind !== 'pause') ||
      (t.chapter!==undefined && (t.kind!=='word'||t.mediaOnly||!validLabel(t.chapter))) ||
      typeof t.text !== 'string' ||
      (t.kind === 'word' ? !t.text.trim() : t.text !== '') ||
      (t.keepSide !== undefined &&
        (t.kind !== 'pause' || t.protected || !['start', 'end', 'both'].includes(t.keepSide))) ||
      (t.keep !== undefined &&
        (t.kind !== 'pause' || !Number.isFinite(t.keep) || t.keep <= 0 || t.keep >= t.end - t.start)) ||
      (t.leadIn !== undefined &&
        (!Number.isFinite(t.leadIn) || t.leadIn < 0 || t.start - t.leadIn < (furthest?.end ?? 0) - eps)) ||
      (t.trim !== undefined && (t.protected || !validTrim(t.trim))) ||
      (t.protected && (t.deleted || t.keep !== undefined)) ||
      (t.originalPart !== undefined && (!t.originalText || !safeIndex(t.originalPart, 240))) ||
      (t.spaceBefore !== undefined && (t.kind !== 'word' || typeof t.spaceBefore !== 'boolean')) ||
      (t.originalText !== undefined &&
        (t.kind !== 'word' || typeof t.originalText !== 'string' || !t.originalText.trim())) ||
      (t.waveCut !== undefined &&
        (t.waveCut !== true || t.protected || (t.kind !== 'pause' && !t.mediaOnly))) ||
      [t.protected, t.reviewBefore, t.reviewAfter, t.unsure, t.audible, t.breakBefore, t.mediaOnly].some(
        (v) => v !== undefined && typeof v !== 'boolean',
      ) ||
      (furthest &&
        t.start < furthest.end - eps &&
        !(furthest.kind === 'word' && t.kind === 'word' && furthest.protected && t.protected))
    )
      throw invalid()
    last = t.start
    if (!furthest || t.end > furthest.end) furthest = t
  }
  if (duration - (furthest?.end ?? 0) > TAIL_LIMIT + eps) throw invalid()
}

type TimedSpan = Span & { offset: number; stop: number }
export function timed(sequence: Span[]) {
  let pos = 0
  return sequence.map((s) => {
    const offset = pos
    pos += s.end - s.start
    return { ...s, offset, stop: pos }
  })
}

export function mappedTime(sequence: Span[], at: number) {
  const spans = timed(sequence)
  const index = Math.max(
    0,
    lastBefore(spans, (p) => p.offset <= at),
  )
  const s = spans[index]
  return { asset: s.asset, time: Math.min(s.end, s.start + Math.max(0, at - s.offset)), index }
}

/** Split only where an edit or the underlying file/time changes. */
export function splitPlan(sequence: Span[], plan: Plan) {
  const spans = timed(sequence)
  const pieces: (Span & { offset: number })[] = []
  for (const clip of plan.clips) {
    let index = Math.max(
      0,
      lastBefore(spans, (s) => s.offset <= clip.start),
    )
    for (; index < spans.length; index++) {
      const s = spans[index]
      if (s.offset >= clip.end - eps) break
      const a = Math.max(clip.start, s.offset),
        b = Math.min(clip.end, s.stop)
      if (b - a > eps)
        pieces.push({
          asset: s.asset,
          start: s.start + (a - s.offset),
          end: s.start + (b - s.offset),
          offset: clip.offset + (a - clip.start),
          ...((clip.noBorrow && a - clip.start < eps) || (s.noBorrow && a - s.offset < eps)
            ? { noBorrow: true as const }
            : {}),
        })
    }
  }
  return pieces
}

function boundary(doc: Arrangement, index: number) {
  if (!safeIndex(index, doc.tokens.length + 1)) throw invalid()
  if (index === 0) return 0
  if (index === doc.tokens.length) return sequenceLength(doc.sequence)
  const token = doc.tokens[index]
  const at = mediaStart(token)
  let prevEnd = 0
  // A short nested reply is not an independent piece of the mixed track.
  for (let n = index - 1; n >= 0; n--) {
    const prev = doc.tokens[n]
    if (prev.end > at + eps)
      throw new Error(tr('不能从重叠发言中间拆开片段。', 'Cannot split overlapping voices.'))
    prevEnd = Math.max(prevEnd, prev.end)
    if (!prev.protected) break
  }
  if (token.reviewBefore && !token.deleted && !token.breakBefore && !token.leadIn && prevEnd < at - eps)
    return prevEnd
  return at
}
export function rangeOf(doc: Arrangement, a: number, b: number) {
  if (a > b || !safeIndex(a, doc.tokens.length) || !safeIndex(b, doc.tokens.length)) throw invalid()
  return { start: boundary(doc, a), end: boundary(doc, b + 1) }
}
const shift = (t: Token, delta: number): Token =>
  delta === 0 ? t : { ...t, start: Math.max(0, t.start + delta), end: t.end + delta }
export function section(doc: Arrangement, from: number, to: number): Arrangement {
  if (from === to) return { tokens: [], sequence: [] }
  const { start, end } = rangeOf(doc, from, to - 1)
  const pieces = splitPlan(doc.sequence, {
    clips: [{ start, end, offset: 0 }],
    total: end - start,
    cuts: [],
  })
  return {
    tokens: doc.tokens.slice(from, to).map((_, i) => shift(anchorGap(doc.tokens, from + i), -start)),
    sequence: pieces.map(({ offset: _, ...span }) => span),
  }
}
function selectable(doc: Arrangement, a: number, b: number) {
  const selection = section(doc, a, b + 1)
  if (!selection.tokens.some((t) => !t.deleted) || selection.tokens.some((t) => t.protected))
    throw new Error(tr('请选中未锁定且保留的片段。', 'Select retained, unlocked media.'))
  return selection
}

function hasHandles(d: Arrangement) {
  return d.tokens.some((t) => t.deleted || t.keep !== undefined)
}
export function capture(doc: Arrangement, a: number, b: number) {
  const selected = selectable(doc, a, b)
  if (hasHandles(doc)) checkAudio([doc], [selected], rangeOf(doc, a, b))
  return selected
}

export function join(sections: Arrangement[], separate = true): Arrangement {
  const tokens: Token[] = [],
    sequence: Span[] = []
  let offset = 0
  for (const section of sections) {
    if (!section.tokens.length) continue
    const mark = separate && tokens.length > 0
    section.tokens.forEach((t, i) => {
      const next = shift(anchorGap(section.tokens, i), offset)
      // The unlabelled 0–400 ms at the head belongs to this source. A
      // copy, reorder or deletion of the previous block must leave it here.
      if (!i && (mark || t.start > eps))
        tokens.push({
          ...next,
          ...(mark ? { breakBefore: true } : {}),
          ...(t.start > eps ? { leadIn: t.start } : {}),
        })
      else tokens.push(next)
    })
    for (const s of section.sequence) {
      const prev = sequence.at(-1)
      if (prev && prev.asset === s.asset && Math.abs(s.start - prev.end) < eps) prev.end = s.end
      else sequence.push({ ...s })
      offset += s.end - s.start
    }
  }
  if (!tokens.length) throw new Error(tr('请至少保留一个片段。', 'Keep at least one section.'))
  return { tokens, sequence }
}

export function hasProtectedPause(doc: Arrangement) {
  return doc.tokens.some((t) => t.protected && t.kind === 'pause')
}

// A trim at a join belongs to a particular piece of source audio. Moving
// its neighbour can change what gets cut without changing total length.
// Balance interval endpoints per asset, counting repeated source spans.
function checkReorder(doc: Arrangement, next: Arrangement) {
  if (hasHandles(doc)) checkAudio([doc], [next])
  return next
}

function checkAudio(
  before: Arrangement[],
  after: Arrangement[],
  selected?: { start: number; end: number },
) {
  const points: { asset: number; at: number; delta: number }[] = []
  function add(d: Arrangement, delta: number) {
    const plan = buildPlan(d.tokens, sequenceLength(d.sequence))
    if (selected && delta === 1) {
      // Compare only the intersection of the original plan with the copied span.
      plan.clips = plan.clips
        .map((c) => ({
          ...c,
          start: Math.max(c.start, selected.start),
          end: Math.min(c.end, selected.end),
        }))
        .filter((c) => c.end - c.start > eps)
    }
    for (const { asset, start, end } of splitPlan(d.sequence, plan)) {
      points.push({ asset, at: start, delta }, { asset, at: end, delta: -delta })
    }
  }
  for (const d of before) add(d, 1)
  for (const d of after) add(d, -1)
  points.sort((a, b) => a.asset - b.asset || a.at - b.at)
  for (let i = 0; i < points.length;) {
    const first = points[i++]
    let balance = first.delta
    while (i < points.length && points[i].asset === first.asset && points[i].at - first.at <= eps)
      balance += points[i++].delta
    if (balance !== 0)
      throw new Error(
        tr(
          '移动会改变剪口保留的原声。请一起移动相邻剪口，或先复位微调与停顿。',
          'This move would cut different audio. Include the adjacent cut or reset its trim or shortened gap first.',
        ),
      )
  }
}

export function reorderParagraphs(doc: Arrangement, order: number[]) {
  const rows = paragraphs(doc.tokens)
  if (
    order.length !== rows.length ||
    new Set(order).size !== rows.length ||
    order.some((i) => !Number.isInteger(i) || !rows[i])
  )
    throw new Error(tr('段落顺序无效。', 'Invalid paragraph order.'))
  if (order.every((v, i) => v === i)) return doc
  if (hasProtectedPause(doc))
    throw new Error(tr('请先完成尾段转写。', 'Finish transcribing the protected tail first.'))
  const groups: Arrangement[] = []
  let first = order[0]
  for (let pos = 0; pos < order.length; pos++) {
    const i = order[pos],
      row = rows[i]
    if (i !== pos && doc.tokens.slice(row.first, row.last + 1).some((t) => t.protected))
      throw new Error(
        tr(
          '重叠发言共用音轨，请保留锁定段落的顺序。',
          'Keep locked overlapping voices in their original positions.',
        ),
      )
    // Do not introduce a seam inside adjacent, unchanged overlapping speech.
    if (order[pos + 1] !== i + 1) {
      groups.push(section(doc, rows[first].first, row.last + 1))
      first = order[pos + 1]
    }
  }
  return checkReorder(doc, join(groups))
}

function without(doc: Arrangement, a: number, b: number) {
  const rest = join([section(doc, 0, a), section(doc, b + 1, doc.tokens.length)], false)
  relinkOriginals(doc.tokens, rest.tokens, [{ first: a, last: b, count: 0 }])
  return rest
}
export function removeSelection(doc: Arrangement, a: number, b: number) {
  const part = capture(doc, a, b)
  const rest = without(doc, a, b)
  if (hasHandles(doc)) checkAudio([doc], [rest, part])
  return rest
}
function insert(doc: Arrangement, at: number, clip: Arrangement) {
  boundary(doc, at)
  return join([section(doc, 0, at), clip, section(doc, at, doc.tokens.length)])
}
export function place(doc: Arrangement, at: number, clip: Arrangement) {
  const next = insert(doc, at, clip)
  if (hasHandles(doc) || hasHandles(clip)) checkAudio([doc, clip], [next])
  return next
}
export function relocate(doc: Arrangement, a: number, b: number, at: number) {
  boundary(doc, at)
  if (at >= a && at <= b + 1) return doc
  // Dragging is one atomic move. Its intermediate state never reaches
  // playback or the clipboard and need not itself be a valid edit.
  const part = selectable(doc, a, b)
  const rest = without(doc, a, b)
  return checkReorder(doc, insert(rest, at > b ? at - (b - a + 1) : at, part))
}

function audioView(sources: AudioSource[], sequence: Span[]): AudioSource {
  const spans = timed(sequence)
  const duration = spans.at(-1)!.stop
  const active = Array.from(new Set(sequence.map((s) => sources[s.asset])))
  const sampleRate = Math.max(...active.map((s) => s.sampleRate))
  const numberOfChannels = Math.max(...active.map((s) => s.numberOfChannels))
  const length = Math.round(duration * sampleRate)
  const peaks = new Float32Array(Math.min(180000, Math.max(256, Math.ceil(duration * 100))))
  const rates = new Map<number, ReturnType<typeof converter>>()
  const complete = () => active.every((source) => source.peaksReady?.() !== false)
  let whole = false
  function refresh() {
    whole = complete()
    let n = 0
    for (let i = 0; i < peaks.length; i++) {
      const time = ((i + 0.5) * duration) / peaks.length
      while (n + 1 < spans.length && spans[n].stop <= time) n++
      const s = spans[n],
        source = sources[s.asset]
      const index = Math.floor(((s.start + time - s.offset) / source.duration) * source.peaks.length)
      peaks[i] = source.peaks[index] ?? 0
    }
  }
  refresh()
  const edges = (index: number) => {
    const { offset, stop } = spans[index]
    return [Math.round(offset * sampleRate), Math.round(stop * sampleRate)]
  }
  /** Samples from one recording, optionally from before or after its piece. */
  async function piece(index: number, from: number, to: number, beyond = false, signal?: AbortSignal) {
    const out = Array.from({ length: numberOfChannels }, () => new Float32Array(to - from))
    const span = spans[index],
      source = sources[span.asset]
    const rate = source.sampleRate
    const offset = Math.round(span.start * sampleRate) + from - edges(index)[0]
    // A verified, slightly shorter decode can have a few missing samples
    // at EOF. Leave silence there on every read, even across a page edge.
    const end = Math.min(offset + to - from, Math.round((source.length * sampleRate) / rate))
    if (end <= offset) return out
    const pad = rate === sampleRate ? 0 : PAD + 1
    const first = Math.floor((offset * rate) / sampleRate) - pad,
      last = Math.ceil((end * rate) / sampleRate) + pad
    const lo = Math.max(first, beyond ? 0 : Math.round(span.start * rate), 0)
    const hi = Math.min(last, beyond ? source.length : Math.round(span.end * rate), source.length)
    if (hi <= lo) return out
    const raw = await source.read(lo, hi, signal)
    if (raw.length !== source.numberOfChannels || raw.some((c) => c.length !== hi - lo)) throw invalid()
    if (pad && !rates.has(rate)) rates.set(rate, converter(rate, sampleRate))
    const planes = raw.map((plane) => {
      if (!pad && lo === first && hi === last) return plane
      const extended = new Float32Array(last - first)
      extended.set(plane, lo - first)
      extended.fill(plane[0], 0, lo - first)
      extended.fill(plane[plane.length - 1], hi - first)
      return pad ? rates.get(rate)!(extended, first, offset, end) : extended
    })
    out.forEach((dest, channel) => {
      const data = planes[planes.length === 1 ? 0 : channel]
      if (data) dest.set(data)
    })
    return out
  }
  const canOpenOriginal =
    active.some((s) => s.original) && active.every((s) => !isDownmixed(s) || !!s.original)
  const original = canOpenOriginal
    ? {
        sampleRate: Math.max(...active.map((s) => (s.original ?? s).sampleRate)),
        numberOfChannels: Math.max(...active.map((s) => (s.original ?? s).numberOfChannels)),
        open(): AudioSource {
          const opened = new Map<AudioSource, AudioSource>()
          const closeAll = () => {
            for (const reader of opened.values()) reader.dispose?.()
            opened.clear()
          }
          try {
            const fullSources = sources.map((s) => {
              if (!active.includes(s) || !s.original) return s
              let reader = opened.get(s)
              if (!reader) {
                reader = s.original.open()
                opened.set(s, reader)
              }
              return reader
            })
            const view = audioView(fullSources, sequence)
            return {
              ...view,
              dispose() {
                view.dispose?.()
                closeAll()
              },
            }
          } catch (err) {
            closeAll()
            throw err
          }
        },
      }
    : undefined
  return {
    sampleRate,
    numberOfChannels,
    downmixed: active.some(isDownmixed),
    ...(original ? { original } : {}),
    length,
    duration,
    peaks,
    peaksReady() {
      // A recording can be complete without anybody listening here.
      if (!whole && complete()) refresh()
      return whole
    },
    onPeaks(cb) {
      const cleanup = active.map((source) =>
        source.onPeaks?.(() => {
          refresh()
          cb()
        }),
      )
      return () => cleanup.forEach((fn) => fn?.())
    },
    parts: spans.map((span, index) => {
      const [start, stop] = edges(index)
      const origin = Math.round(span.start * sampleRate)
      const source = sources[span.asset]
      const all = Math.floor((source.length * sampleRate) / source.sampleRate)
      return {
        start,
        stop,
        recording: source,
        origin,
        before: span.noBorrow ? 0 : origin,
        after: Math.max(0, all - origin - (stop - start)),
        read: (from, to, signal) => piece(index, from, to, true, signal),
      }
    }),
    async read(from, to, signal) {
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > length)
        throw invalid()
      const out = Array.from({ length: numberOfChannels }, () => new Float32Array(to - from))
      let index = Math.max(
        0,
        lastBefore(spans, (s) => Math.round(s.offset * sampleRate) <= from),
      )
      for (; index < spans.length; index++) {
        const [start, stop] = edges(index)
        if (start >= to) break
        const a = Math.max(start, from),
          b = Math.min(stop, to)
        if (b <= a) continue
        const planes = await piece(index, a, b, false, signal)
        // Everything that is heard goes through the mixer, which fades from one
        // recording to the next. Here only avoid a click in the plain sound.
        const edge = Math.min(Math.floor((stop - start) / 2), Math.round(sampleRate * 0.002))
        planes.forEach((plane, channel) => {
          const dest = out[channel]
          dest.set(plane, a - from)
          if (index > 0)
            for (let i = a; i < Math.min(b, start + edge); i++) dest[i - from] *= (i - start) / edge
          if (index + 1 < spans.length)
            for (let i = Math.max(a, stop - edge); i < b; i++) dest[i - from] *= (stop - i - 1) / edge
        })
      }
      return out
    },
  }
}

export function renderTrack(assets: Track[], sequence?: Span[]): Track {
  const base = assets[0]
  if (!sequence) return assets.length === 1 ? base : { ...base, assets }
  const firstPicture = sequence.map((s) => assets[s.asset]).find((t) => t.video)
  const buffer = audioView(
    assets.map((t) => t.buffer),
    sequence,
  )
  return {
    ...base,
    assets,
    sequence,
    buffer,
    duration: buffer.duration,
    video: firstPicture?.video,
    picture: undefined,
    partial: undefined,
  }
}
