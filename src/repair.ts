import { buildPlan, lastBefore, TIME_EPSILON, tokenize, type Word, type Token, type Plan } from './edl'
import { isDownmixed, type AudioSource } from './source'
import { inspectGaps } from './intake'
import { tr } from './i18n'

// Do not pass just a start time to Whisper. Its overlap windows are allowed to
// look back, so expose only this view, with its own zero and no checkpoint key.
export function repairWindow(source: AudioSource, tokens: Token[], a: number, b: number): AudioSource {
  const invalid = () =>
    new Error(
      tr(
        '请选中连续的保留内容。请先还原这段中的删除和缩短操作，或避开重叠发言。',
        'Select continuous retained audio. Restore cuts and shortened gaps inside the selection, or avoid overlapping speech.',
      ),
    )
  if (
    !tokens[a] ||
    !tokens[b] ||
    b < a ||
    tokens.slice(a, b + 1).some((t) => t.deleted || t.keep != null || (t.protected && t.kind === 'word'))
  )
    throw invalid()
  const { sampleRate, numberOfChannels } = source
  const start = tokens[a].start,
    end = tokens[b].end
  const base = Math.round(start * sampleRate)
  const length = Math.min(source.length, Math.round(end * sampleRate)) - base
  if (!(length > 0 && base >= 0)) throw invalid()
  return {
    sampleRate,
    numberOfChannels,
    downmixed: isDownmixed(source),
    length,
    duration: end - start,
    peaks: new Float32Array(),
    async read(lo, hi) {
      if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo < 0 || hi > length || lo >= hi)
        throw invalid()
      const data = await source.read(base + lo, base + hi)
      if (data.length !== numberOfChannels || data.some((d) => d.length !== hi - lo)) throw invalid()
      return data
    },
  }
}

export async function replaceWindow(
  source: AudioSource,
  tokens: Token[],
  a: number,
  b: number,
  words: Word[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const view = repairWindow(source, tokens, a, b)
  if (!words.some((w) => w.text?.trim()) || words.some((w) => w.start < 0 || w.end > view.duration + 1e-6))
    throw new Error(
      tr(
        '没有找到与选区匹配的人声，请扩大选区或指定语言后重试。',
        'No speech aligned to this selection. Select a longer passage or choose the spoken language.',
      ),
    )
  const start = tokens[a].start,
    end = tokens[b].end
  const old = tokens.slice(a, b + 1)
  const local = tokenize(
    words.map((w) => {
      const at = Math.max(
        0,
        lastBefore(old, (t) => t.start <= start + (w.start + w.end) / 2),
      )
      return { ...w, speaker: old[at].speaker }
    }),
    view.duration,
  )
  const checked = await inspectGaps(local, view, signal)
  signal?.throwIfAborted()
  const result = checked.map((t, i) => ({
    ...t,
    start: Math.min(end, start + t.start),
    end: Math.min(end, start + t.end),
    ...(!i && old[0].breakBefore ? { breakBefore: true } : {}),
    ...(!i && (old[0].leadIn || (old[0].breakBefore && t.start > 0))
      ? { leadIn: (old[0].leadIn ?? 0) + t.start }
      : {}),
  }))
  for (const mark of old) {
    if (!mark.chapter) continue
    const i = lastBefore(result, (t) => t.start <= mark.start + TIME_EPSILON)
    const word = result[i]
    if (
      word?.kind !== 'word' ||
      word.start < mark.start - TIME_EPSILON ||
      result[i - 1]?.start >= mark.start - TIME_EPSILON ||
      word.chapter
    )
      throw new Error(
        tr(
          '无法保留原章节位置。请避开章节标记，重新选择片段后再试。',
          'This edit could move a chapter marker. Try again without crossing a chapter boundary.',
        ),
      )
    word.chapter = mark.chapter
  }
  const next = tokens.slice(0, a).concat(result, tokens.slice(b + 1))
  // Earlier edits take precedence over changing a label at their boundary.
  const cuts = buildPlan(tokens, source.duration).cuts,
    updated = buildPlan(next, source.duration).cuts
  if (
    cuts.length !== updated.length ||
    cuts.some(
      (cut, i) =>
        Math.abs(cut.start - updated[i].start) > 1e-6 || Math.abs(cut.end - updated[i].end) > 1e-6,
    )
  )
    throw new Error(
      tr(
        '识别边界会影响相邻剪口。请先还原相邻剪口再重试。',
        'Recognition would move an adjacent cut. Restore the adjacent cut first.',
      ),
    )
  return next
}

/** A bounded audition in edited time. Clip positions remain in document time. */
export function previewPlan(plan: Plan, start: number, end: number): Plan {
  const clips: Plan['clips'] = [],
    cuts: Plan['cuts'] = []
  let total = 0
  for (const clip of plan.clips) {
    if (clip.offset >= end) break
    const left = clip.start + Math.max(0, start - clip.offset)
    const right = Math.min(clip.end, clip.start + (end - clip.offset))
    if (right - left <= 1e-7) continue
    const prev = clips.at(-1)
    if (prev && prev.end < left) cuts.push({ start: prev.end, end: left })
    const { soft: _, noBorrow: __, ...base } = clip
    const keepEdge = !!prev && left - clip.start <= 1e-7
    clips.push({ ...(keepEdge ? clip : base), start: left, end: right, offset: total })
    total += right - left
  }
  return { clips, cuts, total }
}
