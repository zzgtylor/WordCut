import { cleanCaptionText as clean, captionColumns, captionSeparator, linesForCaption, wrapSubtitle } from './captionWrap'
import { splitPlan } from './sequence'
import { editedAt, fmt, needsSpace, paragraphs, type Plan, type Token } from './edl'
import { tr } from './i18n'
import { frameAt, recordingRate, type Rate } from './frameRate'
import { markers } from './studio'
import type { Track } from './project'

// XML needs source metadata, never audio samples or an open File.
type TimelineSource = Pick<
  Track,
  'name' | 'title' | 'duration' | 'video' | 'audio' | 'picture' | 'sequence'
> & {
  assets?: TimelineSource[]
  buffer: Pick<Track['buffer'], 'numberOfChannels' | 'sampleRate'>
}
type Subtitle = 'srt' | 'vtt'
type Timeline = 'fcpxml' | 'xml'
export type TimelineXmlOptions = {
  fps?: number
  path?: string
  paths?: string[]
  /** The brightness curve of HDR footage. FCPXML then describes an HDR timeline. */
  hdr?: 'hlg' | 'pq'
  tokens?: readonly Token[]
  includeMarkers?: boolean
}
type Options = TimelineXmlOptions
export type Cue = { speaker: string; text: string; start: number; end: number }

export interface CaptionExportOptions {
  maxColumns?: number
  karaoke?: boolean
}

export interface SpeakerStat {
  speaker: string
  seconds: number
  share: number
}

export interface PacingStats {
  rawDuration: number
  editedDuration: number
  savedSeconds: number
  savedRatio: number
  wordUnits: number
  wordsPerMinute: number
  pauseSeconds: number
  pauseRatio: number
  speakers: SpeakerStat[]
}


function escapeText(s: string) {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// SRT has no escape syntax, and players such as FFmpeg show "AT&amp;T" as is.
// Escape only what a parser would otherwise drop as a tag, decode as an entity
// or read as a time line. WebVTT requires the full set.
function srtText(s: string) {
  return s
    .replace(/&(?=(?:amp|lt|gt|quot|nbsp|#39);)/gi, '&amp;')
    .replace(/<(?=\/?(?:[a-z]|\d{2,}:)[^>]*>)/gi, '&lt;')
    .replaceAll('-->', '--&gt;')
}

function xml(s: string) {
  return escapeText(clean(s)).replaceAll('"', '&quot;').replaceAll("'", '&apos;')
}

const two = (n: number) => String(n).padStart(2, '0')
function timestamp(ms: number, format: Subtitle) {
  const time = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
    .map(two)
    .join(':')
  return time + (format === 'srt' ? ',' : '.') + String(ms % 1000).padStart(3, '0')
}

type CueWord = { text: string; start: number; end: number; space: string }
type BuiltCue = { cue: Cue; words: CueWord[] }

function wrapSubtitleWidth(text: string, width: number) {
  if (width === 42) return wrapSubtitle(text)
  const lines = linesForCaption(text, width, captionColumns)
  let result = lines[0] ?? ''
  let cursor = result.length
  for (let i = 1; i < lines.length; i++) {
    const hadSpace = text[cursor] === ' '
    const inferred = captionSeparator(lines[i - 1], lines[i])
    if (hadSpace) {
      result += (inferred ? '' : ' ') + '\n'
      cursor++
    } else if (!inferred) result += '\n'
    result += lines[i]
    cursor += lines[i].length
  }
  return result
}

function buildCues(tokens: readonly Token[], plan: Plan, options?: CaptionExportOptions): BuiltCue[] {
  const out: BuiltCue[] = []
  const lastMs = Math.round(plan.total * 1000)
  const toMs = (time: number) => Math.max(0, Math.min(lastMs, Math.round(editedAt(plan, time) * 1000)))
  const customWidth =
    options?.maxColumns !== undefined && Number.isFinite(options.maxColumns)
      ? Math.max(8, Math.floor(options.maxColumns))
      : undefined
  const limit = customWidth ?? 70
  const clauseThreshold = customWidth !== undefined && limit <= 36 ? Math.max(8, Math.floor(limit * 0.4)) : 30
  let current: BuiltCue | undefined
  let columns = 0

  function appendPiece(
    body: string,
    speaker: string,
    start: number,
    end: number,
    breakBefore: boolean | undefined,
    spaceBefore: boolean | undefined,
  ) {
    const size = captionColumns(body)
    const space = current && needsSpace(current.cue.text, body, spaceBefore) ? ' ' : ''
    // All gap tests are in the edited clock, including pauses shortened by the user.
    if (
      !current ||
      breakBefore ||
      speaker !== current.cue.speaker ||
      start < current.cue.end ||
      start - current.cue.end >= 500 ||
      end - current.cue.start > 6000 ||
      columns + space.length + size > limit
    ) {
      current = {
        cue: { speaker, text: body, start, end },
        words: [{ text: body, start, end, space: '' }],
      }
      columns = size
      out.push(current)
    } else {
      current.cue.text += space + body
      current.cue.end = Math.max(current.cue.end, end)
      current.words.push({ text: body, start, end, space })
      columns += size + space.length
    }
    if (
      /[。！？!?…\.]["'”’」』）》)]*$/u.test(body) ||
      (columns >= clauseThreshold && /[，、,;；:：]$/u.test(body))
    )
      current = undefined
  }

  for (const t of tokens) {
    if (t.breakBefore) current = undefined
    if (t.deleted || t.mediaOnly || t.kind !== 'word') {
      if (t.mediaOnly) current = undefined
      continue
    }
    const body = clean(t.text)
    if (!body) continue
    const rawStart = t.start
    const rawEnd = t.end
    const start = toMs(rawStart)
    const end = toMs(rawEnd)
    if (end <= start) continue
    const speaker = clean(t.speaker)
    const size = captionColumns(body)
    if (customWidth !== undefined && size > limit) {
      const parts = linesForCaption(body, limit, captionColumns)
      if (parts.length > 1 && end - start >= parts.length) {
        const totalCols = parts.reduce((sum, p) => sum + Math.max(1, captionColumns(p)), 0)
        let cursor = 0
        let prevEnd = start
        let seenCols = 0
        for (let k = 0; k < parts.length; k++) {
          const part = parts[k]
          let partSpaceBefore = k === 0 ? t.spaceBefore : undefined
          if (k > 0) {
            if (body[cursor] === ' ') {
              partSpaceBefore = true
              cursor++
            } else {
              partSpaceBefore = false
            }
          }
          cursor += part.length
          seenCols += Math.max(1, captionColumns(part))
          const subStart = k === 0 ? start : prevEnd
          const remaining = parts.length - 1 - k
          const target = start + Math.round(((end - start) * seenCols) / totalCols)
          const subEnd =
            k === parts.length - 1 ? end : Math.max(subStart + 1, Math.min(end - remaining, target))
          prevEnd = subEnd
          appendPiece(part, speaker, subStart, subEnd, k === 0 ? t.breakBefore : undefined, partSpaceBefore)
        }
        continue
      }
    }
    appendPiece(body, speaker, start, end, t.breakBefore, t.spaceBefore)
  }
  return out
}

export function cues(tokens: readonly Token[], plan: Plan, options?: CaptionExportOptions): Cue[] {
  return buildCues(tokens, plan, options).map((r) => r.cue)
}

function formatKaraokeCue(entry: BuiltCue, wrapWidth: number): string {
  const { cue, words } = entry
  const prefixText = cue.speaker ? '[' + cue.speaker + '] ' : ''
  const escapedPrefix = cue.speaker ? '[' + escapeText(cue.speaker) + '] ' : ''
  let prevAt = cue.start
  const lines: string[] = []
  let line = escapedPrefix
  let lineCols = captionColumns(prefixText)
  words.forEach((w, idx) => {
    const at = Math.max(prevAt, Math.min(cue.end, w.start))
    prevAt = at
    const prevText = idx > 0 ? words[idx - 1].text : ''
    const sep =
      idx === 0
        ? ''
        : w.space ||
            (/[\p{Script=Latin}\d.!?,;:\u201d]$/u.test(prevText) &&
            /[\p{Script=Latin}\d]/u.test(w.text) &&
            !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}.!?,;:)\]}]/u.test(
              w.text,
            )
              ? ' '
              : '')
    const tag = '<' + timestamp(at, 'vtt') + '>' + escapeText(w.text)
    const wordCols = captionColumns(w.text)
    if (idx > 0 && lineCols + sep.length + wordCols > wrapWidth) {
      lines.push(line)
      line = tag
      lineCols = wordCols
    } else {
      line += sep + tag
      lineCols += sep.length + wordCols
    }
  })
  if (line) lines.push(line)
  return lines.join('\n')
}

/** Both subtitle types carry visible speaker labels, even in players lacking WebVTT voice styling. */
export function captions(
  tokens: readonly Token[],
  plan: Plan,
  format: Subtitle,
  options?: CaptionExportOptions,
): string {
  const rows = buildCues(tokens, plan, options)
  if (!rows.length)
    throw new Error(
      tr(
        '没有可导出的字幕，请恢复部分发言。',
        'Restore at least one spoken word before exporting captions.',
      ),
    )
  const wrapWidth =
    options?.maxColumns !== undefined && Number.isFinite(options.maxColumns)
      ? Math.max(8, Math.floor(options.maxColumns))
      : 42
  const karaoke = format === 'vtt' && options?.karaoke === true
  const escape = format === 'srt' ? srtText : escapeText
  const blocks = rows.map((entry, i) => {
    const { cue } = entry
    const when = timestamp(cue.start, format) + ' --> ' + timestamp(cue.end, format)
    if (karaoke) return when + '\n' + formatKaraokeCue(entry, wrapWidth)
    const body = (cue.speaker ? '[' + cue.speaker + '] ' : '') + cue.text
    return (format === 'srt' ? String(i + 1) + '\n' : '') + when + '\n' + escape(wrapSubtitleWidth(body, wrapWidth))
  })
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + blocks.join('\n\n') + '\n\n'
}

const cjkSpoken = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
const latinSpoken = /[\p{L}\p{N}]+(?:['’._&-][\p{L}\p{N}]+)*/gu
function countSpokenUnits(text: string): number {
  const cjk = text.match(cjkSpoken)?.length ?? 0
  const words = text.replace(cjkSpoken, ' ').match(latinSpoken)?.length ?? 0
  return cjk + words
}

export function pacingStats(tokens: readonly Token[], plan: Plan, rawDuration: number): PacingStats {
  const safeRaw = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0
  const editedDuration = Math.max(0, plan.total)
  const savedSeconds = Math.max(0, safeRaw - editedDuration)
  const savedRatio = safeRaw > 0 ? savedSeconds / safeRaw : 0
  let wordUnits = 0
  let pauseTotal = 0
  const speakerMap = new Map<string, number>()

  for (const t of tokens) {
    if (t.deleted) continue
    const start = t.start
    const end = t.end
    const retained = end > start ? Math.max(0, editedAt(plan, end) - editedAt(plan, start)) : 0
    if (t.kind === 'pause') {
      pauseTotal += retained
    } else if (t.kind === 'word' && !t.mediaOnly) {
      const body = clean(t.text)
      if (!body) continue
      wordUnits += countSpokenUnits(body)
      const label = clean(t.speaker) || tr('说话人 1', 'Speaker 1')
      speakerMap.set(label, (speakerMap.get(label) ?? 0) + retained)
    }
  }

  const pauseSeconds = Math.min(editedDuration, pauseTotal)
  const pauseRatio = editedDuration > 0 ? pauseSeconds / editedDuration : 0
  const wordsPerMinute = editedDuration > 0 ? Math.round(wordUnits / (editedDuration / 60)) : 0
  const totalSpoken = [...speakerMap.values()].reduce((sum, s) => sum + s, 0)
  const speakers: SpeakerStat[] = [...speakerMap.entries()]
    .map(([speaker, seconds]) => ({
      speaker,
      seconds,
      share: totalSpoken > 0 ? seconds / totalSpoken : 0,
    }))
    .sort((a, b) => b.seconds - a.seconds || a.speaker.localeCompare(b.speaker))

  return {
    rawDuration: safeRaw,
    editedDuration,
    savedSeconds,
    savedRatio,
    wordUnits,
    wordsPerMinute,
    pauseSeconds,
    pauseRatio,
    speakers,
  }
}

export function markdownShowNotes(
  title: string,
  tokens: readonly Token[],
  plan: Plan,
  rawDuration?: number,
): string {
  const heading = clean(title) || 'WordCut'
  const stats = pacingStats(tokens, plan, rawDuration ?? plan.total)
  const summaryParts = [tr('成片时长：', 'Edited length: ') + fmt(plan.total)]
  if (rawDuration !== undefined && Number.isFinite(rawDuration) && rawDuration > plan.total + 0.5) {
    const pct = Math.round(stats.savedRatio * 100)
    summaryParts.push(
      tr(`已精简 ${fmt(stats.savedSeconds)}（${pct}%）`, `Saved ${fmt(stats.savedSeconds)} (${pct}%)`),
    )
  }
  if (stats.wordsPerMinute > 0) {
    summaryParts.push(tr(`语速：${stats.wordsPerMinute} 字/分`, `Pace: ${stats.wordsPerMinute} WPM`))
  }

  const sections: string[] = [`# ${heading}`, `> ${summaryParts.join(' · ')}`]

  const points = markers(tokens, plan)
  if (points.length > 0) {
    const chapterMap = new Map<string, string>()
    if (points[0].time >= 1) chapterMap.set('00:00', tr('开场', 'Intro'))
    for (const pt of points) {
      const clock = fmt(pt.time)
      const label = clean(pt.title)
      if (!label) continue
      const prior = chapterMap.get(clock)
      chapterMap.set(clock, prior ? `${prior} / ${label}` : label)
    }
    if (chapterMap.size > 0) {
      const lines = [...chapterMap.entries()].map(([clock, label]) => `- ${clock} ${label}`)
      sections.push(`## ${tr('章节时间轴', 'Chapters')}\n${lines.join('\n')}`)
    }
  }

  if (stats.speakers.length >= 2) {
    const speakerLines = stats.speakers.map(
      (s) => `- **${s.speaker}** — ${fmt(s.seconds)} (${Math.round(s.share * 100)}%)`,
    )
    sections.push(`## ${tr('说话人占比', 'Speakers')}\n${speakerLines.join('\n')}`)
  }

  let pendingBreak = false
  const retained: Token[] = []
  for (const t of tokens) {
    if (t.breakBefore || t.mediaOnly) pendingBreak = true
    if (t.deleted || t.mediaOnly) continue
    const chaptered = Boolean(t.chapter && clean(t.chapter))
    retained.push((pendingBreak || chaptered) && !t.breakBefore ? { ...t, breakBefore: true } : t)
    pendingBreak = false
  }

  const transcriptBlocks: string[] = []
  for (const row of paragraphs(retained)) {
    const slice = retained.slice(row.first, row.last + 1)
    const firstWord = slice.find((t) => t.kind === 'word' && clean(t.text))
    if (!firstWord) continue
    const chapterTitle = firstWord.chapter ? clean(firstWord.chapter) : ''
    if (chapterTitle) transcriptBlocks.push(`### ${chapterTitle}`)
    const body = slice.reduce((acc, t) => {
      if (t.kind !== 'word') return acc
      const word = clean(t.text)
      if (!word) return acc
      return acc + (needsSpace(acc, word, t.spaceBefore) ? ' ' : '') + word
    }, '')
    if (body) {
      const speaker = clean(row.speaker) || tr('说话人 1', 'Speaker 1')
      const clock = fmt(editedAt(plan, firstWord.start))
      transcriptBlocks.push(`**${speaker}** (${clock})${tr('：', ': ')}${body}`)
    }
  }
  if (transcriptBlocks.length > 0) {
    sections.push(`## ${tr('文稿正文', 'Transcript')}\n\n${transcriptBlocks.join('\n\n')}`)
  }

  return sections.join('\n\n') + '\n'
}

// https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/FrameRate/FrameRate.html
export const timelineRates = [23.976, 24, 25, 29.97, 30, 47.952, 48, 50, 59.94, 60, 100, 119.88, 120]
function rateFor(value: number): Rate {
  const rate = recordingRate(value)
  if (!Number.isInteger(rate.numerator) || rate.base < 1 || rate.base > 240) {
    throw new Error(tr('请选择与原片匹配的固定帧率。', 'Select a constant frame rate matching the source.'))
  }
  return rate
}

// Browsers supply File.name but omit the actual filesystem path. With no path
// specified, emit an offline file URL and let the editor relink the original.
function mediaUrl(fileName: string, path?: string) {
  const invalid = () =>
    new Error(
      tr(
        '请填写原片的绝对路径或留空，导入后重新链接。',
        'Enter an absolute local source path or leave it blank and relink after import.',
      ),
    )
  let local = path?.trim() || '/' + fileName.split(/[\\/]/).at(-1)
  if (/^file:/i.test(local)) {
    try {
      const url = new URL(local)
      if (url.host || url.search || url.hash) throw invalid()
      local = decodeURIComponent(url.pathname)
    } catch {
      throw invalid()
    }
  }
  if (/^[a-z]:[\\/]/i.test(local)) local = '/' + local.replaceAll('\\', '/')
  if (
    !local.startsWith('/') ||
    local.startsWith('//') ||
    local.endsWith('/') ||
    /[\u0000-\u001f]/.test(local)
  )
    throw invalid()
  const parts = local.split('/')
  if (parts.some((part) => part === '..' || part === '.')) throw invalid()
  return (
    'file://' +
    parts.map((part, i) => (i === 1 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part))).join('/')
  )
}

type Segment = { offset: number; source: number; length: number }
type PicturePart = { asset: number; offset: number; start: number; end: number }
type PictureSource = { duration: number; picture?: { start: number; end: number } }

// Round cumulative output times only. The source frame at a boundary must
// still belong to the kept interval. When the two clocks disagree by one
// frame, hold a kept picture instead of showing a deleted take. A tiny
// island with no usable center holds a neighbor, including at the beginning.
export function pictureRuns(
  parts: readonly PicturePart[],
  assets: readonly PictureSource[],
  total: number,
  rate: Rate,
  cut: boolean,
) {
  const frame = (time: number) => frameAt(time, rate, cut)
  const length = frame(total)
  const runs: (Segment & { asset: number })[] = []
  // The sampled packet must also belong to the original kept time range.
  // A rounding hold inherits the limits of the picture it repeats.
  const windows: PicturePart[] = []
  let cursor = 0
  function hold(until: number, part: PicturePart, source: number) {
    while (cursor < until) {
      runs.push({ asset: part.asset, offset: cursor++, source, length: 1 })
      windows.push(part)
    }
  }
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    const offset = frame(p.offset)
    const end = frame(parts[i + 1]?.offset ?? total)
    if (end <= offset) continue
    const asset = assets[p.asset],
      range = asset.picture
    // True audio-only intervals stay visible to the black-frame/XML check.
    const inside = range && p.start >= range.start - 1e-7 && p.end <= range.end + 1e-7
    const floor = inside ? frameAt(range.start, rate) : 0
    const limit = inside ? frameAt(range.end, rate) : Math.max(1, frameAt(asset.duration, rate))
    const source = Math.max(floor, frameAt(p.start, rate, true))
    const stop = Math.min(limit, frameAt(p.end, rate, true))
    if (stop <= source) {
      const prev = runs.at(-1)
      if (prev) hold(end, windows[windows.length - 1], prev.source + prev.length - 1)
      continue
    }
    hold(offset, p, source)
    const take = Math.min(end - offset, stop - source)
    runs.push({ asset: p.asset, offset, source, length: take })
    windows.push(p)
    cursor += take
    hold(end, p, stop - 1)
  }
  return { length: cursor, runs, windows }
}

export function frameEdits(plan: Plan, duration: number, rate: Rate) {
  const frame = (seconds: number) => frameAt(seconds, rate, plan.cuts.length > 0)
  const sourceLength = frameAt(duration, rate)
  const length = frame(plan.total)
  if (!plan.clips.length || length < 1 || length > sourceLength)
    throw new Error(
      tr(
        '没有足够的内容生成时间轴，请至少保留一帧。',
        'Keep at least one frame before exporting a timeline.',
      ),
    )
  if (plan.cuts.length) {
    const parts = plan.clips.map((c) => ({ ...c, asset: 0 }))
    const { runs } = pictureRuns(parts, [{ duration }], plan.total, rate, true)
    if (!runs.length) throw new Error(tr('请至少保留一帧。', 'Keep at least one frame.'))
    return { sourceLength, length, segments: runs.map(({ asset: _, ...s }) => s) }
  }
  let offset = 0
  let sourceEnd = 0
  const segments: Segment[] = []
  // Round cumulative boundaries only. Rounding each clip's length independently
  // can make the NLE and subtitle clock drift by seconds after hundreds of cuts.
  for (let i = 0; i < plan.clips.length; i++) {
    const clip = plan.clips[i]
    const end = i + 1 < plan.clips.length ? frame(plan.clips[i + 1].offset) : length
    const count = end - offset
    if (count <= 0) continue
    // Avoid repeating source frames at a sub-frame gap. Reserve sufficient
    // frames for subsequent clips when a final cut touches the end of the file.
    const source = Math.max(sourceEnd, Math.min(frame(clip.start), sourceLength - (length - offset)))
    const prev = segments.at(-1)
    if (prev && source === sourceEnd) prev.length += count
    else segments.push({ offset, source, length: count })
    sourceEnd = source + count
    offset = end
  }
  return { sourceLength, length, segments }
}

// Immutable source order is not necessarily playback order. Snap cumulative
// offsets, not each clip in isolation, including repeats of a whole file.
export function sourceFrames(track: TimelineSource, plan: Plan, settings: { rate: Rate }) {
  const { rate } = settings
  if (!track.sequence || !track.assets) {
    const { segments, length } = frameEdits(plan, track.duration, rate)
    return { length, runs: segments.map((s) => ({ ...s, asset: 0 })), windows: [] }
  }
  return pictureRuns(splitPlan(track.sequence, plan), track.assets, plan.total, rate, plan.cuts.length > 0)
}

function describe(track: TimelineSource, plan: Plan, options: Options) {
  const chosenFps = options.fps ?? track.video?.fps ?? 30
  const rate = rateFor(chosenFps)
  const { runs: segments, length } = sourceFrames(track, plan, { rate })
  if (!length) throw new Error(tr('请至少保留一帧。', 'Keep at least one frame.'))
  const assets = (track.assets ?? [track]).map((source, i) => {
    const sound = source.audio ?? source.buffer
    return {
      id: 'r' + (i * 2 + 2),
      file: 'file-' + (i + 1),
      name: xml(source.name),
      url: xml(mediaUrl(source.name, options.paths?.[i] ?? (i === 0 ? options.path : undefined))),
      channels: sound.numberOfChannels,
      hz: sound.sampleRate,
      sourceLength: Math.max(1, frameAt(source.duration, rate)),
      video: source.video,
      picture: source.picture,
    }
  })
  const used = [...new Set(segments.map((s) => s.asset))]
  for (const s of segments) {
    const source = assets[s.asset]
    const range = source.picture
    if (
      s.source + s.length > source.sourceLength ||
      (range && (s.source < frameAt(range.start, rate) || s.source + s.length > frameAt(range.end, rate)))
    )
      throw new Error(
        tr(
          '所选片段包含没有画面的音频，XML 无法补黑帧。请导出 MP4 或音频，或剪掉这些片段。',
          'The edit includes audio without picture. XML cannot add black frames. Export MP4 or audio, or trim those sections.',
        ),
      )
  }
  const primaryVideo = track.video ?? used.map((i) => assets[i].video).find((v) => v !== undefined)
  const chapterFrames =
    options.tokens && options.includeMarkers !== false
      ? markers(options.tokens, plan)
          .map((pt) => ({
            title: xml(pt.title),
            frame: Math.min(Math.max(0, length - 1), frameAt(pt.time, rate)),
          }))
          .filter((pt) => pt.title.length > 0)
      : []
  return {
    rate,
    chosenFps,
    segments,
    length,
    assets,
    used,
    video: used.some((i) => assets[i].video),
    width: primaryVideo?.width ?? 1920,
    height: primaryVideo?.height ?? 1080,
    channels: Math.max(...used.map((i) => assets[i].channels)),
    hz: Math.max(...used.map((i) => assets[i].hz)),
    title: xml(track.title),
    chapterFrames,
  }
}
type Description = ReturnType<typeof describe>

function fcpxml(m: Description, hdr: Options['hdr']) {
  const timeAt = (frames: number, r: Rate) => {
    const n = frames * r.denominator,
      d = r.numerator
    return n % d === 0 ? String(n / d) + 's' : n + '/' + d + 's'
  }
  const time = (frames: number) => timeAt(frames, m.rate)
  // Final Cut validates the project color space separately from the camera's.
  // Let it identify original media on import, even when the dimensions match.
  const color = hdr
    ? { hlg: '9-18-9 (Rec. 2020 HLG)', pq: '9-16-9 (Rec. 2020 PQ)' }[hdr]
    : '1-1-1 (Rec. 709)'
  const formats = [
    `    <format id="r1" frameDuration="${time(1)}" width="${m.width}" height="${m.height}" colorSpace="${color}"/>`,
  ]
  if (m.used.some((i) => !m.assets[i].video))
    formats.push('    <format id="r3" name="FFFrameRateUndefined"/>')
  const files = m.used.map((i) => {
    const a = m.assets[i]
    const format = a.video ? 'r' + (i * 2 + 5) : 'r3'
    if (a.video) {
      let assetFrameDuration = time(1)
      if (a.video.fps > 0 && Number.isFinite(a.video.fps) && Math.abs(a.video.fps - m.chosenFps) > 0.005) {
        const nativeRate = recordingRate(a.video.fps)
        if (Number.isInteger(nativeRate.numerator) && nativeRate.base >= 1 && nativeRate.base <= 240) {
          assetFrameDuration = timeAt(1, nativeRate)
        }
      }
      formats.push(
        `    <format id="${format}" frameDuration="${assetFrameDuration}" width="${a.video.width}" height="${a.video.height}"/>`,
      )
    }
    return [
      `    <asset id="${a.id}" name="${a.name}" start="0s" duration="${time(a.sourceLength)}" hasVideo="${Number(!!a.video)}" format="${format}" hasAudio="1" audioSources="1" audioChannels="${a.channels}" audioRate="${a.hz}">`,
      `      <media-rep kind="original-media" src="${a.url}"/>`,
      '    </asset>',
    ].join('\n')
  })
  const clipMarkers = new Map<number, { title: string; frame: number }[]>()
  for (const ch of m.chapterFrames) {
    let idx = m.segments.findIndex((s) => s.offset <= ch.frame && ch.frame < s.offset + s.length)
    if (idx < 0) idx = m.segments.findIndex((s) => s.offset >= ch.frame)
    if (idx < 0) idx = m.segments.length - 1
    if (idx >= 0) {
      const list = clipMarkers.get(idx) ?? []
      list.push(ch)
      clipMarkers.set(idx, list)
    }
  }
  const clips = m.segments.map(({ asset, offset, source, length }, idx) => {
    const a = m.assets[asset]
    const clip = `        <asset-clip ref="${a.id}" name="${a.name}" offset="${time(offset)}" start="${time(source)}" duration="${time(length)}" audioRole="dialogue"`
    const children: string[] = []
    if (hdr && a.video) {
      // Final Cut imports a clip without this as "no conversion". An SDR clip would then look wrong.
      children.push(
        '<adjust-colorConform autoOrManual="automatic" peakNitsOfPQSource="1000" peakNitsOfSDRToPQSource="203"/>',
      )
    }
    for (const ch of clipMarkers.get(idx) ?? []) {
      const localOffset = Math.min(length - 1, Math.max(0, ch.frame - offset))
      children.push(
        `<chapter-marker start="${time(source + localOffset)}" duration="${time(1)}" value="${ch.title}" posterOffset="0s"/>`,
      )
    }
    if (!children.length) return clip + '/>'
    if (children.length === 1 && hdr && a.video) return `${clip}>${children[0]}</asset-clip>`
    return [clip + '>', ...children.map((c) => '          ' + c), '        </asset-clip>'].join('\n')
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    `<fcpxml version="${hdr ? '1.11' : '1.10'}">`,
    '  <resources>',
    ...formats,
    ...files,
    '  </resources>',
    `  <project name="${m.title}">`,
    `    <sequence format="r1" duration="${time(m.length)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
    '      <spine>',
    ...clips,
    '      </spine>',
    '    </sequence>',
    '  </project>',
    '</fcpxml>',
    '',
  ].join('\n')
}

// Premiere imports legacy FCP 7 XML. Per-lane indices count only clips
// present on the lane (a sound-only source has no picture clip to link).
function xmeml(m: Description) {
  const ntsc = m.rate.denominator === 1001 ? 'TRUE' : 'FALSE'
  const rate = `<rate><timebase>${m.rate.base}</timebase><ntsc>${ntsc}</ntsc></rate>`
  const tc = `<timecode>${rate}<frame>0</frame><displayformat>NDF</displayformat></timecode>`
  const video = (v: { width: number; height: number }) =>
    `<samplecharacteristics>${rate}<width>${v.width}</width><height>${v.height}</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>`
  const audio = (hz: number) =>
    `<samplecharacteristics><depth>16</depth><samplerate>${hz}</samplerate></samplecharacteristics>`
  const emitted = new Set<string>()
  function file(a: Description['assets'][number]) {
    if (emitted.has(a.file)) return `<file id="${a.file}"/>`
    emitted.add(a.file)
    return [
      `<file id="${a.file}"><name>${a.name}</name><pathurl>${a.url.replace('file:///', 'file://localhost/')}</pathurl>`,
      `${rate}<duration>${a.sourceLength}</duration>${tc}<media>`,
      a.video ? `<video>${video(a.video)}</video>` : '',
      `<audio>${audio(a.hz)}<channelcount>${a.channels}</channelcount></audio></media></file>`,
    ].join('')
  }
  const lanes = Array.from({ length: m.channels }, (_, i) => ({
    kind: 'audio',
    index: i + 1,
    rows: [] as string[],
  }))
  if (m.video) lanes.unshift({ kind: 'video', index: 1, rows: [] })
  m.segments.forEach((s, i) => {
    const a = m.assets[s.asset]
    const refs = lanes.flatMap((lane, k) =>
      (lane.kind === 'video' ? !!a.video : lane.index <= a.channels)
        ? [{ lane, id: 'clipitem-' + (k * m.segments.length + i + 1), ordinal: lane.rows.length + 1 }]
        : [],
    )
    const links =
      refs.length === 1
        ? []
        : refs.map(({ lane, id, ordinal }) => {
            const pair = a.channels === 2 && lane.kind === 'audio' ? '<groupindex>1</groupindex>' : ''
            return `          <link><linkclipref>${id}</linkclipref><mediatype>${lane.kind}</mediatype><trackindex>${lane.index}</trackindex><clipindex>${ordinal}</clipindex>${pair}</link>`
          })
    for (const { lane, id } of refs) {
      lane.rows.push(
        [
          `        <clipitem id="${id}">`,
          `          <name>${a.name}</name><enabled>TRUE</enabled><duration>${a.sourceLength}</duration>${rate}`,
          `          <start>${s.offset}</start><end>${s.offset + s.length}</end><in>${s.source}</in><out>${s.source + s.length}</out>`,
          '          ' + file(a),
          `          <sourcetrack><mediatype>${lane.kind}</mediatype><trackindex>${lane.index}</trackindex></sourcetrack>`,
          ...links,
          '        </clipitem>',
        ].join('\n'),
      )
    }
  })
  const tracks = lanes.map((l) => ['      <track>', ...l.rows, '      </track>'].join('\n'))
  const picture = m.video ? tracks.shift() : ''
  const sequenceMarkers = m.chapterFrames.map(
    (ch) => `    <marker><name>${ch.title}</name><comment></comment><in>${ch.frame}</in><out>-1</out></marker>`,
  )
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE xmeml>',
    '<xmeml version="5">',
    '  <sequence id="sequence-1">',
    `    <name>${m.title}</name><duration>${m.length}</duration>${rate}${tc}`,
    '    <media>',
    ...(picture ? [`    <video><format>${video(m)}</format>`, picture, '    </video>'] : []),
    `    <audio><format>${audio(m.hz)}</format>`,
    ...tracks,
    '    </audio>',
    '    </media>',
    ...sequenceMarkers,
    '  </sequence>',
    '</xmeml>',
    '',
  ].join('\n')
}

export function timelineXml(
  track: TimelineSource,
  plan: Plan,
  format: Timeline,
  options: Options = {},
): string {
  const meta = describe(track, plan, options)
  return format === 'fcpxml' ? fcpxml(meta, options.hdr) : xmeml(meta)
}
