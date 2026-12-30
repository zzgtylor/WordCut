import {
  buildPlan,
  editedAt,
  lastBefore,
  fmt,
  needsSpace,
  validLabel,
  type History,
  type Plan,
  type SavedCut,
  type Token,
} from './edl'
import { tr } from './i18n'
import { fromTrack, sequenceLength, validateArrangement } from './sequence'
import type { Track } from './project'

/** Source ranges are ordered and disjoint. Compare both edges, even inside a long removal. */
export function nearestCut(cuts: Plan['cuts'], source: number) {
  if (!cuts.length) return -1
  const i = lastBefore(cuts, (cut) => cut.start <= source)
  if (i < 0) return 0
  const next = cuts[i + 1]
  return next && next.start - source < source - cuts[i].end ? i + 1 : i
}

/** Resolve on the edited clock at read time. No stale timecodes after a move, trim or undo. */
export function markers(tokens: readonly Token[], plan: Plan) {
  const out: { title: string; index: number; time: number }[] = []
  tokens.forEach((t, index) => {
    if (!t.deleted && t.kind === 'word' && t.chapter) {
      const time = editedAt(plan, t.start)
      if (time < plan.total) out.push({ title: t.chapter, index, time })
    }
  })
  return out
}

export function targetWord(tokens: readonly Token[], index: number) {
  const ok = (i: number) => tokens[i]?.kind === 'word' && !tokens[i].deleted && !tokens[i].mediaOnly
  for (let i = Math.max(0, index); i < tokens.length; i++) if (ok(i)) return i
  for (let i = Math.min(index - 1, tokens.length - 1); i >= 0; i--) if (ok(i)) return i
  return -1
}

export function parseClock(value: string, duration: number) {
  const result = /^(?:(\d{1,3}):([0-5]\d)|(\d{1,4})):([0-5]\d(?:\.\d{1,3})?)$/.exec(
    value.trim().replaceAll('：', ':'),
  )
  if (!result) return
  const seconds = Number(result[1] ?? 0) * 3600 + Number(result[2] ?? result[3]) * 60 + Number(result[4])
  return seconds <= duration ? seconds : undefined
}

export function chapterText(tokens: readonly Token[], plan: Plan) {
  const points = markers(tokens, plan)
  if (!points.length) return ''
  const lines = new Map<string, string>()
  if (points[0].time >= 1) lines.set('00:00', tr('开场', 'Intro'))
  for (const point of points) {
    const time = fmt(point.time)
    const prior = lines.get(time)
    lines.set(time, prior ? prior + ' / ' + point.title : point.title)
  }
  return [...lines].map(([time, title]) => time + ' ' + title).join('\n')
}

export const MAX_VERSIONS = 10
export function saveVersion(h: History, track: Track, label: string, createdAt = Date.now()): History {
  const name = label.trim()
  if (!validLabel(name) || !Number.isSafeInteger(createdAt) || createdAt < 0)
    throw new Error(tr('请为这个版本起一个简短的名称。', 'Give this version a short name.'))
  const prev = h.versions ?? []
  if (prev.length >= MAX_VERSIONS)
    throw new Error(tr('已保存 10 个版本。请先移除一个。', 'Ten versions saved. Remove one before saving another.'))
  const assets = track.assets ?? [track]
  if (track.partial || assets.some((t) => !t.hash || t.pendingHash))
    throw new Error(tr('请先完成转写和原片校验。', 'Finish transcription and media verification first.'))
  // Token objects and spans are immutable. Never hold a File, PCM, credentials or another undo log.
  const document = h.sequence ? { tokens: h.tokens, sequence: h.sequence } : fromTrack(h.tokens, assets[0].duration)
  validateArrangement(
    document,
    assets.map((t) => t.duration),
  )
  const version = { name, createdAt, hashes: assets.map((t) => t.hash), document }
  return { ...h, versions: [version, ...prev] }
}

export function versionFor(v: SavedCut, assets: readonly Pick<Track, 'hash' | 'duration'>[]) {
  if (
    !v ||
    !validLabel(v.name) ||
    !Number.isSafeInteger(v.createdAt) ||
    v.createdAt < 0 ||
    !Array.isArray(v.hashes) ||
    !v.hashes.length ||
    v.hashes.length > assets.length ||
    v.hashes.some((h, i) => !h || assets[i].hash !== h)
  )
    throw new Error(tr('版本与当前素材不匹配。', 'This version belongs to different media.'))
  validateArrangement(
    v.document,
    v.hashes.map((_, i) => assets[i].duration),
  )
  return v.document
}

export function removeVersion(h: History, index: number): History {
  if (!h.versions?.[index]) return h
  const versions = h.versions.filter((_, i) => index !== i)
  return { ...h, versions }
}

export function versionMetrics(
  cut: SavedCut,
  durations: readonly (number | Pick<Track, 'hash' | 'duration'>)[],
  currentTotal: number,
): { duration: number; words: number; cuts: number; delta: number } {
  try {
    if (!Array.isArray(durations) || !durations.length || !Array.isArray(cut?.hashes))
      return { duration: 0, words: 0, cuts: 0, delta: 0 }
    const assets: Pick<Track, 'hash' | 'duration'>[] = durations.map((item, i) =>
      typeof item === 'number'
        ? { hash: typeof cut.hashes[i] === 'string' ? cut.hashes[i] : '', duration: item }
        : item,
    )
    const doc = versionFor(cut, assets)
    const plan = buildPlan(doc.tokens, sequenceLength(doc.sequence))
    const words = doc.tokens.reduce(
      (sum, t) => sum + (t.kind === 'word' && !t.deleted && !t.mediaOnly ? 1 : 0),
      0,
    )
    return {
      duration: plan.total,
      words,
      cuts: plan.cuts.length,
      delta: plan.total - currentTotal,
    }
  } catch {
    return { duration: 0, words: 0, cuts: 0, delta: 0 }
  }
}

export type StudioSearchTarget = {
  kind: 'chapter' | 'line'
  index: number
  time: number
  label: string
  snippet: string
}

function compactSnippet(text: string, aroundChar = 0, maxChars = 36): string {
  const trimmed = text.trimStart()
  aroundChar -= text.length - trimmed.length
  const chars = Array.from(trimmed.trimEnd())
  if (chars.length <= maxChars) return chars.join('')
  const start = Math.max(0, Math.min(chars.length - maxChars, Math.max(0, aroundChar - 10)))
  const end = Math.min(chars.length, start + maxChars)
  return (start > 0 ? '…' : '') + chars.slice(start, end).join('').trim() + (end < chars.length ? '…' : '')
}

function openingPhrase(tokens: readonly Token[], fromIndex: number, maxChars = 36): string {
  let out = ''
  for (let i = fromIndex; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.deleted || t.mediaOnly) continue
    if (t.kind !== 'word') continue
    if (out && (t.breakBefore || t.speaker !== tokens[fromIndex].speaker)) break
    out += (needsSpace(out, t.text, t.spaceBefore) ? ' ' : '') + t.text
    if (Array.from(out).length >= maxChars + 6) break
  }
  return compactSnippet(out, 0, maxChars)
}

export function searchStudioTargets(
  tokens: readonly Token[],
  plan: Plan,
  query: string,
  limit = 8,
): StudioSearchTarget[] {
  const raw = query.trim()
  if (!raw || limit <= 0 || !tokens.length || plan.total <= 0) return []
  const chapterOnly = raw.startsWith('#')
  const lineOnly = raw.startsWith('@')
  const clean = (chapterOnly || lineOnly ? raw.slice(1) : raw).trim()
  if (!chapterOnly && !lineOnly) {
    if (Array.from(clean).length < 2) return []
    if (
      parseClock(clean, plan.total) !== undefined ||
      /^\d{1,4}[:：]\d{2}(?:\.\d{1,3})?$/.test(clean)
    )
      return []
  } else if (lineOnly && !clean) {
    return []
  }

  const out: StudioSearchTarget[] = []
  const lower = clean.toLowerCase()
  const normQuery = lower.replace(/\s+/gu, '')

  if (!lineOnly) {
    for (const m of markers(tokens, plan)) {
      if (!lower || m.title.toLowerCase().includes(lower) || m.title.toLowerCase().replace(/\s+/gu, '').includes(normQuery)) {
        out.push({
          kind: 'chapter',
          index: m.index,
          time: m.time,
          label: m.title,
          snippet: openingPhrase(tokens, m.index),
        })
        if (out.length >= limit) return out
      }
    }
    if (chapterOnly) return out
  }

  // Group retained words into natural speaker/paragraph turns for deduplicated line jumps.
  type Entry = { token: Token; index: number }
  const groups: Entry[][] = []
  let pendingBreak = false
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.breakBefore || t.mediaOnly) pendingBreak = true
    if (t.deleted || t.mediaOnly || t.kind !== 'word') continue
    const prev = groups.at(-1)
    if (!prev || pendingBreak || prev[0].token.speaker !== t.speaker) {
      groups.push([{ token: t, index: i }])
    } else {
      prev.push({ token: t, index: i })
    }
    pendingBreak = false
  }

  for (const group of groups) {
    if (out.length >= limit) break
    let display = ''
    let characters = 0
    let norm = ''
    const charOffsets: number[] = []
    const normToSlot: number[] = []
    group.forEach((entry, slot) => {
      if (slot && needsSpace(group[slot - 1].token.text, entry.token.text, entry.token.spaceBefore)) {
        display += ' '
        characters++
      }
      display += entry.token.text
      const piece = entry.token.text.toLowerCase().replace(/\s+/gu, '')
      // indexOf reports UTF-16 offsets, while the snippet slices code
      // points. Map each folded unit back to its original display position.
      for (const char of entry.token.text) {
        if (!/\s/u.test(char)) {
          const width = char.toLowerCase().length
          for (let k = 0; k < width; k++) {
            normToSlot.push(slot)
            charOffsets.push(characters)
          }
        }
        characters++
      }
      norm += piece
    })
    const pos = normQuery ? norm.indexOf(normQuery) : -1
    if (pos >= 0) {
      const slot = normToSlot[pos]
      const hit = group[slot]
      const time = editedAt(plan, hit.token.start)
      if (time < plan.total) {
        out.push({
          kind: 'line',
          index: hit.index,
          time,
          label: hit.token.speaker,
          snippet: compactSnippet(display, charOffsets[pos]),
        })
      }
    } else if (lower && group[0].token.speaker.toLowerCase().includes(lower)) {
      const hit = group[0]
      const time = editedAt(plan, hit.token.start)
      if (time < plan.total) {
        out.push({
          kind: 'line',
          index: hit.index,
          time,
          label: hit.token.speaker,
          snippet: compactSnippet(display, 0),
        })
      }
    }
  }
  return out
}
