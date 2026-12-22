import { captionColumns, wrapSubtitle } from './captionWrap'
import { splitPlan } from './sequence'
import { editedAt, needsSpace, type Plan, type Token } from './edl'
import { tr } from './i18n'
import { frameAt, recordingRate, type Rate } from './frameRate'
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
type Options = {
  fps?: number
  path?: string
  paths?: string[]
  /** The brightness curve of HDR footage. FCPXML then describes an HDR timeline. */
  hdr?: 'hlg' | 'pq'
}
export type Cue = { speaker: string; text: string; start: number; end: number }

function clean(s: string) {
  // Remove invalid XML characters and prevent a forged extra cue via newlines.
  return s
    .replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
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

export function cues(tokens: Token[], plan: Plan) {
  const out: Cue[] = []
  const lastMs = Math.round(plan.total * 1000)
  const toMs = (time: number) => Math.max(0, Math.min(lastMs, Math.round(editedAt(plan, time) * 1000)))
  let current: Cue | undefined
  let columns = 0
  for (const t of tokens) {
    if (t.breakBefore) current = undefined
    if (t.deleted || t.mediaOnly || t.kind !== 'word') {
      if (t.mediaOnly) current = undefined
      continue
    }
    const body = clean(t.text)
    if (!body) continue
    const start = toMs(t.start)
    const end = toMs(t.end)
    if (end <= start) continue
    const speaker = clean(t.speaker)
    const size = captionColumns(body)
    const space = current && needsSpace(current.text, body, t.spaceBefore) ? ' ' : ''
    // All gap tests are in the edited clock, including pauses shortened by the user.
    if (
      !current ||
      t.breakBefore ||
      speaker !== current.speaker ||
      start < current.end ||
      start - current.end >= 500 ||
      end - current.start > 6000 ||
      columns + space.length + size > 70
    ) {
      current = { speaker, text: body, start, end }
      columns = size
      out.push(current)
    } else {
      current.text += space + body
      current.end = Math.max(current.end, end)
      columns += size + space.length
    }
    if (/[。！？!?…\.]["'”’」』）》)]*$/u.test(body) || (columns >= 30 && /[，、,;；:：]$/u.test(body)))
      current = undefined
  }
  return out
}

/** Both subtitle types carry visible speaker labels, even in players lacking WebVTT voice styling. */
export function captions(tokens: Token[], plan: Plan, format: Subtitle): string {
  const rows = cues(tokens, plan)
  if (!rows.length)
    throw new Error(
      tr(
        '没有可导出的字幕，请恢复部分发言。',
        'Restore at least one spoken word before exporting captions.',
      ),
    )
  const escape = format === 'srt' ? srtText : escapeText
  const blocks = rows.map((cue, i) => {
    const when = timestamp(cue.start, format) + ' --> ' + timestamp(cue.end, format)
    const body = (cue.speaker ? '[' + cue.speaker + '] ' : '') + cue.text
    return (format === 'srt' ? String(i + 1) + '\n' : '') + when + '\n' + escape(wrapSubtitle(body))
  })
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + blocks.join('\n\n') + '\n\n'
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
export function frameEdits(plan: Plan, duration: number, rate: Rate) {
  const frame = (seconds: number) => frameAt(seconds, rate)
  const sourceLength = frame(duration)
  const length = frame(plan.total)
  if (!plan.clips.length || length < 1 || length > sourceLength)
    throw new Error(
      tr(
        '没有足够的内容生成时间轴，请至少保留一帧。',
        'Keep at least one frame before exporting a timeline.',
      ),
    )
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
    return { length, runs: segments.map((s) => ({ ...s, asset: 0 })) }
  }
  const frame = (s: number) => frameAt(s, rate)
  const length = frame(plan.total)
  const parts = splitPlan(track.sequence, plan)
  if (!length || !parts.length) throw new Error(tr('请至少保留一帧。', 'Keep at least one frame.'))
  const runs: (Segment & { asset: number })[] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i],
      offset = frame(p.offset)
    const count = frame(parts[i + 1]?.offset ?? plan.total) - offset
    if (count <= 0) continue
    const asset = track.assets[p.asset],
      range = asset.picture
    const whollyInside = range && p.start >= range.start - 1e-7 && p.end <= range.end + 1e-7
    const floor = whollyInside ? frame(range.start) : 0
    const limit = whollyInside ? frame(range.end) : Math.max(1, frame(asset.duration))
    // A whole source repeated on a fractional boundary can owe one more
    // output frame than it has. Repeat its final valid frame explicitly.
    // Genuine audio-only picture gaps remain visible to the XML check.
    const source = Math.max(floor, Math.min(frame(p.start), limit - count))
    const take = Math.min(count, Math.max(0, limit - source))
    if (take) runs.push({ asset: p.asset, source, offset, length: take })
    for (let n = take; n < count; n++)
      runs.push({ asset: p.asset, source: Math.max(0, limit - 1), offset: offset + n, length: 1 })
  }
  return { length, runs }
}

function describe(track: TimelineSource, plan: Plan, options: Options) {
  const rate = rateFor(options.fps ?? track.video?.fps ?? 30)
  const { runs: segments, length } = sourceFrames(track, plan, { rate })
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
  return {
    rate,
    segments,
    length,
    assets,
    used,
    video: used.some((i) => assets[i].video),
    width: track.video?.width ?? 1920,
    height: track.video?.height ?? 1080,
    channels: Math.max(...used.map((i) => assets[i].channels)),
    hz: Math.max(...used.map((i) => assets[i].hz)),
    title: xml(track.title),
  }
}
type Description = ReturnType<typeof describe>

function fcpxml(m: Description, hdr: Options['hdr']) {
  const time = (frames: number) => {
    const n = frames * m.rate.denominator,
      d = m.rate.numerator
    return n % d === 0 ? String(n / d) + 's' : n + '/' + d + 's'
  }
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
      formats.push(
        `    <format id="${format}" frameDuration="${time(1)}" width="${a.video.width}" height="${a.video.height}"/>`,
      )
    }
    return [
      `    <asset id="${a.id}" name="${a.name}" start="0s" duration="${time(a.sourceLength)}" hasVideo="${Number(!!a.video)}" format="${format}" hasAudio="1" audioSources="1" audioChannels="${a.channels}" audioRate="${a.hz}">`,
      `      <media-rep kind="original-media" src="${a.url}"/>`,
      '    </asset>',
    ].join('\n')
  })
  const clips = m.segments.map(({ asset, offset, source, length }) => {
    const a = m.assets[asset]
    const clip = `        <asset-clip ref="${a.id}" name="${a.name}" offset="${time(offset)}" start="${time(source)}" duration="${time(length)}" audioRole="dialogue"`
    if (!hdr || !a.video) return clip + '/>'
    // Final Cut imports a clip without this as "no conversion". An SDR clip would then look wrong.
    return `${clip}><adjust-colorConform autoOrManual="automatic" peakNitsOfPQSource="1000" peakNitsOfSDRToPQSource="203"/></asset-clip>`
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
