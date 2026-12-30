import type { Span } from './recognize'
import type { AudioSource } from './source'
import { MIN_PAUSE, needsSpace, TIME_EPSILON, type Word } from './edl'
import { tr } from './i18n'
import { converter, PAD } from './resample'

export type AsrWindow = { start: number; end: number; from: number; to: number }
export type Chunk = {
  text: string
  timestamp: [number, number | null]
  reviewBefore?: true
  reviewAfter?: true
  unsure?: true
  /** Original clocked spelling before an untimed prefix was restored. */
  timedText?: string
}
const CONTEXT = 2

// Each model call is at most 30 s. Overlap is context for matching a common
// boundary word. A preview never reads the rest of the source for context.
export function* windows(start: number, end: number): Generator<AsrWindow> {
  for (let from = start; from < end;) {
    // The preview may stop mid-word. Give a resumed call the same left
    // context as a normal window. mergeWindow discards pre-boundary words.
    const left = Math.max(0, from - CONTEXT)
    const to = end - left <= 30 ? end : from + 20
    yield { start: left, end: Math.min(end, to + CONTEXT), from, to }
    from = to
  }
}

// Limit additional scratch space even when a source has many channels.
export async function readMono(
  source: AudioSource,
  window: AsrWindow,
  signal?: AbortSignal,
  peaks?: Float32Array,
) {
  const first = Math.round(window.start * source.sampleRate)
  const end = Math.min(source.length, Math.round(window.end * source.sampleRate))
  const step = Math.min(2 * source.sampleRate, Math.floor(1048576 / source.numberOfChannels))
  const mono = new Float32Array(Math.max(0, end - first))
  for (let i = first; i < end; i += step) {
    signal?.throwIfAborted()
    const channels = await source.read(i, Math.min(end, i + step))
    signal?.throwIfAborted()
    if (
      peaks &&
      (channels.length !== source.numberOfChannels ||
        channels.some((d) => d.length !== Math.min(end - i, step)))
    )
      peaks.fill(NaN)
    for (const data of channels) {
      for (let j = 0; j < data.length; j++) {
        const k = i - first + j
        mono[k] += data[j] / channels.length
        if (peaks) {
          const frame = Math.floor((k * 100) / source.sampleRate)
          peaks[frame] = Math.max(peaks[frame], Math.abs(data[j]))
        }
      }
    }
  }
  return mono
}

export function whisperSamples(input: Float32Array, sampleRate: number) {
  if (sampleRate === 16000) return input
  const padded = new Float32Array(input.length + 2 * PAD)
  padded.set(input, PAD)
  return converter(sampleRate, 16000)(padded, -PAD, 0, Math.round((input.length * 16000) / sampleRate))
}

function joinText(a: string, b: string) {
  return a + (needsSpace(a, b) ? ' ' : '') + b
}

// Remember the timed part of a merged word just for seam matching. This
// evidence stays off the serialized transcript and cannot retain old jobs.
type PointParts = { base: string; prefix: string; suffix: string }
const pointParts = new WeakMap<Word, PointParts>()

// IndexedDB clones Word objects. Keep the timed/untimed split separately for
// checkpoint replay, never in exported projects or the visible transcript.
export type SeamEvidence = Array<[number, PointParts]>
export function captureSeams(words: Word[]): SeamEvidence {
  const parts: SeamEvidence = []
  for (const [i, word] of words.entries()) {
    const evidence = pointParts.get(word)
    if (evidence) parts.push([i, { ...evidence }])
  }
  return parts
}
export function restoreSeams(words: Word[], parts: SeamEvidence = []) {
  if (!Array.isArray(parts) || parts.length > words.length) return false
  let previous = -1
  for (const item of parts) {
    if (!Array.isArray(item) || item.length !== 2) return false
    const [i, p] = item
    if (!Number.isInteger(i) || i <= previous || i >= words.length || !p ||
      typeof p.base !== 'string' || typeof p.prefix !== 'string' || typeof p.suffix !== 'string' ||
      p.prefix + p.base + p.suffix !== key(words[i])) return false
    pointParts.set(words[i], { prefix: p.prefix, base: p.base, suffix: p.suffix })
    previous = i
  }
  return true
}

// Whisper's 20 ms alignment grid occasionally assigns two pieces the same tick.
// Keep them in one selectable unit, without inventing an extra audio interval.
// Speech without any usable time is an error, unless the caller collects its
// approximate time in `lost`.
export function alignedWords(chunks: Chunk[], window: AsrWindow, speaker: string, lost?: number[]): Word[] {
  const words: Word[] = []
  let pending = ''
  let pendingUnsure = false
  let pendingAt = 0,
    pendingEnd = 0
  const close = (a: number, b: number) => Math.abs(a - b) <= MIN_PAUSE + TIME_EPSILON
  const owned = (at: number) => at >= window.from && at < window.to
  function finishPending() {
    const last = words.at(-1)
    // Pieces without an end require an owned clock. Keep explicit
    // points on their nearby overlap clocks until the seam is selected.
    if (
      last &&
      (owned(mid(last)) || pendingUnsure) &&
      close(pendingAt, last.end) &&
      close(pendingEnd, last.end)
    ) {
      if (pendingUnsure) {
        const parts = pointParts.get(last) ?? { base: key(last), prefix: '', suffix: '' }
        parts.suffix += normalizeKey(pending)
        pointParts.set(last, parts)
      }
      last.text = joinText(last.text, pending)
      if (pendingUnsure) last.unsure = true
      if (pendingEnd > last.end + TIME_EPSILON && last.end < window.end - TIME_EPSILON)
        last.reviewAfter = true
    } else if (
      (owned(pendingAt) || (pendingAt === window.to && window.to === window.end)) &&
      /[\p{L}\p{N}]/u.test(pending)
    ) {
      if (lost) lost.push(pendingAt)
      else
        throw new Error(
          tr(
            '本段语音缺少有效时间戳。请指定录音语言或换用其他模型重试。',
            'Speech has no usable timing in this segment. Choose the recording language or retry with another model.',
          ),
        )
    }
    pending = ''
    pendingUnsure = false
  }
  for (const { text: raw, timestamp, unsure, timedText, reviewBefore, reviewAfter } of chunks) {
    const text = raw.trim()
    if (!text || !timestamp) continue
    const [begin, finish] = timestamp
    // A final point can qualify the last word, but cannot own an interval
    // or cross an overlap seam into the neighbouring window.
    const terminal = begin === finish && begin === window.end - window.start && window.to === window.end
    if (!Number.isFinite(begin) || begin < 0 || (!terminal && begin >= window.end - window.start)) continue
    const prev = words.at(-1)
    if (/^\p{P}+$/u.test(text) && (prev || pending)) {
      if (pending) pending += text
      else if (prev) prev.text += text
      continue
    }
    if (finish !== null && (!Number.isFinite(finish) || finish < begin)) continue
    const onset = window.start + begin
    const start = Math.max(prev?.end ?? window.start, onset)
    const end = finish === null ? onset : Math.min(window.end, window.start + finish)
    if (end <= start) {
      // An explicit ASR point in the overlap may qualify the same clock
      // in both decodes. Discard unanchored context in finishPending.
      const point = begin === finish
      if (!point && !owned(onset)) continue
      if (pending && !close(onset, pendingAt)) finishPending()
      if (!pending) pendingAt = onset
      pendingEnd = onset
      pending = joinText(pending, text)
      pendingUnsure ||= point || !!unsure
      continue
    }
    if (
      pending &&
      ((!pendingUnsure && !owned((start + end) / 2)) ||
        !close(start, pendingAt) ||
        !close(start, pendingEnd))
    )
      finishPending()
    const word: Word = {
      text: joinText(pending, text),
      start,
      end,
      speaker,
      ...(unsure || pendingUnsure ? { unsure: true } : {}),
      ...((reviewBefore || !!pending) && start > (prev?.end ?? window.start) + TIME_EPSILON
        ? { reviewBefore: true }
        : {}),
      ...(reviewAfter && end < window.end - TIME_EPSILON ? { reviewAfter: true } : {}),
    }
    if (pendingUnsure || timedText) {
      const base = normalizeKey(timedText ?? text)
      const prefix = key(word).slice(0, -base.length)
      pointParts.set(word, { base, prefix, suffix: '' })
    }
    words.push(word)
    pending = ''
    pendingUnsure = false
  }
  if (pending) finishPending()
  return words
}

const mid = (w: Word) => (w.start + w.end) / 2
const key = (w: Word) => normalizeKey(w.text)
const normalizeKey = (text: string) => text.toLowerCase().replace(/[\p{P}\s]/gu, '')

// Whisper rounds each boundary to 20 ms. Only compare this tolerance
// inside an anchored reading, never when assigning ownership of a word.
const tick = 0.02 + TIME_EPSILON

function copyWord(word: Word, patch: Partial<Word>): Word {
  const copy = { ...word, ...patch }
  const parts = pointParts.get(word)
  if (parts) pointParts.set(copy, parts)
  return copy
}

// Use the longest common continuous reading before falling back to local
// point repair. Keep punctuation and word spaces here (12 and 1.2 differ).
// Only examine the shared context, regardless of the transcript length.
function continuousReading(left: Word[], i: number, right: Word[], j: number, at: number) {
  const speaker = left[i].speaker
  function continues(run: Word[], k: number) {
    const next = run[k + 1]
    return (
      next &&
      next.start < at + CONTEXT &&
      next.speaker === speaker &&
      next.start - run[k].end < MIN_PAUSE &&
      !next.reviewBefore &&
      !run[k].reviewAfter &&
      !sentenceEnd.test(run[k].text)
    )
  }
  let a = i,
    b = j
  let x = left[i].text,
    y = right[j].text
  let endLeft = -1,
    endRight = -1
  while (true) {
    if (x === y) {
      const overlap = Math.min(left[a].end, right[b].end) - Math.max(left[i].start, right[j].start)
      const duration = Math.max(left[a].end - left[i].start, right[b].end - right[j].start)
      if (
        (a > i || b > j) &&
        overlap > duration / 2 &&
        left[a].start < right[b].end &&
        right[b].start < left[a].end &&
        !(continues(left, a) && left[a + 1].start < right[b].end - TIME_EPSILON) &&
        !(continues(right, b) && right[b + 1].start < left[a].end - TIME_EPSILON)
      ) {
        endLeft = a
        endRight = b
      }
      if (!continues(left, a) || !continues(right, b)) break
      x = joinText(x, left[++a].text)
      y = joinText(y, right[++b].text)
    } else if (x.startsWith(y) && continues(right, b)) {
      y = joinText(y, right[++b].text)
    } else if (y.startsWith(x) && continues(left, a)) {
      x = joinText(x, left[++a].text)
    } else break
  }
  if (endLeft < 0) return
  // The point-repair path below owns a truncated tail and its continuation.
  if (
    (endLeft === left.length - 1 && continues(right, endRight)) ||
    (endRight === right.length - 1 && continues(left, endLeft))
  )
    return
  const first = left.slice(i, endLeft + 1)
  const second = right.slice(j, endRight + 1)
  const uncertain = (run: Word[]) => run.some((w) => w.unsure || pointParts.has(w))
  const firstUncertain = uncertain(first)
  const preferRight = firstUncertain !== uncertain(second) ? firstUncertain : second.length > first.length
  const fits = (run: Word[], start: number, end: number, replacement: Word[]) =>
    (!start || run[start - 1].end <= replacement[0].start + TIME_EPSILON) &&
    (!run[end + 1] || replacement.at(-1)!.end <= run[end + 1].start + TIME_EPSILON)
  if (preferRight ? !fits(left, i, endLeft, second) : !fits(right, j, endRight, first)) return
  // A matching transcript cannot clear a warning about adjacent audio.
  const chosen = preferRight ? second : first
  const other = preferRight ? first : second
  function retainWarning(index: number, flag: 'reviewBefore' | 'reviewAfter') {
    const word = chosen[index]
    if (word[flag]) return
    const copy = copyWord(word, { [flag]: true })
    chosen[index] = copy
    if (preferRight) right[j + index] = copy
    else left[i + index] = copy
  }
  if (other[0].reviewBefore) retainWarning(0, 'reviewBefore')
  if (other.at(-1)?.reviewAfter) retainWarning(chosen.length - 1, 'reviewAfter')
  return { first, second, preferRight }
}

// A point can attach to opposite sides of a word boundary in two decodes.
// Compare continuous speech from a shared onset before copying any fragment.
// Stop at the first common text AND clock boundary, or a truncated window.
function sharedReading(left: Word[], i: number, right: Word[], j: number) {
  const speaker = left[i].speaker
  const onset = left[i].start - right[j].start
  const alignedEnd = (delta: number) => Math.abs(delta) <= tick || Math.abs(delta - onset) <= tick
  const overlaps = (a: number, b: number) => {
    const overlap = Math.min(left[a].end, right[b].end) - Math.max(left[i].start, right[j].start)
    return overlap > Math.max(left[a].end - left[i].start, right[b].end - right[j].start) / 2
  }
  let a = i,
    b = j
  let x = key(left[a]),
    y = key(right[b])
  function canExtend(words: Word[], index: number) {
    const next = words[index + 1]
    return next && next.speaker === speaker && next.start - words[index].end <= MIN_PAUSE
  }
  while (true) {
    const delta = left[a].end - right[b].end
    if (x === y) {
      // A truncated reading may finish at a shared boundary *inside*
      // the other reading. Keep its continuation on the same clock.
      if (alignedEnd(delta) && overlaps(a, b)) {
        if (a === left.length - 1 && canExtend(right, b) && right[b + 1].start - right[b].end <= tick) {
          y += key(right[++b])
          break
        }
        if (b === right.length - 1 && canExtend(left, a) && left[a + 1].start - left[a].end <= tick) {
          x += key(left[++a])
          break
        }
        if (a !== i || b !== j) break
        if (
          !canExtend(left, a) ||
          !canExtend(right, b) ||
          Math.abs(left[a + 1].start - right[b + 1].start) <= TIME_EPSILON
        )
          return
      }
      if (!canExtend(left, a) || !canExtend(right, b)) return
      x += key(left[++a])
      y += key(right[++b])
    } else if (y.startsWith(x)) {
      if (a === left.length - 1 && delta < -TIME_EPSILON) break
      if (!canExtend(left, a)) return
      x += key(left[++a])
    } else if (x.startsWith(y)) {
      if (b === right.length - 1 && delta > TIME_EPSILON) break
      if (!canExtend(right, b)) return
      y += key(right[++b])
    } else return
  }
  const first = left.slice(i, a + 1)
  const second = right.slice(j, b + 1)
  const firstUnsure = first.some((w) => w.unsure)
  const secondUnsure = second.some((w) => w.unsure)
  if (x !== y && !firstUnsure && !secondUnsure) return
  // Prefer a complete reading, then independently timed words over attached
  // fragments. Keep real repetitions by comparing the entire normalized run.
  const preferRight = x !== y ? y.length > x.length : firstUnsure && !secondUnsure
  if (preferRight && i && left[i - 1].end > right[j].start + TIME_EPSILON) return
  if (!preferRight && j && right[j - 1].end > left[i].start + TIME_EPSILON) return
  if (preferRight && left[a + 1] && right[b].end > left[a + 1].start + TIME_EPSILON) return
  if (!preferRight && right[b + 1] && left[a].end > right[b + 1].start + TIME_EPSILON) return
  return { first, second, preferRight }
}

const sentenceEnd = /[.!?。！？…]+[”’」』】)"']*$/u

function preserveRunWarnings(chosen: Word[], other: Word[]) {
  if (!chosen.length || !other.length) return
  if (other[0].reviewBefore) chosen[0].reviewBefore = true
  if (other.at(-1)?.reviewAfter) chosen[chosen.length - 1].reviewAfter = true
  for (let m = 1; m < other.length; m++) {
    if (!other[m].reviewBefore) continue
    const gapStart = other[m - 1].end
    const gapEnd = other[m].start
    for (let k = 1; k < chosen.length; k++) {
      const cStart = chosen[k - 1].end
      const cEnd = chosen[k].start
      const gapOverlap =
        cEnd > cStart + TIME_EPSILON &&
        gapEnd > gapStart + TIME_EPSILON &&
        Math.min(cEnd, gapEnd) > Math.max(cStart, gapStart) + TIME_EPSILON
      const sameEdge =
        Math.abs(cEnd - gapEnd) <= tick &&
        (cEnd > cStart + TIME_EPSILON || gapEnd <= gapStart + TIME_EPSILON)
      if (gapOverlap || sameEdge) {
        chosen[k].reviewBefore = true
        break
      }
    }
  }
}

function resolveSeamConflict(
  out: Word[],
  words: Word[],
  stop: number,
  start: number,
  at: number,
  replaced: Word[],
) {
  const overlapOf = (a: number, b: number, c: number, d: number) => Math.min(b, d) - Math.max(a, c)
  const rightTailFollows = (l1: number, r1: number) =>
    r1 + 1 < words.length &&
    words[r1 + 1].speaker === out[l1].speaker &&
    words[r1 + 1].start - words[r1].end <= MIN_PAUSE + TIME_EPSILON &&
    words[r1 + 1].end > at + CONTEXT + TIME_EPSILON
  const leftTailTruncated = (l1: number, r1: number) =>
    l1 === out.length - 1 &&
    out[l1].end >= at + CONTEXT - tick &&
    (words[r1].end > out[l1].end + tick || rightTailFollows(l1, r1))
  const commit = (l0: number, l1: number, r0: number, r1: number) => {
    const leftStart = out[l0].start,
      leftEnd = out[l1].end
    const rightStart = words[r0].start,
      rightEnd = words[r1].end
    const overlap = overlapOf(leftStart, leftEnd, rightStart, rightEnd)
    const duration = Math.max(leftEnd - leftStart, rightEnd - rightStart)
    if (
      Math.min(leftStart, rightStart) >= at ||
      Math.max(leftEnd, rightEnd) <= at ||
      overlap <= duration / 2 + TIME_EPSILON
    )
      return
    const leftRun = out.slice(l0, l1 + 1)
    const rightRun = words.slice(r0, r1 + 1)
    const leftKey = leftRun.map(key).join('')
    const rightKey = rightRun.map(key).join('')
    if (!leftKey || !rightKey || leftKey === rightKey) return
    const weakRightHead =
      r0 === 0 &&
      rightStart > leftStart + tick &&
      overlapOf(out[l0].start, out[l0].end, words[r0].start, words[r0].end) <=
        (out[l0].end - out[l0].start) / 2 + TIME_EPSILON
    const rightTailCertain = !words[r1].unsure || (rightTailFollows(l1, r1) && !words[r1 + 1].unsure)
    const preferRight =
      ((!rightRun.some((w) => w.unsure) && leftRun.some((w) => w.unsure)) ||
        (leftTailTruncated(l1, r1) && !weakRightHead && rightTailCertain)) &&
      (!l0 || out[l0 - 1].end <= rightStart + TIME_EPSILON) &&
      (!out[l1 + 1] || rightEnd <= out[l1 + 1].start + TIME_EPSILON)
    const chosen = (preferRight ? rightRun : leftRun).map((w) => copyWord(w, { unsure: true }))
    preserveRunWarnings(chosen, preferRight ? leftRun : rightRun)
    if (!preferRight && rightEnd > leftEnd + TIME_EPSILON && !words[r1 + 1])
      chosen[chosen.length - 1].reviewAfter = true
    if (preferRight) replaced.push(...out.splice(l0, leftRun.length, ...chosen))
    else out.splice(l0, leftRun.length, ...chosen)
    return { stop: l0 + chosen.length, start: r1 + 1 }
  }
  const tryBridge = (i: number, j: number) => {
    const speaker = out[i].speaker
    if (
      words[j].speaker !== speaker ||
      overlapOf(out[i].start, out[i].end, words[j].start, words[j].end) <= TIME_EPSILON
    )
      return
    const sameSentence = (run: Word[], k: number) =>
      k >= 0 &&
      k + 1 < run.length &&
      run[k].speaker === speaker &&
      run[k + 1].speaker === speaker &&
      run[k].end > at - CONTEXT &&
      run[k + 1].start < at + CONTEXT &&
      run[k + 1].start - run[k].end <= MIN_PAUSE + TIME_EPSILON &&
      !sentenceEnd.test(run[k].text)
    const matchForward = (a: number, b: number) => {
      if (
        out[a].speaker !== speaker ||
        words[b].speaker !== speaker ||
        overlapOf(out[a].start, out[a].end, words[b].start, words[b].end) <= TIME_EPSILON
      )
        return
      let la = a,
        rb = b
      let lk = key(out[la]),
        rk = key(words[rb])
      if (!lk || !rk) return
      while (lk !== rk) {
        if (rk.startsWith(lk) && sameSentence(out, la) && out[la + 1].start < words[rb].end - TIME_EPSILON) {
          const next = key(out[++la])
          if (!next) return
          lk += next
        } else if (
          lk.startsWith(rk) &&
          sameSentence(words, rb) &&
          words[rb + 1].start < out[la].end - TIME_EPSILON
        ) {
          const next = key(words[++rb])
          if (!next) return
          rk += next
        } else return
      }
      return overlapOf(out[a].start, out[la].end, words[b].start, words[rb].end) > TIME_EPSILON
        ? { l: la, r: rb }
        : undefined
    }
    const matchBackward = (a: number, b: number) => {
      if (
        out[a].speaker !== speaker ||
        words[b].speaker !== speaker ||
        overlapOf(out[a].start, out[a].end, words[b].start, words[b].end) <= TIME_EPSILON
      )
        return
      let la = a,
        rb = b
      let lk = key(out[la]),
        rk = key(words[rb])
      if (!lk || !rk) return
      while (lk !== rk) {
        if (rk.endsWith(lk) && sameSentence(out, la - 1) && out[la - 1].end > words[rb].start + TIME_EPSILON) {
          const prev = key(out[--la])
          if (!prev) return
          lk = prev + lk
        } else if (
          lk.endsWith(rk) &&
          sameSentence(words, rb - 1) &&
          words[rb - 1].end > out[la].start + TIME_EPSILON
        ) {
          const prev = key(words[--rb])
          if (!prev) return
          rk = prev + rk
        } else return
      }
      return overlapOf(out[la].start, out[a].end, words[rb].start, words[b].end) > TIME_EPSILON
        ? { l: la, r: rb }
        : undefined
    }
    const seed = matchForward(i, j)
    if (!seed) return
    let ml0 = i,
      mr0 = j,
      ml1 = seed.l,
      mr1 = seed.r
    while (sameSentence(out, ml0 - 1) && sameSentence(words, mr0 - 1)) {
      const m = matchBackward(ml0 - 1, mr0 - 1)
      if (!m) break
      ml0 = m.l
      mr0 = m.r
    }
    while (sameSentence(out, ml1) && sameSentence(words, mr1)) {
      const m = matchForward(ml1 + 1, mr1 + 1)
      if (!m) break
      ml1 = m.l
      mr1 = m.r
    }
    let l0 = ml0,
      r0 = mr0,
      l1 = ml1,
      r1 = mr1
    while (true) {
      if (sameSentence(out, l0 - 1) && out[l0 - 1].end > words[r0].start + TIME_EPSILON) l0--
      else if (sameSentence(words, r0 - 1) && words[r0 - 1].end > out[l0].start + TIME_EPSILON) r0--
      else if (
        sameSentence(out, l0 - 1) &&
        sameSentence(words, r0 - 1) &&
        out[l0 - 1].start >= words[r0 - 1].end - TIME_EPSILON &&
        out[l0 - 1].end <= words[r0].start + TIME_EPSILON
      )
        l0--
      else if (
        sameSentence(out, l0 - 1) &&
        sameSentence(words, r0 - 1) &&
        words[r0 - 1].start >= out[l0 - 1].end - TIME_EPSILON &&
        words[r0 - 1].end <= out[l0].start + TIME_EPSILON
      )
        r0--
      else if (
        sameSentence(out, l0 - 1) &&
        sameSentence(words, r0 - 1) &&
        overlapOf(out[l0 - 1].start, out[l0 - 1].end, words[r0 - 1].start, words[r0 - 1].end) >
          TIME_EPSILON &&
        key(out[l0 - 1]) !== key(words[r0 - 1])
      ) {
        l0--
        r0--
      } else break
    }
    while (true) {
      if (sameSentence(out, l1) && out[l1 + 1].start < words[r1].end - TIME_EPSILON) l1++
      else if (sameSentence(words, r1) && words[r1 + 1].start < out[l1].end - TIME_EPSILON) r1++
      else if (
        sameSentence(out, l1) &&
        sameSentence(words, r1) &&
        out[l1 + 1].start >= words[r1].end - TIME_EPSILON &&
        out[l1 + 1].end <= words[r1 + 1].start + TIME_EPSILON
      )
        l1++
      else if (
        sameSentence(out, l1) &&
        sameSentence(words, r1) &&
        words[r1 + 1].start >= out[l1].end - TIME_EPSILON &&
        words[r1 + 1].end <= out[l1 + 1].start + TIME_EPSILON
      )
        r1++
      else if (
        sameSentence(out, l1) &&
        sameSentence(words, r1) &&
        overlapOf(out[l1 + 1].start, out[l1 + 1].end, words[r1 + 1].start, words[r1 + 1].end) >
          TIME_EPSILON &&
        key(out[l1 + 1]) !== key(words[r1 + 1])
      ) {
        l1++
        r1++
      } else break
    }
    while (true) {
      let ml = l1,
        mr = r1
      while (sameSentence(out, ml) && sameSentence(words, mr)) {
        const m = matchForward(ml + 1, mr + 1)
        if (!m) break
        ml = m.l
        mr = m.r
      }
      if (ml === l1 && mr === r1) break
      let nl = ml,
        nr = mr
      while (true) {
        if (sameSentence(out, nl) && out[nl + 1].start < words[nr].end - TIME_EPSILON) nl++
        else if (sameSentence(words, nr) && words[nr + 1].start < out[nl].end - TIME_EPSILON) nr++
        else if (
          sameSentence(out, nl) &&
          sameSentence(words, nr) &&
          overlapOf(out[nl + 1].start, out[nl + 1].end, words[nr + 1].start, words[nr + 1].end) >
            TIME_EPSILON &&
          key(out[nl + 1]) !== key(words[nr + 1])
        ) {
          nl++
          nr++
        } else break
      }
      if (nl === ml && nr === mr) break
      if (
        (nl === ml &&
          nr === mr + 1 &&
          overlapOf(out[ml].start, out[ml].end, words[nr].start, words[nr].end) <=
            (words[nr].end - words[nr].start) / 2 + TIME_EPSILON) ||
        (nr === mr &&
          nl === ml + 1 &&
          overlapOf(out[nl].start, out[nl].end, words[mr].start, words[mr].end) <=
            (out[nl].end - out[nl].start) / 2 + TIME_EPSILON)
      )
        break
      l1 = nl
      r1 = nr
    }
    while (true) {
      let ml = l0,
        mr = r0
      while (sameSentence(out, ml - 1) && sameSentence(words, mr - 1)) {
        const m = matchBackward(ml - 1, mr - 1)
        if (!m) break
        ml = m.l
        mr = m.r
      }
      if (ml === l0 && mr === r0) break
      let nl = ml,
        nr = mr
      while (true) {
        if (sameSentence(out, nl - 1) && out[nl - 1].end > words[nr].start + TIME_EPSILON) nl--
        else if (sameSentence(words, nr - 1) && words[nr - 1].end > out[nl].start + TIME_EPSILON) nr--
        else if (
          sameSentence(out, nl - 1) &&
          sameSentence(words, nr - 1) &&
          overlapOf(out[nl - 1].start, out[nl - 1].end, words[nr - 1].start, words[nr - 1].end) >
            TIME_EPSILON &&
          key(out[nl - 1]) !== key(words[nr - 1])
        ) {
          nl--
          nr--
        } else break
      }
      if (nl === ml && nr === mr) break
      if (
        (nl === ml &&
          nr === mr - 1 &&
          overlapOf(out[ml].start, out[ml].end, words[nr].start, words[nr].end) <=
            (words[nr].end - words[nr].start) / 2 + TIME_EPSILON) ||
        (nr === mr &&
          nl === ml - 1 &&
          overlapOf(out[nl].start, out[nl].end, words[mr].start, words[mr].end) <=
            (out[nl].end - out[nl].start) / 2 + TIME_EPSILON)
      )
        break
      l0 = nl
      r0 = nr
    }
    if ((l0 >= ml0 && r0 >= mr0) || (l1 <= ml1 && r1 <= mr1)) return
    const leftBefore = out.slice(l0, ml0),
      rightBefore = words.slice(r0, mr0)
    const leftAfter = out.slice(ml1 + 1, l1 + 1),
      rightAfter = words.slice(mr1 + 1, r1 + 1)
    if (
      leftBefore.map(key).join('') === rightBefore.map(key).join('') ||
      leftAfter.map(key).join('') === rightAfter.map(key).join('') ||
      ((!leftBefore.length || !rightBefore.length) && !(sameSentence(out, l0 - 1) && sameSentence(words, r0 - 1))) ||
      ((!leftAfter.length || !rightAfter.length) && !(sameSentence(out, l1) && sameSentence(words, r1))) ||
      (leftBefore.length &&
        rightBefore.length &&
        overlapOf(
          leftBefore[0].start,
          leftBefore.at(-1)!.end,
          rightBefore[0].start,
          rightBefore.at(-1)!.end,
        ) <= TIME_EPSILON) ||
      (leftAfter.length &&
        rightAfter.length &&
        overlapOf(leftAfter[0].start, leftAfter.at(-1)!.end, rightAfter[0].start, rightAfter.at(-1)!.end) <=
          TIME_EPSILON)
    )
      return
    let al0 = l0,
      ar0 = r0,
      al1 = l1,
      ar1 = r1
    if (Math.min(out[al0].start, words[ar0].start) >= at) {
      while (sameSentence(out, al0 - 1) && sameSentence(words, ar0 - 1)) {
        const m = matchBackward(al0 - 1, ar0 - 1)
        if (!m) break
        al0 = m.l
        ar0 = m.r
        if (
          Math.min(out[al0].start, words[ar0].start) < at &&
          (!al0 || out[al0 - 1].end <= words[ar0].start + TIME_EPSILON)
        )
          break
      }
    }
    if (Math.max(out[al1].end, words[ar1].end) <= at) {
      while (sameSentence(out, al1) && sameSentence(words, ar1)) {
        const m = matchForward(al1 + 1, ar1 + 1)
        if (!m) break
        al1 = m.l
        ar1 = m.r
        if (
          Math.max(out[al1].end, words[ar1].end) > at &&
          (!out[al1 + 1] || words[ar1].end <= out[al1 + 1].start + TIME_EPSILON)
        )
          break
      }
    }
    return commit(al0, al1, ar0, ar1)
  }
  for (const i of [stop - 1, stop]) {
    if (i < 0 || i >= out.length) continue
    for (const j of [start - 1, start]) {
      if (j < 0 || j >= words.length) continue
      const bridged = tryBridge(i, j)
      if (bridged) return bridged
    }
  }
  let firstOut = Math.min(stop, out.length)
  while (firstOut > 0 && out[firstOut - 1].end > at - CONTEXT) firstOut--
  let firstWord = 0
  for (let i = firstOut; i < out.length && out[i].start < at + CONTEXT; i++) {
    while (firstWord < words.length && words[firstWord].end <= out[i].start + TIME_EPSILON) firstWord++
    for (let j = firstWord; j < words.length && words[j].start < out[i].end - TIME_EPSILON; j++) {
      const bridged = tryBridge(i, j)
      if (bridged) return bridged
    }
  }
  for (const i of [stop - 1, stop]) {
    if (i < 0 || i >= out.length) continue
    for (const j of [start - 1, start]) {
      if (j < 0 || j >= words.length) continue
      const speaker = out[i].speaker
      if (
        words[j].speaker !== speaker ||
        overlapOf(out[i].start, out[i].end, words[j].start, words[j].end) <= TIME_EPSILON
      )
        continue
      const continues = (run: Word[], k: number) =>
        k >= 0 &&
        k + 1 < run.length &&
        run[k].speaker === speaker &&
        run[k + 1].speaker === speaker &&
        run[k].end > at - CONTEXT &&
        run[k + 1].start < at + CONTEXT &&
        run[k + 1].start - run[k].end <= MIN_PAUSE + TIME_EPSILON &&
        !sentenceEnd.test(run[k].text)
      let l0 = i,
        l1 = i,
        r0 = j,
        r1 = j
      while (true) {
        if (continues(out, l0 - 1) && out[l0 - 1].end > words[r0].start + TIME_EPSILON) l0--
        else if (continues(words, r0 - 1) && words[r0 - 1].end > out[l0].start + TIME_EPSILON) r0--
        else if (
          continues(out, l0 - 1) &&
          continues(words, r0 - 1) &&
          overlapOf(out[l0 - 1].start, out[l0 - 1].end, words[r0 - 1].start, words[r0 - 1].end) >
            TIME_EPSILON &&
          key(out[l0 - 1]) !== key(words[r0 - 1])
        ) {
          l0--
          r0--
        } else break
      }
      while (true) {
        if (continues(out, l1) && out[l1 + 1].start < words[r1].end - TIME_EPSILON) l1++
        else if (continues(words, r1) && words[r1 + 1].start < out[l1].end - TIME_EPSILON) r1++
        else if (
          continues(out, l1) &&
          continues(words, r1) &&
          overlapOf(out[l1 + 1].start, out[l1 + 1].end, words[r1 + 1].start, words[r1 + 1].end) >
            TIME_EPSILON &&
          key(out[l1 + 1]) !== key(words[r1 + 1])
        ) {
          l1++
          r1++
        } else break
      }
      const weak = (w: Word, a: number, b: number, mate: Word) =>
        overlapOf(w.start, w.end, a, b) <= (w.end - w.start) / 2 + TIME_EPSILON &&
        overlapOf(w.start, w.end, mate.start, mate.end) <= (mate.end - mate.start) / 2 + TIME_EPSILON
      const spanRatio = (a0: number, a1: number, b0: number, b1: number) => {
        const a = out[a0].start,
          b = out[a1].end,
          c = words[b0].start,
          d = words[b1].end
        const span = Math.max(b - a, d - c)
        return span > 0 ? overlapOf(a, b, c, d) / span : 0
      }
      while (true) {
        const base = spanRatio(l0, l1, r0, r1)
        const wl0 = l0 < l1 && weak(out[l0], words[r0].start, words[r1].end, words[r0])
        const wl1 = l0 < l1 && weak(out[l1], words[r0].start, words[r1].end, words[r1])
        const wr0 = r0 < r1 && weak(words[r0], out[l0].start, out[l1].end, out[l0])
        const wr1 = r0 < r1 && weak(words[r1], out[l0].start, out[l1].end, out[l1])
        if (wl0 && spanRatio(l0 + 1, l1, r0, r1) > base + TIME_EPSILON) l0++
        else if (wl1 && spanRatio(l0, l1 - 1, r0, r1) > base + TIME_EPSILON) l1--
        else if (wr0 && spanRatio(l0, l1, r0 + 1, r1) > base + TIME_EPSILON) r0++
        else if (
          wr1 &&
          (spanRatio(l0, l1, r0, r1 - 1) > base + TIME_EPSILON ||
            (!continues(out, l1) && continues(words, r1) && words[r1 - 1].end > out[l1].start + TIME_EPSILON))
        )
          r1--
        else if (wl0 && wr1 && spanRatio(l0 + 1, l1, r0, r1 - 1) > base + TIME_EPSILON) {
          l0++
          r1--
        } else if (wr0 && wl1 && spanRatio(l0, l1 - 1, r0 + 1, r1) > base + TIME_EPSILON) {
          r0++
          l1--
        } else break
      }
      const direct = commit(l0, l1, r0, r1)
      if (direct) return direct
    }
  }
}

// Reconcile a point only with its original timed word. The shorter decode
// may end with "I do not" where the longer one has "I do" / "not agree".
// In that case use the shared base for matching and keep the point once.
function reconcilePoint(source: Word[], i: number, target: Word[], j: number) {
  const rich = source[i]
  const parts = pointParts.get(rich)
  if (!parts || key(target[j]) !== parts.base) return
  const plain = target[j]
  const previous = target[j - 1]
  const next = target[j + 1]
  const alreadyBefore =
    parts.prefix &&
    previous &&
    plain.start - previous.end <= TIME_EPSILON &&
    (pointParts.get(previous)?.suffix === parts.prefix || key(previous) === parts.prefix)
  const alreadyAfter =
    parts.suffix &&
    next &&
    next.start - plain.end <= TIME_EPSILON &&
    (pointParts.get(next)?.prefix === parts.suffix || key(next) === parts.suffix)
  if (alreadyBefore) return 'join-after'
  if (alreadyAfter) {
    // Leave separately timed words alone. Prefer attaching to the following
    // clock when a point was merged in opposite directions.
    if (pointParts.get(next)?.prefix === parts.suffix) source[i] = { ...rich, text: plain.text }
    return
  }
  target[j] = copyWord(plain, {
    text: rich.text,
    unsure: true,
    ...(rich.reviewBefore ? { reviewBefore: true } : {}),
    ...(rich.reviewAfter ? { reviewAfter: true } : {}),
  })
}

/** Align only the overlap. A hard split can lose a word twice when the first
 * pass places it after the boundary and the next pass places it before. */
export function mergeWindow(out: Word[], block: Word[], at: number) {
  const words = block.slice()
  const replaced: Word[] = []
  let cursor = 0
  let first = out.length
  while (first && out[first - 1].end > at - CONTEXT) first--
  for (let i = first; i < out.length && cursor < words.length; i++) {
    const left = out[i]
    while (cursor < words.length && words[cursor].end <= left.start) cursor++
    const right = words[cursor]
    if (!right || right.start >= left.end || left.speaker !== right.speaker) continue
    const match =
      continuousReading(out, i, words, cursor, at) ??
      (Math.abs(left.start - right.start) <= tick ? sharedReading(out, i, words, cursor) : undefined)
    if (!match) continue
    const { first: earlier, second: later, preferRight } = match
    if (preferRight) replaced.push(...out.splice(i, earlier.length, ...later))
    else replaced.push(...words.splice(cursor, later.length, ...earlier))
    const length = preferRight ? later.length : earlier.length
    const discarded = preferRight ? earlier : later
    const chosen = out.slice(i, i + length).map((w) => copyWord(w, {}))
    preserveRunWarnings(chosen, discarded)
    for (let k = 0; k < length; k++) {
      if (chosen[k].reviewBefore !== out[i + k].reviewBefore || chosen[k].reviewAfter !== out[i + k].reviewAfter) {
        out[i + k] = words[cursor + k] = chosen[k]
      }
    }
    i += length - 1
    cursor += length
  }
  let stop = out.length,
    start = 0
  while (stop && mid(out[stop - 1]) >= at) stop--
  while (start < words.length && mid(words[start]) < at) start++
  let best = Infinity
  // Require majority overlap or the exact shared edge of a point. A word
  // can start on the same tick but end much later in the second decode.
  let from = 0
  for (let i = first; i < out.length; i++) {
    const left = out[i]
    while (from < words.length && words[from].end <= left.start) from++
    for (let j = from; j < words.length && words[j].start < left.end; j++) {
      const right = words[j]
      const overlap = Math.min(left.end, right.end) - Math.max(left.start, right.start)
      if (left.speaker !== right.speaker) continue
      const parts = pointParts.get(left) ?? pointParts.get(right)
      if (!parts) continue
      const sameEdge =
        (parts.prefix && Math.abs(left.start - right.start) <= TIME_EPSILON) ||
        (parts.suffix && Math.abs(left.end - right.end) <= TIME_EPSILON)
      if (
        !sameEdge &&
        overlap <= Math.max(left.end - left.start, right.end - right.start) / 2 + TIME_EPSILON
      )
        continue
      if (reconcilePoint(out, i, words, j) || reconcilePoint(words, j, out, i)) {
        // Joining before this pair could clip a separately timed fragment
        // against the earlier clock. Join after both readings instead.
        stop = i + 1
        start = j + 1
        best = 0
      }
    }
  }
  const conflict = best === Infinity ? resolveSeamConflict(out, words, stop, start, at, replaced) : undefined
  if (conflict) {
    stop = conflict.stop
    start = conflict.start
    best = 0
  } else {
    const seamStop = stop,
      seamStart = start
    const hasConflict = (l0: number, l1: number, r0: number, r1: number) => {
      for (let a = l0; a < l1; a++) {
        for (let b = r0; b < r1; b++) {
          if (
            out[a].speaker === words[b].speaker &&
            key(out[a]) !== key(words[b]) &&
            Math.min(out[a].end, words[b].end) - Math.max(out[a].start, words[b].start) > TIME_EPSILON
          )
            return true
        }
      }
      return false
    }
    for (let i = out.length - 1; i >= 0 && mid(out[i]) >= at - 1.5; i--) {
      const text = key(out[i]),
        left = mid(out[i])
      if (!text) continue
      for (let j = 0; j < words.length && mid(words[j]) <= at + 1.5; j++) {
        const right = mid(words[j])
        const delta = Math.abs(left - right)
        // Prefer close matches (especially for repeats). Allow a wider shift
        // across the seam, where splitting would lose or duplicate the word.
        const crosses = left < at ? right >= at : right < at
        const score = delta + Math.abs(left - at) + (delta > 0.35 ? CONTEXT : 0)
        if (
          out[i].speaker !== words[j].speaker ||
          words[j].start - out[i].end > MIN_PAUSE + TIME_EPSILON ||
          delta > (crosses ? 1 : 0.35) ||
          score >= best ||
          text !== key(words[j]) ||
          (left >= at && right >= at && i > seamStop && j > seamStart && hasConflict(seamStop, i, seamStart, j)) ||
          (left < at && right < at && i + 1 < seamStop && j + 1 < seamStart && hasConflict(i + 1, seamStop, j + 1, seamStart))
        )
          continue
        best = score
        stop = i + 1
        start = j + 1
      }
    }
  }
  // The first pass owns the timing, but its last word may lack the
  // punctuation heard with more context. Only enrich the winning pair.
  if (best < Infinity) {
    const kept = out[stop - 1]
    const other = words[start - 1]
    // Seam scoring favors continuity, not exact word identity. Require a
    // majority of both intervals so a nearby repeat cannot borrow the mark.
    const overlap = Math.min(kept.end, other.end) - Math.max(kept.start, other.start)
    const sameWord =
      kept.speaker === other.speaker &&
      overlap > Math.max(kept.end - kept.start, other.end - other.start) / 2 + TIME_EPSILON
    const suffix = other.text.match(/[.,!?;:…。！？，、；：]+[”’」』】)]*$/u)?.[0]
    let next = kept
    if (
      suffix &&
      sameWord &&
      kept.text.toLowerCase() === other.text.slice(0, -suffix.length).toLowerCase()
    )
      next = copyWord(next, { text: next.text + suffix })
    if (sameWord && ((other.reviewBefore && !next.reviewBefore) || (other.reviewAfter && !next.reviewAfter)))
      next = copyWord(next, {
        ...(other.reviewBefore ? { reviewBefore: true } : {}),
        ...(other.reviewAfter ? { reviewAfter: true } : {}),
      })
    if (
      !conflict &&
      kept.speaker === other.speaker &&
      overlap <= (other.end - other.start) / 2 + TIME_EPSILON &&
      (mid(kept) < at) !== (mid(other) < at) &&
      !next.unsure
    )
      next = copyWord(next, { unsure: true })
    if (next !== kept) out[stop - 1] = next
  }
  if (!conflict && start > 0) {
    for (let m = 0; m < start; m++) {
      const other = words[m]
      if (!other.reviewBefore) continue
      for (let k = first; k < stop; k++) {
        const kept = out[k]
        if (kept.reviewBefore || kept.speaker !== other.speaker) continue
        const overlap = Math.min(kept.end, other.end) - Math.max(kept.start, other.start)
        if (overlap <= Math.max(kept.end - kept.start, other.end - other.start) / 2 + TIME_EPSILON) continue
        const prevKept = k > 0 ? out[k - 1].end : 0
        const prevOther = m > 0 ? words[m - 1].end : 0
        const gapOverlap =
          kept.start > prevKept + TIME_EPSILON &&
          other.start > prevOther + TIME_EPSILON &&
          Math.min(kept.start, other.start) > Math.max(prevKept, prevOther) + TIME_EPSILON
        if (gapOverlap || Math.abs(kept.start - other.start) <= tick) {
          out[k] = copyWord(kept, { reviewBefore: true })
          break
        }
      }
    }
  }
  // Keep uncontested speech when the new pass skipped the start of its
  // window or returned no words. Do not duplicate a delayed first word.
  // An uncontested change of speaker can fall just outside ownership
  // in either window. Never discard that turn as a delayed repetition.
  const last = out.at(-1)
  if (best === Infinity && last) {
    while (start && words[start - 1].start >= last.end && words[start - 1].speaker !== last.speaker) start--
  }
  const next = words[start]
  if (!next) stop = out.length
  else {
    while (
      stop < out.length &&
      out[stop].end <= next.start &&
      (out[stop].speaker !== next.speaker ||
        next.start - out[stop].end > MIN_PAUSE + TIME_EPSILON ||
        key(out[stop]) !== key(next))
    )
      stop++
  }
  const droppedLeft = out.splice(stop)
  const dropped = droppedLeft.concat(words.slice(0, start), replaced)
  for (const word of words.slice(start)) {
    const begin = Math.max(out.at(-1)?.end ?? at, word.start)
    if (begin > word.start) dropped.push(word)
    if (word.end > begin) {
      let nextWord = copyWord(word, { start: begin })
      if (!conflict && droppedLeft.length) {
        const k = key(nextWord)
        const matched = droppedLeft.some(
          (d) =>
            d.speaker === nextWord.speaker &&
            key(d) === k &&
            Math.min(d.end, nextWord.end) - Math.max(d.start, nextWord.start) >
              Math.max(d.end - d.start, nextWord.end - nextWord.start) / 2 + TIME_EPSILON,
        )
        if (!matched) {
          const conflicting = droppedLeft.filter(
            (d) =>
              d.speaker === nextWord.speaker &&
              key(d) !== k &&
              Math.min(d.end, nextWord.end) - Math.max(d.start, nextWord.start) > TIME_EPSILON,
          )
          if (conflicting.length) {
            nextWord = copyWord(nextWord, {
              unsure: true,
              ...(conflicting.some((d) => d.reviewBefore) ? { reviewBefore: true } : {}),
              ...(conflicting.some((d) => d.reviewAfter) ? { reviewAfter: true } : {}),
            })
          }
        }
      }
      out.push(nextWord)
    }
  }
  // A rejected timing is still evidence against silence. Keep those gaps
  // out of automatic edits, including when replaying stored window results.
  if (!dropped.length) return
  let i = stop
  while (i && out[i - 1].end > at - CONTEXT) i--
  for (; i < out.length; i++) {
    const before = out[i - 1]?.end ?? 0
    if (before > at + CONTEXT + TIME_EPSILON) break
    const after = out[i].start
    if (after > before && dropped.some((w) => w.end > before + 1e-7 && w.start < after - 1e-7))
      out[i] = { ...out[i], reviewBefore: true }
  }
  const tail = out.at(-1)
  if (
    tail &&
    !tail.reviewAfter &&
    tail.end < at + CONTEXT &&
    dropped.some(
      (w) =>
        w.end > tail.end + TIME_EPSILON &&
        w.end > at + TIME_EPSILON &&
        Math.min(tail.end, w.end) - Math.max(tail.start, w.start) <= (w.end - w.start) / 2 + TIME_EPSILON,
    )
  )
    out[out.length - 1] = copyWord(tail, { reviewAfter: true })
}

// A short retake is normal. A single motif repeated through most of a
// window is a common Whisper failure. Re-decode it in two smaller pieces.
export function decodingLoop(text: string) {
  const compact = text.toLowerCase().replace(/[\p{P}\s]/gu, '')
  for (const [repeat] of compact.matchAll(/(.{1,24}?)\1{4,}/gu)) {
    if (repeat.length >= Math.max(24, compact.length / 3)) return true
  }
  return false
}

export function quietSplit(samples: Float32Array, pause?: number) {
  if (
    pause !== undefined &&
    pause * 16000 >= samples.length * 0.25 &&
    pause * 16000 <= samples.length * 0.75
  )
    return Math.round(pause * 16000)
  const center = Math.floor(samples.length / 2)
  const radius = Math.min(16000, Math.floor(center / 3))
  let best = Infinity,
    split = center
  // Prefer a low-energy 40 ms section within one second of the middle.
  for (let i = center - radius; i + 640 <= center + radius; i += 320) {
    let energy = 0
    for (let j = i; j < i + 640; j++) energy += samples[j] ** 2
    if (energy < best) {
      best = energy
      split = i + 320
    }
  }
  return split
}

// Whisper sometimes stops decoding early or places the last few words in
// its padded 30 s input. A sustained, active tail merits one smaller-window
// retry. This is only a retry heuristic, never a reason to cut the source.
export function activeTail(samples: Float32Array, words: Chunk[]) {
  let end = 0
  for (const {
    timestamp: [a, b],
  } of words) {
    if (b !== null && b > a && b * 16000 <= samples.length + 16000) end = Math.max(end, b)
  }
  const last = Math.ceil(end * 16000)
  if (samples.length - last < 4 * 16000) return false
  // At least 800 ms of voice, excluding the edge of the last word.
  return voicedFrames(samples, last + 4000, samples.length) >= 40
}

/** Count 20 ms frames above -40 dBFS. */
export function voicedFrames(samples: Float32Array, from: number, to: number) {
  let count = 0
  for (let i = Math.round(from); i + 320 <= to; i += 320) {
    let energy = 0
    for (let j = i; j < i + 320; j++) energy += samples[j] ** 2
    if (energy > 0.0001 * 320) count++
  }
  return count
}

/** Mark the pauses that contain unreadable voice, so they are heard before a cut. */
export function markUnread(words: Word[], unread: Span[], start: number, end: number) {
  // Only these pauses exist in the editor. A mark elsewhere would not show.
  const pauses: { at: number; from: number; to: number }[] = []
  let last = start
  for (let at = 0; at <= words.length; at++) {
    const to = words[at]?.start ?? end
    if (to - last > MIN_PAUSE + TIME_EPSILON) pauses.push({ at, from: last, to })
    last = Math.max(last, words[at]?.end ?? end)
  }
  for (const [from, to] of unread) {
    const distance = (p: { from: number; to: number }) => Math.max(p.from - to, from - p.to)
    const inside = pauses.filter((p) => distance(p) < -0.02 || (from === to && distance(p) <= 0))
    // Without a pause at that place, use the closest one rather than say nothing.
    const closest = pauses.reduce<(typeof pauses)[0] | undefined>(
      (best, p) => (best && distance(best) <= distance(p) ? best : p),
      undefined,
    )
    if (inside.length) inside.forEach((p) => mark(p.at))
    else mark(closest?.at ?? words.length)
  }
  function mark(i: number) {
    if (i < words.length) words[i] = { ...words[i], reviewBefore: true }
    else if (i) words[i - 1] = { ...words[i - 1], reviewAfter: true }
  }
}
