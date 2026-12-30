import { guardWorker } from './workers'
import { inspectMandarin } from './mandarinRepairs'
import type { Suggestion } from './ai'
import {
  defaultFillers,
  fillerKey,
  fillerWords,
  gapStatus,
  MIN_PAUSE,
  TIME_EPSILON,
  needsGapReview,
  type Edit,
  type Token,
} from './edl'
import { tr } from './i18n'
import { moreChinesePairs, reviewRetakes, restartContext } from './reviewRetakes'

export type RoughItem = Suggestion & {
  id: string
  kind: 'repeat' | 'filler' | 'gap'
  /** Show separately from the ordinary rough cut. */
  supplemental?: true
  /** Another take or a wider discard range. Requires a fresh selection. */
  restartScope?: true
  alternate?: { start: number; end: number }
}
export function otherTake(row: RoughItem): RoughItem | undefined {
  if (!row.alternate || row.kind !== 'repeat' || !row.reviewFirst) return
  const { start, end } = row.alternate
  return {
    ...row,
    start,
    end,
    id: `repeat-${start}-${end}`,
    alternate: { start: row.start, end: row.end },
  }
}

type Options = { threshold: number; keep: number; fillers: readonly string[]; moreChinese?: boolean }

// Some recognizers return a Chinese clause in one timestamp, others split the
// same words into individual characters. Compare normalized text, but allow
// edits at real source-token boundaries only. A pause is never a matching word.
const resetEn =
  /(?:^| )(?:let me (?:start (?:over|again)|try (?:that|this) again|restart|rephrase that)|let's start (?:over|again)|scratch that|sorry i (?:mean|meant))$/u
const resetZh =
  /(?:我重(?:新)?[说說](?:一遍|一次)|重(?:新)?[来來]一遍|重[录錄](?:一遍|一次)|我[说說][错錯]了)$/u
const emphasis = /[!?！？]/u
const negation = /^(?:[不勿未没沒别別無无非莫甭禁唔]|no|not|never|neither|nor|cannot|\p{L}+n't)$/u

// Match complete quotations once per speaker turn. A difference array keeps
// nested pairs linear; an unmatched opener never masks the rest of a recording.
const closingQuotes: Record<string, string> = {
  '“': '”',
  '‘': '’',
  '「': '」',
  '『': '』',
  '«': '»',
  '＂': '＂',
  '＇': '＇',
  '"': '"',
  "'": "'",
}
export function quotationMask(tokens: readonly Token[]) {
  const ranges = new Int32Array(tokens.length + 1)
  const open = new Map<string, number[]>()
  const mask = new Uint8Array(tokens.length)
  for (const [i, t] of tokens.entries()) {
    if (t.breakBefore || t.mediaOnly || t.speaker !== tokens[i - 1]?.speaker) open.clear()
    if (t.mediaOnly || t.kind !== 'word' || !/[“”‘’「」『』«»"＂＇']/u.test(t.text)) continue
    for (const match of t.text.matchAll(/[“”‘’「」『』«»"＂＇']/gu)) {
      const mark = match[0]
      const pos = match.index!
      // Apostrophes inside a word are not delimiters.
      const apostrophe = mark === "'" || mark === '’'
      const left = apostrophe && /[\p{L}\p{M}\p{N}]$/u.test(t.text.slice(0, pos))
      if (left && /^[\p{L}\p{M}\p{N}]/u.test(t.text.slice(pos + 1))) continue
      const stack = open.get(mark)
      if (stack?.length) {
        const start = stack.pop()!
        ranges[start]++
        ranges[i + 1]--
      } else if (closingQuotes[mark] && !left) {
        const key = closingQuotes[mark]
        const starts = open.get(key) ?? []
        starts.push(i)
        open.set(key, starts)
      }
      if (!left) mask[i] = 1
    }
  }
  let depth = 0
  for (let i = 0; i < mask.length; i++) {
    depth += ranges[i]
    if (depth) mask[i] = 1
  }
  return mask
}
const sentenceEnd = /[。．.…⋯]["'”’）)]?$/u
const interruptedEnd = /(?:[…⋯—-]|[。．.]{3})$/u
const han = /\p{Script=Han}/u
const speech = /[\p{L}\p{N}]/u

function units(text: string) {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .replaceAll('’', "'")
      .replace(/(\p{Script=Han})/gu, ' $1 ')
      .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['-][\p{L}\p{N}]+)*/gu) ?? []
  )
}

// A recognizer can split 不要 and 没有 between two timestamps.
function protectedLead(tokens: readonly Token[], start: number) {
  let lead = ''
  for (let i = start - 1; i >= 0 && i >= start - 2; i--) {
    const t = tokens[i],
      next = tokens[i + 1]
    if (
      next.breakBefore ||
      t.kind !== 'word' ||
      t.deleted ||
      t.mediaOnly ||
      t.speaker !== next.speaker ||
      next.start - t.end > MIN_PAUSE
    )
      break
    lead = t.text.trim().slice(-5) + lead
  }
  const text = lead.replace(/[,，]$/u, '')
  return /[“‘「『«"'＂＇:：]$/u.test(text) || restartContext.test(text)
}

// Repeating prices, dates or identifiers can be deliberate. Preserve both
// until the user selects the proposed cut, including for model suggestions.
const zhNumber = '[零〇一二三四五六七八九十百千万萬亿億两兩壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]'
const zhUnit =
  '(?:[点點时時分秒元角毛块塊钱錢圆圓年月日号號岁歲折成吨噸斤克米升人份名度张張组組间間台輛辆件]|[aApP]\\.?[mM]|公[斤里尺分]|[美欧歐日港加澳新]元|英[镑鎊]|[美港台日臺][币幣])'
const chineseQuantity = new RegExp(
  [
    `${zhNumber}{2}`,
    `(?:周|週|星期|礼拜|禮拜)(?:${zhNumber}|[日天])`,
    `${zhNumber}${zhUnit}`,
    // Distinguish a count such as 三个人 from a section title such as 第三个重点.
    `(?:^|[^第])${zhNumber}[个個]`,
    // A model can mark only the digit in a split timestamp such as 五 | 元.
    String.raw`${zhNumber}\p{P}*$`,
  ].join('|'),
  'u',
)
const englishQuantity =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion)\b/iu

function containsQuantity(take: readonly Token[]) {
  // Check source text before NFKC turns e.g. Roman numerals into letters.
  // Keep English word boundaries but let Chinese digits and units span tokens.
  const text = take.map((t) => t.text).join(' ')
  if (/\p{N}/u.test(text)) return true
  const normalized = text.normalize('NFKC')
  const compact = normalized.replace(/\s+/gu, '')
  // A spoken count can precede an uncommon classifier. Keep section ordinals
  // and ambiguous 一 in everyday phrases such as 一起 available for rough cut.
  return (
    englishQuantity.test(normalized) ||
    chineseQuantity.test(compact) ||
    /(?:^|[^第])[零〇二三四五六七八九十两兩]/u.test(compact)
  )
}

function interruptedQuantity(opening: string) {
  // An unfinished idiom can look like a time or amount. These still need
  // individual listening and confirmation like every other short opening.
  return chineseQuantity.test(opening.replace(/一[时時][兴興]起|十分|有一[点點]|[万萬]一/gu, ''))
}

function endsAsQuestion(tokens: readonly Token[], start: number) {
  for (let i = start; i < start + 8 && i < tokens.length; i++) {
    const t = tokens[i]
    if (
      i > start &&
      (t.breakBefore ||
        t.kind !== 'word' ||
        t.speaker !== tokens[start].speaker ||
        t.start - tokens[i - 1].end > MIN_PAUSE)
    )
      break
    if (emphasis.test(t.text)) return true
    if (/[。．.…⋯，,]/u.test(t.text)) break
  }
  return false
}
const maxRestartDistance = 36

function secondTakeUncertain(tokens: readonly Token[], start: number, end: number, quoted: Uint8Array) {
  for (let j = start; j <= end; j++) {
    if (tokens[j].unsure || tokens[j].reviewBefore) return true
  }
  if (sentenceEnd.test(tokens[end].text) || emphasis.test(tokens[end].text)) return false
  let tailWords = 0
  for (let j = end + 1; j < tokens.length; j++) {
    const t = tokens[j]
    if (t.breakBefore || t.mediaOnly || t.speaker !== tokens[start].speaker) break
    if (t.kind === 'pause') {
      if (t.reviewBefore || needsGapReview(t)) return true
      if (t.end - t.start > 2) break
      continue
    }
    if (t.deleted || t.protected || quoted[j]) break
    if (t.unsure || t.reviewBefore) return true
    if (sentenceEnd.test(t.text) || emphasis.test(t.text)) break
    if (++tailWords >= 18 || t.end - tokens[start].start > 18) break
  }
  return false
}

function shortUnprovenRepeat(tokens: readonly Token[], start: number, end: number, secondStart: number) {
  let joined = ''
  for (let i = start; i <= end; i++) {
    const t = tokens[i]
    if (t.kind !== 'word') continue
    const text = t.text.trim().replace(/[\u2010\u2011]/gu, '-')
    if (!text) continue
    if (!joined) joined = text
    else if (/[-'’]$/u.test(joined) || /^[-'’]/u.test(text)) joined += text
    else joined += ' ' + text
  }
  const wordCount = units(joined).length
  if (wordCount < 3) return true
  if (wordCount > 4) return false
  return (
    secondStart === end + 1 &&
    !sentenceEnd.test(tokens[end].text) &&
    !interruptedEnd.test(tokens[end].text)
  )
}

function repeatedPhrases(tokens: readonly Token[], quoted: Uint8Array, reserved: Uint8Array) {
  const found: (Suggestion & { retained: [number, number] })[] = []
  const keys: string[] = []
  const owners: number[] = []

  // Each run belongs to one speaker. A short unedited pause may separate
  // consecutive takes or introduce a restart cue. All other breaks end the run.
  function scan() {
    for (let i = 0; i + 5 < keys.length; i++) {
      if (owners[i] === owners[i - 1]) continue
      const start = owners[i]
      // Look only a short distance forward, even in an hours-long recording.
      for (let next = i + 3; next <= Math.min(i + maxRestartDistance, keys.length - 3); next++) {
        if (keys[i] !== keys[next] || owners[next] === owners[next - 1]) continue
        const end = owners[next - 1]
        if (tokens[end].end - tokens[start].start > 18) break
        let n = 0
        while (i + n < next && keys[i + n] === keys[next + n]) {
          if (n && (owners[i + n] > owners[i + n - 1] + 1 || owners[next + n] > owners[next + n - 1] + 1))
            break
          n++
        }
        if (n < 3) continue
        const prefix = keys.slice(i, i + n)
        if (new Set(prefix).size < 2) continue
        const identical = i + n === next
        let reviewFirst = false
        if (identical && protectedLead(tokens, start)) {
          reserved.fill(1, start, owners[next + n - 1] + 1)
          continue
        }
        if (prefix.every((k) => han.test(k)) && n < (identical ? 5 : 4)) {
          // Short, unfinished openings are distinct from ordinary emphasis:
          // require an interruption mark followed by the same opening and
          // more speech. A complete second timestamp is never split.
          const repeatedEnd = owners[next + n - 1]
          const continuation = owners[next + n]
          if (
            !identical ||
            !interruptedEnd.test(tokens[end].text) ||
            !han.test(keys[next + n] ?? '') ||
            negation.test(keys[next + n]) ||
            interruptedQuantity(prefix.join('')) ||
            endsAsQuestion(tokens, continuation) ||
            continuation > repeatedEnd + 1 ||
            (continuation !== repeatedEnd && sentenceEnd.test(tokens[repeatedEnd].text))
          )
            continue
        }
        if (identical) {
          // Do not discard a statement just because the next sentence starts
          // with it. Both copies must end on a complete word and clause.
          const otherEnd = owners[next + n - 1]
          // An explicitly interrupted opening can restart inside a longer
          // timestamp. Only the first, fully timed attempt is editable.
          reviewFirst = prefix.some((k) => han.test(k)) && interruptedEnd.test(tokens[end].text)
          if (otherEnd === owners[next + n] && !reviewFirst) continue
          // Repeating a prohibition or quote can be intentional emphasis.
          // Explicit restart cues are evaluated separately below.
          if (prefix.some((k) => negation.test(k))) continue
          if (
            owners[next + n] === otherEnd + 1 &&
            !sentenceEnd.test(tokens[otherEnd].text) &&
            !reviewFirst &&
            !/[…⋯—-]$/u.test(tokens[end].text)
          )
            continue
          if (tokens.slice(owners[next], otherEnd + 1).some((t) => emphasis.test(t.text))) continue
          if (!prefix.some((k) => han.test(k)) && shortUnprovenRepeat(tokens, start, end, owners[next]))
            reviewFirst = true
        } else {
          const tail = keys.slice(i + n, next)
          if (tail.length > 18) continue
          const chineseCue = resetZh.test(tail.join(''))
          if (!chineseCue && !resetEn.test(tail.join(' '))) continue
          // A shared opening alone does not mean a place, number or
          // negation in the first take was repeated in the correction.
          reviewFirst = chineseCue || prefix.some((word) => han.test(word))
        }
        const take = tokens.slice(start, end + 1)
        if (take.some((t) => emphasis.test(t.text))) continue
        if (
          take.some((t) => t.unsure || t.reviewBefore) ||
          secondTakeUncertain(tokens, owners[next], owners[next + n - 1], quoted)
        )
          reviewFirst = true
        // In a correction the amount can be in the differing tail, not the common prefix.
        if (containsQuantity(take)) reviewFirst = true
        // Never absorb a separate intervening sentence as part of a repair.
        if (take.slice(0, -1).filter((t) => sentenceEnd.test(t.text)).length > (identical ? 0 : 1)) continue
        found.push({
          start,
          end,
          retained: [owners[next], owners[next + n - 1]],
          ...(reviewFirst ? { reviewFirst: true } : {}),
          reason: reviewFirst
            ? tr(
                '两次开头相似。请试听，确认前一遍没有需要保留的信息。',
                'Similar openings. Listen for details you need from the first take.',
              )
            : identical
              ? tr(
                  '同一说话人连续说了两遍，保留后一遍。',
                  'Same speaker repeats this phrase. Keep the second take.',
                )
              : tr(
                  '说话人提示重录，随后用相同的开头重说。',
                  'A restart cue is followed by the same opening words.',
                ),
        })
        i = next - 1
        break
      }
    }
    keys.length = owners.length = 0
  }
  tokens.forEach((t, i) => {
    if (t.breakBefore || t.speaker !== tokens[i - 1]?.speaker) scan()
    if (
      quoted[i] ||
      t.mediaOnly ||
      t.deleted ||
      t.protected ||
      t.reviewBefore ||
      t.waveCut ||
      t.trim ||
      t.keep !== undefined ||
      t.text.length > 128
    )
      return scan()
    if (t.kind === 'pause') {
      if (t.end - t.start > 2 || needsGapReview(t)) scan()
      return
    }
    const parts = units(t.text)
    if (!parts.length || parts.length > 36) return scan()
    for (const part of parts) {
      keys.push(part)
      owners.push(i)
    }
  })
  scan()
  return found
}

/** Use the same safety checks for underlines and the rough cut. */
export function localRetakes(tokens: readonly Token[]): Suggestion[] {
  return roughItems(tokens, [], { threshold: Infinity, fillers: [] })
    .filter((r) => r.kind === 'repeat')
    .map(({ start, end, reason, reviewFirst }) => ({
      start,
      end,
      reason,
      local: true,
      ...(reviewFirst ? { reviewFirst } : {}),
    }))
}

// Gaps and previously cut words do not count as the rest of a speaker's turn.
function nearbyWord(tokens: readonly Token[], index: number, step: -1 | 1) {
  for (let i = index + step; i >= 0 && i < tokens.length; i += step) {
    const t = tokens[i]
    if (t.mediaOnly || (step === 1 ? t.breakBefore : tokens[i + 1].breakBefore)) return
    if (!t.deleted && t.kind === 'word' && speech.test(t.text)) return t
  }
}

/** Quick edits and Rough Cut share the same reply and negation safeguards. */
export function selectedFiller(
  tokens: readonly Token[],
  i: number,
  enabled: Set<string>,
  guards?: CleanupGuards,
  options?: { allowUnsure?: boolean },
) {
  const t = tokens[i]
  const key = fillerKey(t)
  if (
    !enabled.has(key) ||
    t.mediaOnly ||
    t.deleted ||
    t.protected ||
    (!options?.allowUnsure && (t.unsure || t.reviewBefore)) ||
    t.kind !== 'word' ||
    t.end - t.start > 2.5 ||
    t.text.toLowerCase().replace(/^\p{P}+|\p{P}+$/gu, '') !== key
  )
    return false
  const { quoted, reserved } = guards ?? quickEditGuards(tokens)
  if (quoted[i] || reserved[i]) return false
  const prev = nearbyWord(tokens, i, -1)
  const next = nearbyWord(tokens, i, 1)
  // Keep one-word replies, emphatic answers and questions, including ASR
  // output where sentence punctuation occupies a separate timestamp.
  if (
    (prev?.speaker !== t.speaker && next?.speaker !== t.speaker) ||
    /[。.!?！？]/u.test(t.text) ||
    /^[。.!?！？]/u.test(tokens[i + 1]?.text ?? '')
  )
    return false
  // Optional connectors can be meaningful. A question, punctuation or a
  // third copy can rule out a retake without making either copy disposable.
  if (
    (key === '然后' || key === '那个' || key === '就是') &&
    ((prev && prev.speaker === t.speaker && t.start - prev.end <= MIN_PAUSE && fillerKey(prev) === key) ||
      (next && next.speaker === t.speaker && next.start - t.end <= MIN_PAUSE && fillerKey(next) === key))
  )
    return false
  if (key === '嗯' || key === '唔') {
    // A bare 唔 can negate the following verb in Cantonese. Even with that
    // optional chip selected, only consider explicitly separated hesitations.
    if (key === '唔' && !/[,，、…]$/u.test(t.text)) return false
    if (
      next?.speaker !== t.speaker ||
      next.start - t.end > MIN_PAUSE ||
      (prev && (prev.speaker !== t.speaker || /[?？]|[吗嗎]$/u.test(prev.text))) ||
      /^[?？]/u.test(tokens[i - 1]?.text ?? '') ||
      (prev && fillerKey(prev) === key) ||
      fillerKey(next) === key
    )
      return false
  }
  // Recognizers can split both "uh-huh" (yes) and "uh-uh" (no).
  if (
    key === 'uh' &&
    ((prev?.speaker === t.speaker && fillerKey(prev) === 'uh') ||
      (next?.speaker === t.speaker && ['huh', 'uh'].includes(fillerKey(next))))
  )
    return false
  // A character-level transcript may split 金额 or 额度 into separate tokens.
  if (key === '额') {
    if (prev?.speaker === t.speaker && /\p{Script=Han}$/u.test(prev.text) && t.start - prev.end <= MIN_PAUSE + TIME_EPSILON)
      return false
    if (
      next?.speaker === t.speaker &&
      /额$/u.test(t.text) &&
      /^\p{Script=Han}/u.test(next.text) &&
      next.start - t.end <= MIN_PAUSE + TIME_EPSILON
    )
      return false
  }
  return true
}

export type CleanupGuards = { quoted: Uint8Array; reserved: Uint8Array }

const guardCache = new WeakMap<readonly Token[], CleanupGuards>()
let recent: WeakRef<readonly Token[]> | undefined

// repeatedPhrases can skip quiet pauses. Every accepted match (including
// protectedLead) needs two equal triples of normalized units. Neither triple
// can straddle a pause, since the owner indices must be consecutive. Include
// even deleted and quoted words here: they stop runs, never join their sides.
function independentGap(tokens: readonly Token[], i: number) {
  const gap = tokens[i]
  if (
    gap.kind !== 'pause' ||
    gap.text ||
    gap.deleted ||
    gap.mediaOnly ||
    gap.end - gap.start <= 0.75 + TIME_EPSILON ||
    gap.end - gap.start > 2
  )
    return false
  const before = tokens[i - 1],
    after = tokens[i + 1]
  if (
    before?.kind !== 'word' ||
    after?.kind !== 'word' ||
    after.start - before.end <= 0.75 + TIME_EPSILON ||
    /^[我你他她I][,，]?$/u.test(after.text.trim())
  )
    return false

  // Use the matcher's own maximum offset, in normalized units, solely
  // to rule out crossing starts. A possible match keeps the turn intact.
  const left: string[] = [],
    right: string[] = []
  for (const step of [-1, 1]) {
    const keys = step < 0 ? left : right
    for (let j = i + step; tokens[j] && keys.length < maxRestartDistance; j += step) {
      const t = tokens[j]
      if (t.kind === 'pause') continue
      // The same unconditional run terminators as repeatedPhrases.
      if (t.text.length > 128) break
      const parts = units(t.text)
      if (!parts.length || parts.length > 36) break
      if (step < 0) keys.unshift(...parts)
      else keys.push(...parts)
    }
  }
  const triples = new Set<string>()
  for (let j = 2; j < left.length; j++) triples.add(left.slice(j - 2, j + 1).join(' '))
  for (let j = 2; j < right.length; j++) if (triples.has(right.slice(j - 2, j + 1).join(' '))) return false
  return true
}

function reusableGuards(tokens: readonly Token[]) {
  const previous = recent?.deref()
  if (!previous || previous.length !== tokens.length) return
  const cached = guardCache.get(previous)
  if (!cached) return
  let changed = -1
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === previous[i]) continue
    // Only reuse across a single flag edit. In particular quotationMask
    // ignores deletion, but text, speaker or splice edits can change it
    // arbitrarily far away.
    const t = tokens[i],
      old = previous[i]
    if (
      changed >= 0 ||
      t.kind !== 'word' ||
      old.kind !== 'word' ||
      t.text !== old.text ||
      t.speaker !== old.speaker ||
      t.mediaOnly !== old.mediaOnly ||
      t.breakBefore !== old.breakBefore ||
      t.start !== old.start ||
      t.end !== old.end
    )
      return
    changed = i
  }
  return { changed, cached }
}

// Only the immutable identity check requires the editor's token objects.
// All context checks and recomputation can also run in the worker.
export function computeGuards(tokens: readonly Token[], reuse?: ReturnType<typeof reusableGuards>) {
  if (!reuse) return uncachedQuickEditGuards(tokens)
  const { changed, cached } = reuse
  if (changed < 0) return cached
  let start = changed,
    end = changed
  while (start > 0 && !independentGap(tokens, start)) start--
  while (end < tokens.length - 1 && !independentGap(tokens, end)) end++
  if (!start && end === tokens.length - 1) return uncachedQuickEditGuards(tokens)
  // Include both separator pauses. They establish a cleanup candidate
  // and preserve non-initial context for the word following the gap.
  const quoted = cached.quoted.slice()
  const reserved = cached.reserved.slice()
  const local = inspectRetakes(tokens.slice(start, end + 1), quoted.subarray(start, end + 1), [])
  reserved.set(local.reserved, start)
  return { quoted, reserved }
}

function hasCleanupCandidates(tokens: readonly Token[]) {
  return tokens.some(
    (t) =>
      !t.deleted &&
      !t.mediaOnly &&
      (t.kind === 'pause' ? t.end - t.start <= 2 : fillerWords.includes(fillerKey(t))),
  )
}

export function uncachedQuickEditGuards(tokens: readonly Token[]): CleanupGuards {
  const quoted = quotationMask(tokens)
  return {
    quoted,
    reserved: hasCleanupCandidates(tokens)
      ? inspectRetakes(tokens, quoted, []).reserved
      : new Uint8Array(tokens.length),
  }
}

export function cachedQuickEditGuards(tokens: readonly Token[]) {
  return guardCache.get(tokens)
}

export function quickEditGuards(tokens: readonly Token[]): CleanupGuards {
  const cached = guardCache.get(tokens)
  const result = cached ?? computeGuards(tokens, reusableGuards(tokens))
  guardCache.set(tokens, result)
  recent = new WeakRef(tokens)
  return result
}

export function scheduleQuickEditGuards(
  tokens: readonly Token[],
  onReady: (resolvedTokens: readonly Token[], guards: CleanupGuards) => void,
): () => void {
  let cancelled = false
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout>
  function finish(guards: CleanupGuards) {
    worker?.terminate()
    if (cancelled) return
    guardCache.set(tokens, guards)
    recent = new WeakRef(tokens)
    onReady(tokens, guards)
  }
  function fallback() {
    worker?.terminate()
    if (!cancelled) timer = setTimeout(() => finish(quickEditGuards(tokens)), 0)
  }
  if (typeof Worker === 'undefined' || guardCache.has(tokens)) fallback()
  else {
    try {
      worker = guardWorker()
      worker.onmessage = (event: MessageEvent<CleanupGuards>) => finish(event.data)
      worker.onerror = fallback
      worker.postMessage({ tokens, reuse: reusableGuards(tokens) })
    } catch {
      fallback()
    }
  }
  return () => {
    cancelled = true
    worker?.terminate()
    clearTimeout(timer)
  }
}

// Protect both sides of a possible restart before wider local or model
// suggestions compete for display. Quick edits uses the same protection.
function classifyRetakes(tokens: readonly Token[], quoted: Uint8Array) {
  const chinese = inspectMandarin(tokens, quoted)
  const reserved = chinese.blockedLabels
  const paired = reserved.slice()
  const explicit = chinese.review.filter((r) => !reserved.subarray(r.start, r.end + 1).some(Boolean))
  for (const r of explicit) paired.fill(1, r.start, r.preserve[1] + 1)
  // A second retake row can otherwise target a word in the replacement,
  // directly or by switching between two equal copies of a phrase.
  const generic = reviewRetakes(tokens, quoted).filter(
    (r) =>
      !paired.subarray(r.start, r.end + 1).some(Boolean) &&
      (!r.preserve || !paired.subarray(r.preserve[0], r.preserve[1] + 1).some(Boolean)),
  )
  const review = [...generic, ...explicit]
  const alternatives = new Map<number, [number, number]>()
  const text = (a: number, b: number) =>
    tokens
      .slice(a, b + 1)
      .map((t) => t.text)
      .join('')
  for (const r of review) {
    reserved.fill(1, r.start, r.end + 1)
    if (!r.preserve) continue
    const [from, to] = r.preserve
    reserved.fill(1, from, to + 1)
    paired.fill(1, Math.min(from, r.start), Math.max(to, r.end) + 1)
    const words = text(r.start, r.end)
    if (
      words === text(from, to) &&
      tokens[to].end - tokens[from].start <= 0.46 * words.length + TIME_EPSILON
    )
      alternatives.set(r.start, r.preserve)
  }
  const discardStarts = new Map<number, number>()
  for (const [position, r] of review.entries()) {
    const first = 'takeStart' in r ? r.takeStart : undefined
    if (typeof first !== 'number' || reserved.subarray(first, r.start).some(Boolean)) continue
    // Sharing an opening does not make two statements about quantities interchangeable.
    if (position < generic.length) {
      const take = tokens.slice(first, r.start)
      if (
        containsQuantity(take) ||
        /第[一二三四五六七八九十百千万萬亿億零〇两兩]|一[本瓶袋杯包盒只隻支条條位种種套次辆輛箱枚期个個]/u.test(
          take
            .map((t) => t.text)
            .join('')
            .replace(/\s+/gu, ''),
        )
      )
        continue
    }
    // An independent suggestion cannot act on a partially reviewed take.
    reserved.fill(1, first, r.start)
    paired.fill(1, first, r.start)
    discardStarts.set(r.start, first)
  }
  const repeats = repeatedPhrases(tokens, quoted, reserved).filter(
    (r) => !(r.reviewFirst ? paired : reserved).subarray(r.start, r.end + 1).some(Boolean),
  )
  for (const r of repeats) {
    if (r.reviewFirst) reserved.fill(1, r.start, r.end + 1)
    // An independent suggestion must not remove the copy that would remain.
    reserved.fill(1, r.retained[0], r.retained[1] + 1)
  }
  for (const r of review) {
    // Changing a short pause next to a correction destroys the context
    // needed to recognize it on the next scan. Leave its manual trim intact.
    for (const i of [r.start - 1, r.end + 1]) {
      const gap = tokens[i]
      if (
        gap?.kind === 'pause' &&
        gap.speaker === tokens[r.start].speaker &&
        gap.end - gap.start <= 0.75 + TIME_EPSILON &&
        gap.keep === undefined &&
        !needsGapReview(gap)
      )
        reserved[i] = 1
    }
  }
  return { review, repeats, reserved, alternatives, discardStarts }
}

// The model can propose both syllables even if the platform has no
// dictionary, or a longer pair took precedence in the optional review.
// Compare timestamps independently of the display list.
function protectRepeatedSyllables(tokens: readonly Token[], candidates: readonly Suggestion[]) {
  if (!candidates.length) return []
  const requested = new Uint8Array(tokens.length)
  for (const { start, end } of candidates) requested.fill(1, start, end + 1)
  const safe: Suggestion[] = []
  for (const item of candidates) {
    let confirm = false
    let conflict = false
    for (let i = item.start; i <= item.end && !conflict; i++) {
      const t = tokens[i]
      if (t.kind !== 'word') continue
      const syllable = /^(\p{Script=Han})[,，]?$/u.exec(t.text.trim())?.[1]
      if (!syllable) continue
      for (const j of [i - 1, i + 1]) {
        const adjacent = tokens[j]
        if (
          adjacent?.kind !== 'word' ||
          adjacent.speaker !== t.speaker ||
          adjacent.text.trim().replace(/[,，]$/u, '') !== syllable
        )
          continue
        if (requested[j]) conflict = true
        confirm = true
      }
    }
    if (conflict) continue
    if (
      confirm ||
      containsQuantity(tokens.slice(item.start, item.end + 1)) ||
      tokens.slice(item.start, item.end + 1).some((t) => t.unsure || t.reviewBefore)
    )
      safe.push({ ...item, reviewFirst: true })
    else safe.push(item)
  }
  // A wider proposal can hide a previously reviewed one, for example
  // when a second pass turns the numeric word 一 into the phrase 一起.
  // Resolve the overlap before sorting or displaying either proposal.
  const manual = new Uint8Array(tokens.length)
  for (const r of safe) if (r.reviewFirst) manual.fill(1, r.start, r.end + 1)
  return safe.map((r) =>
    !r.reviewFirst && manual.subarray(r.start, r.end + 1).some(Boolean)
      ? { ...r, reviewFirst: true as const }
      : r,
  )
}

// A single suggestion or several independent ones can reach into both
// takes. Resolve their combined coverage before either the side panel or
// Rough Cut offers any of them. A one-sided request also rules out removing
// fillers from the surviving copy.
function inspectRetakes(tokens: readonly Token[], quoted: Uint8Array, suggestions: readonly Suggestion[]) {
  const local = classifyRetakes(tokens, quoted)
  const { reserved } = local
  const external = protectRepeatedSyllables(
    tokens,
    suggestions.filter(
      ({ start, end, local }) =>
        !local &&
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 0 &&
        end >= start &&
        end - start <= 120 &&
        end < tokens.length &&
        !quoted.subarray(start, end + 1).some(Boolean) &&
        !reserved.subarray(start, end + 1).some(Boolean),
    ),
  )
  const pairs = tokens.some((t) => t.kind === 'word' && han.test(t.text))
    ? moreChinesePairs(tokens, (i) => !!(quoted[i] || reserved[i]))
    : []
  if (!pairs.length) return { ...local, pairs, safe: external }
  // Reserve both copies against filler edits, regardless of whether the
  // user opens the second list. Only an exact, one-sided model hit may
  // replace that review, and it still requires fresh, explicit consent.
  const covered = external.length ? new Uint8Array(tokens.length) : undefined
  for (const { start, end } of external) covered?.fill(1, start, end + 1)
  const whole = new Map<number, number>()
  for (const { first, end, last, onlyFirst } of pairs) {
    reserved.fill(1, first, last + 1)
    if (!covered || onlyFirst) continue
    const left = covered.subarray(first, end + 1).some(Boolean)
    const right = covered.subarray(end + 1, last + 1).some(Boolean)
    if (left === right) continue
    const start = left ? first : end + 1
    whole.set(start, left ? end : last)
    local.alternatives.set(start, left ? [end + 1, last] : [first, end])
  }
  const safe: Suggestion[] = []
  for (const s of external) {
    if (!reserved.subarray(s.start, s.end + 1).some(Boolean)) safe.push(s)
    else if (whole.get(s.start) === s.end) safe.push({ ...s, reviewFirst: true })
  }
  return { ...local, pairs, safe }
}

export function filterModelRetakes(tokens: readonly Token[], suggestions: Suggestion[]) {
  if (!suggestions.length) return []
  return inspectRetakes(tokens, quotationMask(tokens), suggestions).safe
}

export function roughItems(
  tokens: readonly Token[],
  suggestions: readonly Suggestion[] = [],
  { threshold = 0.8, keep = 0.3, fillers = defaultFillers, moreChinese = false }: Partial<Options> = {},
): RoughItem[] {
  const items: RoughItem[] = []
  const claimed = new Uint8Array(tokens.length)
  const quoted = quotationMask(tokens)
  let remaining = tokens.reduce(
    (n, t) =>
      n + Number(t.kind === 'word' && !t.deleted && !t.protected && !t.mediaOnly && speech.test(t.text)),
    0,
  )
  function add(kind: RoughItem['kind'], start: number, end: number, reason: string, reviewFirst = false) {
    items.push({
      id: `${kind}-${start}-${end}`,
      kind,
      start,
      end,
      reason,
      ...(reviewFirst ? { reviewFirst } : {}),
    })
    claimed.fill(1, start, end + 1)
    return items[items.length - 1]
  }

  const { review, repeats, reserved, alternatives, discardStarts, pairs, safe } = inspectRetakes(
    tokens,
    quoted,
    suggestions,
  )
  const candidates = [...safe, ...repeats, ...review]
  candidates.sort((a, b) => a.start - b.start || b.end - a.end)
  for (const { start, end, reason, reviewFirst } of candidates) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start > end ||
      end - start > 120 ||
      tokens[start]?.kind !== 'word' ||
      tokens[end]?.kind !== 'word' ||
      tokens[end].end - tokens[start].start > 35
    )
      continue
    const range = tokens.slice(start, end + 1)
    if (
      range.some(
        (t, i) =>
          claimed[start + i] ||
          quoted[start + i] ||
          t.mediaOnly ||
          (i > 0 && t.breakBefore) ||
          t.deleted ||
          t.protected ||
          t.keep !== undefined ||
          t.speaker !== tokens[start].speaker ||
          needsGapReview(t),
      )
    )
      continue
    const words = range.filter((t) => t.kind === 'word' && speech.test(t.text))
    if (
      !words.length ||
      words.length >= remaining ||
      (!(reviewFirst && reserved[start]) && words.every((t) => fillerWords.includes(fillerKey(t))))
    )
      continue
    const row = add('repeat', start, end, reason, reviewFirst)
    const alt = alternatives.get(start)
    const prior = discardStarts.get(start)
    if (prior !== undefined && reviewFirst && !claimed.subarray(prior, start).some(Boolean)) {
      row.alternate = { start: prior, end }
      row.restartScope = true
      row.reason = tr(
        '试听后选择只剪重录指令，或连同上一句一起剪。',
        'Listen and choose whether to include the preceding take.',
      )
    } else if (alt && reviewFirst) {
      row.alternate = { start: alt[0], end: alt[1] }
      row.reason = tr(
        '两遍文字相同。请试听并选择要剪的一遍。',
        'Same words twice. Listen and choose which take to cut.',
      )
    }
    remaining -= words.length
  }

  const enabled = new Set(fillers)
  tokens.forEach((t, i) => {
    if (claimed[i] || reserved[i] || t.protected || t.deleted) return
    if (t.kind === 'pause') {
      const status = gapStatus(t, threshold, keep)
      if (status !== 'skip') {
        const reviewFirst = status === 'review'
        add(
          'gap',
          i,
          i,
          reviewFirst
            ? tr('可能含未识别的人声或音乐，请先试听。', 'May contain speech or music. Listen first.')
            : tr(`保留 ${keep} 秒环境声。`, `Keep ${keep} s of room tone.`),
          reviewFirst,
        )
      }
    } else if (remaining > 1 && selectedFiller(tokens, i, enabled, { quoted, reserved }, { allowUnsure: true })) {
      const reviewFirst = !!(t.unsure || t.reviewBefore)
      add(
        'filler',
        i,
        i,
        reviewFirst
          ? tr('识别或时间不确定，请先试听。', 'Uncertain timing or recognition. Listen first.')
          : tr('匹配已勾选的语气词。', 'Matches a selected filler word.'),
        reviewFirst,
      )
      remaining--
    }
  })
  if (moreChinese) {
    // These extra phrases exist only in the optional list. Everything found
    // above keeps its words, so default proposals and filler edits never change.
    const extra = tokens.some((t) => t.kind === 'word' && han.test(t.text))
      ? moreChinesePairs(tokens, (i) => !!(quoted[i] || reserved[i] || claimed[i]), true)
      : []
    for (const { first, end, second, last, onlyFirst } of [...pairs, ...extra]) {
      // A filler or pause between the takes can keep its own row.
      if (
        [claimed.subarray(first, end + 1), claimed.subarray(second, last + 1)].some((r) => r.some(Boolean))
      )
        continue
      const row = add(
        'repeat',
        first,
        end,
        onlyFirst
          ? tr(
              '可能是未说完的开头。请试听，保留后面完整的句子。',
              'Possible false start. Listen before keeping the complete sentence.',
            )
          : tr(
              '两遍文字相同，可能是有意重复。请试听后决定是否剪掉其中一遍。',
              'This repetition may be intentional. Listen before cutting either take.',
            ),
        true,
      )
      row.supplemental = true
      if (!onlyFirst) row.alternate = { start: second, end: last }
    }
  }
  return items.sort((a, b) => a.start - b.start)
}

/** A bulk selection must never grant per-gap consent, even when filtered
 * down to a single long gap. Only a row's checkbox can grant that consent. */
export function selectRows(
  selected: ReadonlySet<string>,
  rows: readonly RoughItem[],
  include: boolean,
  individual = false,
) {
  const next = new Set(selected)
  for (const row of rows) {
    if (!include) next.delete(row.id)
    else if (!row.reviewFirst || (individual && rows.length === 1)) next.add(row.id)
  }
  return next
}

/** Preserve rejections across overlapping proposals. A new review-only row is
 * always off unless that exact row was individually selected before. */
export function refreshSelection(
  rows: readonly RoughItem[],
  selected: ReadonlySet<string>,
  updated: readonly RoughItem[],
) {
  const excluded = new Set<number>()
  const manual = new Set<number>()
  for (const r of rows) {
    if (!selected.has(r.id)) for (let i = r.start; i <= r.end; i++) excluded.add(i)
    if (!r.reviewFirst) continue
    for (let i = r.start; i <= r.end; i++) manual.add(i)
    if (r.alternate) for (let i = r.alternate.start; i <= r.alternate.end; i++) manual.add(i)
  }
  const confirmed = new Map(
    rows.filter((r) => r.reviewFirst && selected.has(r.id)).map((r) => [r.id, r.supplemental]),
  )
  const next = new Set<string>()
  for (const r of updated) {
    if (r.reviewFirst && (!confirmed.has(r.id) || confirmed.get(r.id) !== r.supplemental)) continue
    let skipped = false
    for (let i = r.start; i <= r.end; i++)
      if (excluded.has(i) || (!r.reviewFirst && manual.has(i))) skipped = true
    if (!skipped) next.add(r.id)
  }
  return next
}

export function roughAction(
  items: readonly RoughItem[],
  keep = 0.3,
  options: {
    threshold?: number
    confirmedGaps?: number[]
    confirmedRepeats?: string[]
    confirmedFillers?: string[]
  } = {},
): Edit {
  const indices: number[] = [],
    gaps: number[] = []
  const confirmed = new Set(options.confirmedRepeats)
  const confirmedFillers = new Set(options.confirmedFillers)
  for (const { kind, start, end, reviewFirst, id } of items) {
    if (kind === 'filler' && reviewFirst && (!confirmedFillers.has(id) || id !== `filler-${start}-${end}`))
      continue
    if (kind === 'repeat' && reviewFirst && (!confirmed.has(id) || id !== `repeat-${start}-${end}`))
      continue
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      end - start > 120
    )
      continue
    if (kind === 'gap') gaps.push(start)
    else for (let i = start; i <= end; i++) indices.push(i)
  }
  return {
    type: 'rough',
    indices,
    gaps,
    keep,
    threshold: options.threshold,
    confirmedGaps: options.confirmedGaps,
  }
}
