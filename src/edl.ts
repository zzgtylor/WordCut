import { tr } from './i18n'
import { cutDetails, needsGapReview, type Trim } from './cutRanges'
import { doubtful } from './doubt'

export interface Word {
  /** Source alignment was uncertain in the gap immediately before this word. */
  reviewBefore?: boolean
  /** The same for the end of the recording. Only used on the last word. */
  reviewAfter?: boolean
  /** Recognition itself was not sure about this word. */
  unsure?: boolean
  text: string
  start: number
  end: number
  speaker: string
}
export function validLabel(label:unknown):label is string {
  return typeof label==='string' && !!label && label===label.trim() &&
    label.length<=120 && !/[\p{Cc}\u2028\u2029]/u.test(label)
}
export interface Token extends Word {
  /** A named chapter travels with the word, even through a structural edit. */
  chapter?: string
  kind: 'word' | 'pause'
  deleted: boolean
  /** Keep recognition and spelling corrections separate from media edits. */
  originalText?: string
  /** Index within a split correction sharing one original spelling. */
  originalPart?: number
  /** A spacing exception from the exact phrase the user chose to split. */
  spaceBefore?: boolean
  /** Offsets in ms, scoped to deletion or a particular shortened pause. */
  trim?: Trim
  /** Explicit waveform edges, not an automatic pause cut with speech padding. */
  waveCut?: boolean
  breakBefore?: boolean
  /** Opening audio owned by this clip before its first aligned word. */
  leadIn?: number
  /** Placeholder for a whole source clip with no timed text. */
  mediaOnly?: boolean
  /** Sustained audio with no aligned text. Never auto-trim. */
  audible?: boolean
  /** Seconds left in a shortened gap. Original timestamps are never rewritten. */
  keep?: number
  /** Which part of a shortened pause stays audible across sequence edits. */
  keepSide?: 'start' | 'end' | 'both'
  /** Locked media includes overlapping speech and untranscribed tails. */
  protected?: boolean
}
export type Range = { start: number; end: number }
export type Clip = Range & {
  offset: number
  /** Nobody speaks around the cut before this clip, so the sound may change
   * slowly: from this many seconds before the cut until as many after it. */
  soft?: number
  /** Fade inside the kept samples without borrowing the discarded word. */
  noBorrow?: true
}
export const MIN_PAUSE = 0.4
export { PRE_ROLL } from './cutRanges'
export const TAIL_LIMIT = 120
export const TIME_EPSILON = 1e-7

export { needsGapReview } from './cutRanges'

export function gapStatus(t: Token, threshold: number, keep: number) {
  if (
    t.kind !== 'pause' ||
    t.deleted ||
    t.protected ||
    !(keep > 0 && (t.keep ?? t.end - t.start) > Math.max(threshold, keep) + TIME_EPSILON)
  )
    return 'skip'
  return needsGapReview(t) ? 'review' : 'ready'
}

// U+22EF is a math symbol in Unicode, but also a common Chinese ellipsis.
export function punctuationOnly(text: string) {
  return /^[\p{P}⋯]+$/u.test(text)
}

/** A single mixed track cannot cut overlapping voices independently. Preserve both labels and lock their shared audio. */
export function tokenize(words: readonly Word[], duration: number): Token[] {
  if (!(duration > 0 && Number.isFinite(duration)))
    throw new Error(tr('音频时长无效。', 'Invalid recording duration.'))
  const out: Token[] = []
  let prevEnd = 0
  let tailReview = false
  for (const word of words) {
    if (
      typeof word?.text !== 'string' ||
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.start < 0 ||
      word.end < word.start
    )
      throw new Error(
        tr(
          '请检查逐词时间戳，起止时间必须为非负秒数。',
          'Check the word timestamps. Start and end times must be nonnegative seconds.',
        ),
      )
    const start = word.start,
      end = Math.min(duration, word.end)
    const text = word.text.trim()
    if (!text) continue
    if (end <= start) {
      if (out.length && punctuationOnly(text)) out[out.length - 1].text += text
      continue
    }
    const speaker =
      typeof word.speaker === 'string' && word.speaker.trim()
        ? word.speaker.trim()
        : tr('说话人 1', 'Speaker 1')
    if (
      start - prevEnd > MIN_PAUSE + TIME_EPSILON ||
      (!out.length && word.reviewBefore === true && start > TIME_EPSILON)
    ) {
      out.push({
        kind: 'pause',
        text: '',
        speaker: out.at(-1)?.speaker ?? speaker,
        start: prevEnd,
        end: start,
        ...(word.reviewBefore === true ? { reviewBefore: true } : {}),
        deleted: false,
      })
    }
    const token: Token = {
      text,
      start,
      end,
      speaker,
      kind: 'word',
      deleted: false,
      ...(word.unsure === true ? { unsure: true } : {}),
      ...(word.reviewBefore === true &&
      start - prevEnd > TIME_EPSILON &&
      start - prevEnd <= MIN_PAUSE + TIME_EPSILON
        ? { reviewBefore: true }
        : {}),
    }
    if (start < prevEnd) {
      const previous = out.at(-1)!
      // Starts must remain sorted for binary search, playback and captions.
      if (start < previous.start)
        throw new Error(tr('逐词时间戳顺序错误。', 'Word start times are out of order.'))
      previous.protected = token.protected = true
    }
    out.push(token)
    prevEnd = Math.max(prevEnd, end)
    tailReview = word.reviewAfter === true
  }
  if (!out.length)
    throw new Error(
      tr(
        '没有与音频匹配的逐词时间戳。请确认录音包含清晰的人声。',
        'No word timestamps match this recording. Check that it contains clear speech.',
      ),
    )
  if (duration - prevEnd > MIN_PAUSE + TIME_EPSILON || (tailReview && duration - prevEnd > TIME_EPSILON)) {
    if (tailReview && duration - prevEnd <= MIN_PAUSE + TIME_EPSILON) out.at(-1)!.reviewAfter = true
    out.push({
      kind: 'pause',
      text: '',
      start: prevEnd,
      end: duration,
      ...(duration - prevEnd > TAIL_LIMIT + TIME_EPSILON
        ? { protected: true }
        : tailReview
          ? { reviewBefore: true }
          : {}),
      speaker: out.at(-1)!.speaker,
      deleted: false,
    })
  }
  return out
}

export interface Paragraph {
  speaker: string
  start: number
  first: number
  last: number
  speakerIndex: number
}
export function paragraphs(tokens: readonly Token[]): Paragraph[] {
  const rows: Paragraph[] = []
  const speakers = new Map<string, number>()
  let chars = 0
  tokens.forEach((t, i) => {
    const prev = rows.at(-1)
    const lastText = tokens[i - 1]?.kind === 'pause' ? tokens[i - 2]?.text : tokens[i - 1]?.text
    if (
      !prev ||
      t.breakBefore ||
      t.speaker !== prev.speaker ||
      (t.kind === 'word' &&
        (chars >= 120 ||
          (chars >= 52 && (/[。！？.!?]$/.test(lastText || '') || tokens[i - 1].kind === 'pause'))))
    ) {
      if (!speakers.has(t.speaker)) speakers.set(t.speaker, speakers.size)
      rows.push({
        speaker: t.speaker,
        start: t.start,
        first: i,
        last: i,
        speakerIndex: speakers.get(t.speaker)!,
      })
      chars = 0
    } else prev.last = i
    chars += t.text.length
  })
  return rows
}

export function needsSpace(left: string, right: string, explicit?: boolean) {
  if (explicit !== undefined) return !!left && !!right && explicit
  if (/[\p{Script=Latin}\d.!?,;:\u201d]$/u.test(left) && /^[\p{Script=Latin}\d]/u.test(right)) return true
  // Korean separates words, but not a number or a foreign word from its ending.
  const korean = /^\p{Script=Hangul}/u.test(right)
  return korean
    ? /[\p{Script=Hangul}.!?,;:\u201d]$/u.test(left)
    : /\p{Script=Hangul}$/u.test(left) && /^[\p{Script=Latin}\d]/u.test(right)
}

export function transcript(tokens: readonly Token[]) {
  // Discarded takes must not contribute to the clean transcript's line breaks.
  let pendingBreak = false
  const retained: Token[] = []
  for (const t of tokens) {
    if (t.breakBefore || t.mediaOnly) pendingBreak = true
    if (t.deleted || t.mediaOnly) continue
    retained.push(pendingBreak && !t.breakBefore ? { ...t, breakBefore: true } : t)
    pendingBreak = false
  }
  return paragraphs(retained)
    .map((row) => {
      const body = retained.slice(row.first, row.last + 1).reduce((s, t) => {
        if (t.kind !== 'word') return s
        return s + (needsSpace(s, t.text, t.spaceBefore) ? ' ' : '') + t.text
      }, '')
      return body ? row.speaker + tr('　', ': ') + body : ''
    })
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Source time and edit time share one set of nominal, non-overlapping clips.
 * Audio crossfades borrow handles across each cut without shifting these times.
 */
export const LONG_FADE = 0.08
const BESIDE_SPEECH = 0.04
/** How far the nearest voice is from a time, before or after it. */
function silenceAround(tokens: readonly Token[]) {
  const voices: { start: number; until: number }[] = []
  for (const t of tokens) {
    if (t.kind === 'pause' && !t.audible && !t.reviewBefore && !t.protected && !t.waveCut) continue
    voices.push({ start: t.start, until: Math.max(t.end, voices.at(-1)?.until ?? 0) })
  }
  return (at: number) => {
    const i = lastBefore(voices, (v) => v.start <= at)
    return Math.min(i < 0 ? Infinity : at - voices[i].until, (voices[i + 1]?.start ?? Infinity) - at)
  }
}

function keptPause(t: Token | undefined) {
  return t?.kind === 'pause' && !t.deleted && !!t.keepSide && t.keep != null && t.keep > 0
}
export const HANDLE_SECONDS = 0.015

export function buildPlan(tokens: readonly Token[], duration: number, original = false) {
  const details = original ? [] : cutDetails(tokens, duration)
  const cuts: Range[] = details.map(({ start, end }) => ({ start, end })),
    clips: Clip[] = []
  let total = 0,
    cursor = 0,
    soft = 0,
    noBorrow = false
  const silence = silenceAround(cuts.length ? tokens : [])
  function keepUntil(end: number) {
    if (end <= cursor) return
    clips.push({
      start: cursor,
      end,
      offset: total,
      ...(noBorrow ? { noBorrow: true as const } : soft > HANDLE_SECONDS ? { soft } : {}),
    })
    total += end - cursor
  }
  for (const gap of details) {
    keepUntil(gap.start)
    // Only the margin *inside* the cut is available for crossfade handles.
    // Silence on the kept side cannot make a deleted syllable safe to borrow.
    const first = tokens[gap.first],
      last = tokens[gap.last],
      prev = tokens[gap.first - 1],
      next = tokens[gap.last + 1]
    let touchesSpeech = false
    for (let i = gap.first; i <= gap.last; i++) {
      const t = tokens[i]
      if (!t.waveCut && !t.audible && !t.reviewBefore && !(t.deleted && t.kind === 'word' && !t.mediaOnly))
        continue
      if (Math.min(t.start - gap.start, gap.end - t.end) < HANDLE_SECONDS - TIME_EPSILON) {
        touchesSpeech = true
        break
      }
    }
    noBorrow =
      (clips.length > 0 && touchesSpeech) ||
      (gap.first !== gap.last &&
        ((!first.deleted && first.keepSide === 'start') || (!last.deleted && last.keepSide === 'end'))) ||
      (first.deleted && keptPause(prev)) ||
      (last.deleted && keptPause(next))
    cursor = gap.end
    soft = Math.min(LONG_FADE, silence(gap.start) - BESIDE_SPEECH, silence(gap.end) - BESIDE_SPEECH)
  }
  keepUntil(duration)
  return { clips, cuts, total }
}
export type Plan = ReturnType<typeof buildPlan>
export function lastBefore<T>(list: readonly T[], predicate: (item: T) => boolean) {
  let lo = 0,
    hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (predicate(list[mid])) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
export function sourceAt(plan: Plan, pos: number) {
  const c =
    plan.clips[
      Math.max(
        0,
        lastBefore(plan.clips, (c) => c.offset <= pos),
      )
    ]
  return c ? Math.min(c.end, c.start + Math.max(0, pos - c.offset)) : 0
}
export function editedAt(plan: Plan, source: number) {
  const c = plan.clips[lastBefore(plan.clips, (c) => c.start <= source)]
  return c ? c.offset + (Math.min(source, c.end) - c.start) : 0
}

// Each patch stores just the fields that changed. Renaming by recorded
// indices makes undo unambiguous even when two speakers share a display name.
// A rough cut stores just the newly removed tokens and shortened gaps. Keeping
// both in one patch also makes one undo step survive a draft round trip.
type RoughCut = { type: 'rough'; indices: number[]; gaps: number[]; keep: number }
export type Span = Range & {
  asset: number
  /** An extracted cut must not borrow audio before this source in-point. */
  noBorrow?: true
}
export type Arrangement = { tokens: Token[]; sequence: Span[] }
export type SplicePatch = {
  type: 'splice'
  indices: []
  at: number
  /** The edit the user acted on can be later than the first changed metadata. */
  focus?: number
  /** Dragging or splitting text can move the focus relative to the old transcript. */
  undoFocus?: number
  before: Token[]
  after: Token[]
  previous?: Span[]
  next: Span[]
}
export type Patch =
  | { type: 'chapter'; indices: [number]; from: string; to: string }
  | SplicePatch
  | (RoughCut & { prior: (number | null)[] })
  | { type: 'toggle'; indices: number[] }
  | { type: 'shorten'; indices: number[]; keep: number; prior: (number | null)[] }
  /** The same text on both sides confirms a word that recognition was unsure about. */
  | { type: 'correct'; indices: number[]; from: string; to: string }
  | { type: 'rename'; indices: number[]; from: string; to: string }
export type SavedCut = { name:string; createdAt:number; hashes:string[]; document:Arrangement }
export type History = { tokens: Token[]; undo: Patch[]; redo: Patch[]; sequence?: Span[]; versions?:SavedCut[] }
export type Edit =
  | { type: 'chapter'; index:number; label:string }
  | (RoughCut & { threshold?: number; confirmedGaps?: number[] })
  | { type: 'compose'; document: Arrangement; focus?: number; undoFocus?: number }
  | { type: 'reset'; tokens: Token[] }
  | { type: 'complete'; history: History }
  | { type: 'toggle'; indices: number[] }
  | { type: 'shorten'; indices: number[]; keep: number; threshold?: number }
  | { type: 'correct'; index: number; to: string }
  | { type: 'rename'; from: string; to: string }
  | { type: 'undo' }
  | { type: 'redo' }

export function initial(tokens: Token[]): History {
  return { tokens, undo: [], redo: [] }
}

function patchFor(
  tokens: Token[],
  action: Exclude<Edit, { type: 'reset' | 'complete' | 'undo' | 'redo' | 'compose' }>,
): Patch | null {
  if(action.type==='chapter'){
    const word=tokens[action.index]
    const to=action.label.trim()
    if(word?.kind!=='word'||word.deleted||word.mediaOnly||(to&&!validLabel(to))||to===(word.chapter??''))return null
    return {type:'chapter', indices:[action.index],from:word.chapter??'',to}
  }
  if (action.type === 'correct') {
    const token = tokens[action.index]
    const to = action.to.trim()
    if (
      !token ||
      token.kind !== 'word' ||
      token.deleted ||
      !to ||
      (to === token.text && !doubtful(token)) ||
      to.length > 120 ||
      /[\r\n]/.test(to)
    )
      return null
    return { type: 'correct', indices: [action.index], from: token.text, to }
  }
  if (action.type === 'rename') {
    const from = action.from,
      to = action.to.trim()
    if (!to || to === from) return null
    const indices: number[] = []
    tokens.forEach((token, i) => {
      if (token.speaker === from) indices.push(i)
    })
    return indices.length ? { type: 'rename', indices, from, to } : null
  }
  const selected = Array.from(new Set(action.indices)).filter((i) => tokens[i] && !tokens[i].protected)
  if (action.type === 'rough') {
    const { keep } = action
    if (!Number.isFinite(keep) || keep <= 0) return null
    // Recheck the actual source even if a stale suggestion described a long
    // gap as a word. Explicit approvals allow shortening, never full deletion.
    if (selected.some((i) => needsGapReview(tokens[i]))) return null
    const confirmed = new Set(action.confirmedGaps)
    const indices = selected.filter((i) => !tokens[i].deleted && tokens[i].keep === undefined)
    const removed = new Set(indices)
    const gaps = [...new Set(action.gaps)].filter((i) => {
      const t = tokens[i]
      if (!t || removed.has(i)) return false
      const status = gapStatus(t, action.threshold ?? 0, keep)
      return status === 'ready' || (status === 'review' && confirmed.has(i))
    })
    if (!indices.length && !gaps.length) return null
    // Never accept a stale or malformed proposal that removes every remaining word.
    if (indices.length && !tokens.some((t, i) => t.kind === 'word' && !t.deleted && !removed.has(i)))
      return null
    return { type: 'rough', indices, gaps, keep, prior: gaps.map((i) => tokens[i].keep ?? null) }
  }
  if (action.type === 'shorten') {
    const keep = action.keep
    if (!Number.isFinite(keep) || keep < 0) return null
    const indices = selected.filter((i) => {
      const t = tokens[i]
      if (keep === 0) return t.kind === 'pause' && !t.deleted && t.keep != null
      return gapStatus(t, action.threshold ?? 0, keep) === 'ready'
    })
    return indices.length
      ? { type: 'shorten', indices, keep, prior: indices.map((i) => tokens[i].keep ?? null) }
      : null
  }
  const remove = selected.some((i) => !tokens[i].deleted)
  const indices = selected.filter((i) => tokens[i].deleted !== remove)
  return indices.length ? { type: 'toggle', indices } : null
}

// Keep only the changed run, never PCM or files, in a history entry.
function spliceFor(h: History, next: Arrangement, focus?: number, undoFocus?: number): SplicePatch | null {
  const a = h.tokens,
    b = next.tokens
  if (!b.length || !next.sequence.length) return null
  let at = 0,
    tail = 0
  while (at < Math.min(a.length, b.length) && a[at] === b[at]) at++
  if (at === a.length && at === b.length && h.sequence === next.sequence) return null
  while (tail < Math.min(a.length, b.length) - at && a[a.length - 1 - tail] === b[b.length - 1 - tail])
    tail++
  return {
    type: 'splice',
    indices: [],
    at,
    ...(focus !== undefined &&
    Number.isSafeInteger(focus) &&
    focus >= 0 &&
    focus < Math.max(a.length, b.length)
      ? { focus }
      : {}),
    ...(undoFocus !== undefined &&
    undoFocus !== focus &&
    Number.isSafeInteger(undoFocus) &&
    undoFocus >= 0 &&
    undoFocus < a.length
      ? { undoFocus }
      : {}),
    before: a.slice(at, a.length - tail),
    after: b.slice(at, b.length - tail),
    previous: h.sequence,
    next: next.sequence,
  }
}
export function applySplice(tokens: Token[], p: SplicePatch, backwards: boolean) {
  const insert = backwards ? p.before : p.after
  const remove = backwards ? p.after : p.before
  return tokens.slice(0, p.at).concat(insert, tokens.slice(p.at + remove.length))
}

export function edit(h: History, action: Edit): History {
  if (action.type === 'reset') return initial(action.tokens)
  if (action.type === 'complete') return action.history
  const backwards = action.type === 'undo'
  let { undo, redo } = h
  let patch: Patch
  if (backwards) {
    if (!undo.length) return h
    patch = undo.at(-1)!
    undo = undo.slice(0, -1)
    redo = [...redo, patch]
  } else if (action.type === 'redo') {
    if (!redo.length) return h
    patch = redo.at(-1)!
    redo = redo.slice(0, -1)
    undo = [...undo, patch]
  } else {
    const next =
      action.type === 'compose'
        ? spliceFor(h, action.document, action.focus, action.undoFocus)
        : patchFor(h.tokens, action)
    if (!next) return h
    patch = next
    undo = [...undo.slice(-99), patch]
    redo = []
  }
  if (patch.type === 'splice') {
    const sequence = backwards ? patch.previous : patch.next
    return {
      ...(h.versions ? {versions:h.versions} : {}),
      tokens: applySplice(h.tokens, patch, backwards),
      undo,
      redo,
      ...(sequence ? { sequence } : {}),
    }
  }
  const tokens = h.tokens.slice()
  function setGap(i: number, keep: number | null) {
    const t = tokens[i]
    if (t?.kind !== 'pause' || t.protected) return
    tokens[i] = { ...t }
    if (!keep) delete tokens[i].keep
    else tokens[i].keep = keep
  }
  if (patch.type === 'rough')
    patch.gaps.forEach((i, j) => setGap(i, backwards ? patch.prior[j] : patch.keep))
  patch.indices.forEach((i, j) => {
    const t = tokens[i]
    if (!t) return
    if(patch.type==='chapter'){
      const chapter=backwards ? patch.from:patch.to
      const {chapter:_,...rest}=t
      tokens[i]=chapter?{...rest,chapter}:rest
    } else if (patch.type === 'correct' && patch.from === patch.to) {
      const { unsure: _, ...rest } = t
      tokens[i] = backwards ? { ...rest, unsure: true } : rest
    } else if (patch.type === 'correct') {
      const originalText = t.originalText ?? t.text
      const text = backwards ? patch.from : patch.to
      tokens[i] = { ...t, text, originalText }
      if (text === originalText && t.originalPart === undefined) delete tokens[i].originalText
    } else if (patch.type === 'rename') {
      tokens[i] = { ...t, speaker: backwards ? patch.from : patch.to }
    } else if (!t.protected) {
      if (patch.type === 'toggle') tokens[i] = { ...t, deleted: !t.deleted }
      else if (patch.type === 'rough') tokens[i] = { ...t, deleted: !backwards }
      else setGap(i, backwards ? patch.prior[j] : patch.keep)
    }
  })
  return { tokens, undo, redo, ...(h.versions ? {versions:h.versions} : {}), ...(h.sequence ? { sequence: h.sequence } : {}) }
}

export const fmt = (seconds: number, tenth = false) => {
  const s = Math.max(0, Math.floor(seconds * (tenth ? 10 : 1) + TIME_EPSILON))
  const t = tenth ? Math.floor(s / 10) : s
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    (t >= 3600 ? pad(Math.floor(t / 3600)) + ':' : '') +
    pad(Math.floor(t / 60) % 60) +
    ':' +
    pad(t % 60) +
    (tenth ? '.' + (s % 10) : '')
  )
}
export const fillerKey = (t: Token) => t.text.replace(/[\s\p{P}]/gu, '').toLowerCase()
export const defaultFillers = ['呃', '额', '嗯', 'um', 'uh']
export const fillerWords = [
  '嗯',
  '呃',
  '啊',
  '那个',
  '就是',
  '然后',
  '额',
  '呐',
  '唔',
  'uh',
  'um',
  'erm',
  'uhh',
  'umm',
]
