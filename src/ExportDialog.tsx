import { videoSaveError } from './videoSave'
import { DeliveryButton } from './DeliveryButton'
import { Fragment, useLayoutEffect, useRef, useState, useMemo } from 'react'
import {
  AudioLines,
  Music,
  FileJson,
  FileText,
  Captions,
  Clapperboard,
  Video,
  Film,
  ListMusic,
  Download,
  Copy,
  Check,
} from 'lucide-react'
import { tr } from './i18n'
import { Modal } from './Modal'
import { ErrorNote, FeedbackLink, message, safeName, saveAs } from './Dialogs'
import { projectData, type Track } from './project'
import { transcript, fmt, type Plan, type Token } from './edl'
import { CaptionOptions, PicturePreview } from './CaptionOptions'
import { defaultStyle, type CaptionStyle } from './captionStyle'
import { cropAxis, framedVideo, wholePicture, type Framing, type Shape } from './framing'
import { packProject, usedRecordings } from './projectPackage'
import { splitPlan } from './sequence'
import { audioSaveHint, canStageAudio, stageAudio, wavParts } from './audioDownload'
import { encodeWav } from './wav'
import { finishedAudio, qualityFor } from './exportAudio'
import { noPause, SoundOptions } from './SoundOptions'
import { timelineXml, cues, captions, markdownShowNotes, pacingStats, timelineRates } from './exports'
import { markers } from './studio'
import { videoSettings, DOWNLOAD_LIMIT_MB, AUDIO_BITRATE, type Resolution } from './videoSettings'
import { diskAvailable, exportVideoFiles, mediaNote, movieAdvice, useVideoCheck } from './videoCheck'
import type { HdrFormat } from './hdr'
import './videoExport.css'

type FilePicker = (options: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<FileSystemFileHandle>
const rates = timelineRates
function nearest(fps = 30) {
  return rates.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a))
}
export function ExportDialog({
  track,
  tokens,
  plan,
  close,
  done,
  sample,
  openNotes,
  openWord,
  backup = false,
  initialKind,
}: {
  track: Track
  tokens: Token[]
  plan: Plan
  close: () => void
  done: (backup: boolean, note?: string) => void
  sample: boolean
  openNotes?: () => void
  openWord?: () => void
  backup?: boolean
  initialKind?: string
}) {
  const [kind, setKind] = useState(
    initialKind ?? (!backup && plan.total ? (track.video ? 'mp4' : 'wav') : 'json'),
  )
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [section, setSection] = useState(0)
  const [packed, setPacked] = useState(false)
  const [fps, setFps] = useState(nearest(track.video?.fps))
  const [burn, setBurn] = useState(false)
  const [chosenStyle, setStyle] = useState(defaultStyle)
  const [compactCaptions, setCompactCaptions] = useState(false)
  const [karaokeVtt, setKaraokeVtt] = useState(false)
  const [includeXmlMarkers, setIncludeXmlMarkers] = useState(true)
  const [copiedMd, setCopiedMd] = useState(false)
  const timed = useMemo(() => cues(tokens, plan), [tokens, plan])
  const chapterCount = useMemo(() => markers(tokens, plan).length, [tokens, plan])
  const stats = useMemo(() => pacingStats(tokens, plan, track.duration), [tokens, plan, track.duration])
  const movieFiles = useMemo(() => exportVideoFiles(track, plan), [track, plan])
  const [chosenFraming, setFraming] = useState<Framing>(wholePicture)
  const { shape } = chosenFraming
  const framed = useMemo(
    () => track.video && framedVideo(track.video, { shape, focus: 0.5 }),
    [track.video, shape],
  )
  const { check, loading, failed } = useVideoCheck(movieFiles, framed, plan.total)
  const advice = framed && movieAdvice(framed, plan.total, diskAvailable(), check?.codecs)
  const [choice, setResolution] = useState<Resolution>()
  const [color, setColor] = useState<'sdr' | HdrFormat>('sdr')
  const format = kind === 'mp4' && check?.hdrVideo?.formats.find((f) => f === color)
  // HDR frames keep their own size. Resizing would make them SDR.
  const hdr = format ? check?.hdrVideo : undefined
  const resolution = hdr ? 'source' : (choice ?? advice?.best?.value ?? 1080)
  const [paths, setPaths] = useState<string[]>([])
  const xmlSources = useMemo(
    () =>
      track.sequence ? Array.from(new Set(splitPlan(track.sequence, plan).map((part) => part.asset))) : [0],
    [track.sequence, plan],
  )
  const ref = useRef<AbortController | null>(null)
  const busy = progress !== null
  useLayoutEffect(() => {
    if (!busy) return
    const controller = ref.current
    function confirmLeave(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    function leave(event: PageTransitionEvent) {
      if (!event.persisted) controller?.abort()
    }
    window.addEventListener('beforeunload', confirmLeave)
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('beforeunload', confirmLeave)
      window.removeEventListener('pagehide', leave)
      controller?.abort()
    }
  }, [busy])
  const xml = kind === 'fcpxml' || kind === 'xml'
  const audio = kind === 'wav' || kind === 'mp3'
  const text = useMemo(() => transcript(tokens), [tokens])
  const mdText = useMemo(
    () => (text ? markdownShowNotes(track.title, tokens, plan, track.duration) : ''),
    [track.title, tokens, plan, track.duration, text],
  )
  const movie = kind === 'mp4' && framed
  const settings = movie && videoSettings(hdr ?? movie, resolution)
  const framing = hdr ? wholePicture : chosenFraming
  const axis = track.video && cropAxis(track.video, framing.shape)
  // Upright videos are usually meant for the apps that cover their lower part.
  const upright = !!settings && settings.height > 1.6 * settings.width
  const style = useMemo(
    () => ({ ...chosenStyle, safe: upright && (chosenStyle.safe ?? true) }),
    [chosenStyle, upright],
  )
  const changeStyle = (part: Partial<CaptionStyle>) => setStyle((chosen) => ({ ...chosen, ...part }))
  const resolutions = hdr ? [{ ...hdr, value: 'source' as const }] : (advice?.rows ?? [])
  const incompatible = !!movie && !!check && !hdr && !check.codecs.includes(resolution)
  const original = useMemo(() => qualityFor(track), [track])
  const [restore, setRestore] = useState(true)
  const [cleanup, setCleanup] = useState({ noise: false, loudness: false })
  const quality = restore && original ? original : track.buffer
  const channels = movie ? Math.min(2, quality.numberOfChannels) : quality.numberOfChannels
  const [large, unsupportedMix] = useMemo(() => {
    const used = track.sequence?.map((s) => track.assets?.[s.asset] ?? track) ?? [track]
    return [
      used.some((t) => t.duration >= 3600),
      used.some((t) => t.duration >= 3600 && (t.audio?.numberOfChannels ?? 1) > 2),
    ]
  }, [track])
  const mb = settings
    ? ((settings.bitrate + AUDIO_BITRATE) * plan.total) / 8e6
    : kind === 'wav'
      ? (plan.total * quality.sampleRate * quality.numberOfChannels * 2) / 1e6
      : plan.total * 0.016
  const riffOverflow = kind === 'wav' && mb * 1e6 + 68 > 0xffffffff
  const direct = mb > 96 && diskAvailable()
  const needsStorage = mb > DOWNLOAD_LIMIT_MB && !direct
  // A picker may exist but fail to write. Sections always bypass the picker.
  const parts =
    kind === 'wav' && (needsStorage || direct) ? wavParts(plan.total, quality.sampleRate, channels) : []
  // The final section follows the actual mixed frame count. Cumulative
  // rounding at cut boundaries can differ from the estimated duration.
  const span = section > 0 ? parts[section - 1] : undefined
  const part = span && section === parts.length ? { start: span.start } : span
  const stage = !part && !riffOverflow && audio && needsStorage && canStageAudio()
  const tooLarge = (audio || movie) && needsStorage && !stage && !part
  const unavailable =
    (riffOverflow && !part) ||
    tooLarge ||
    incompatible ||
    ((movie || kind === 'fcpxml') && loading) ||
    (kind === 'json' && !!track.pendingHash)
  const groups = [
    {
      name: tr('音视频', 'Audio & video'),
      formats: [
        ...(track.video ? [['mp4', Video, 'MP4', tr('剪辑后的视频', 'Edited video')] as const] : []),
        ['wav', AudioLines, 'WAV', '16-bit PCM'],
        ['mp3', Music, 'MP3', '128 kbps'],
      ],
    },
    {
      name: tr('文稿与字幕', 'Text & captions'),
      formats: [
        ['srt', Captions, 'SRT', tr('剪辑版字幕', 'SubRip')],
        ['vtt', Captions, 'WebVTT', tr('网页字幕', 'Web captions')],
        ['md', FileText, 'Markdown', tr('文稿与章节 (.md)', 'Show notes (.md)')],
        ['txt', FileText, 'TXT', tr('纯文字稿', 'Transcript')],
        [
          'notes',
          ListMusic,
          tr('播客章节', 'Show notes'),
          sample ? tr('预置示例', 'Demo chapters') : tr('AI 生成时间戳目录', 'AI chapters'),
        ],
      ],
    },
    {
      name: tr('工程与时间轴', 'Project & timeline'),
      formats: [
        ['json', FileJson, 'JSON', tr('剪辑项目', 'EDL project')],
        ['fcpxml', Clapperboard, 'FCPXML', 'Final Cut Pro · Resolve'],
        ['xml', Film, 'XML', 'Premiere · FCP 7'],
      ],
    },
  ] as const
  function cancel() {
    ref.current?.abort()
    close()
  }
  async function download() {
    if (unavailable) return
    if (kind === 'notes') {
      openNotes?.()
      return
    }
    const ac = (ref.current = new AbortController())
    const suffix = part
      ? '-part-' + String(section).padStart(String(parts.length).length, '0') + '-of-' + parts.length
      : ''
    const filename =
      safeName(track.title) +
      suffix +
      (kind === 'json'
        ? packed
          ? '.wordcut.zip'
          : '.wordcut.json'
        : movie || audio
          ? '-edited.' + kind
          : '.' + kind)
    setError('')
    setProgress(0)
    const note = () => (rendered?.noisy ? noPause(rendered.noisy) : undefined)
    let rendered: Awaited<ReturnType<typeof finishedAudio>> | undefined
    try {
      let blob: Blob
      if (audio || movie) {
        const picker = (window as Window & { showSaveFilePicker?: FilePicker }).showSaveFilePicker
        const streamLarge = !part && direct && picker
        if (!part && !stage && mb > DOWNLOAD_LIMIT_MB && !streamLarge)
          throw new Error(
            tr(
              '文件过大，请在支持直接写入磁盘的新版 Chrome 独立标签页中导出。',
              'For a file this large, open in a standalone Chrome tab with direct file saving.',
            ),
          )
        let handle: FileSystemFileHandle | undefined
        if (streamLarge) {
          try {
            handle = await streamLarge.call(window, {
              suggestedName: filename,
              types: [
                {
                  description: kind.toUpperCase(),
                  accept: {
                    [movie ? 'video/mp4' : kind === 'wav' ? 'audio/wav' : 'audio/mpeg']: ['.' + kind],
                  },
                },
              ],
            })
          } catch (error) {
            throw movie ? videoSaveError('open', error) : error
          }
        }
        if (
          handle &&
          (track.assets ?? [track]).some(
            (t) => handle.name.normalize().toLowerCase() === t.name.normalize().toLowerCase(),
          )
        )
          throw new Error(
            tr(
              '请用新文件名保存，避免覆盖原片。',
              'Use a different filename to protect the original media.',
            ),
          )
        ac.signal.throwIfAborted()
        rendered = await finishedAudio(track, { tokens, plan }, restore && !!original, cleanup, ac.signal)
        const { buffer } = rendered
        if (movie) {
          const { encodeMp4 } = await import('./videoExport')
          ac.signal.throwIfAborted()
          let stream: FileSystemWritableFileStream | undefined
          try {
            stream = await handle?.createWritable()
          } catch (error) {
            throw videoSaveError('create', error)
          }
          blob = await encodeMp4(
            { ...track, buffer },
            plan,
            setProgress,
            ac.signal,
            stream,
            resolution,
            burn && timed.length ? { rows: timed, style } : undefined,
            format || undefined,
            framing,
          )
        } else {
          // The first WAV export must work even if the connection drops after opening the project.
          const encode = kind === 'wav' ? encodeWav : (await import('./mp3')).encodeMp3
          ac.signal.throwIfAborted()
          const render = (stream?: WritableStream<Uint8Array>) =>
            encode(buffer, plan.clips, setProgress, ac.signal, stream, part)
          if (stage) {
            await stageAudio(kind === 'wav' ? 'wav' : 'mp3', ac.signal, render, (file) =>
              saveAs(file, filename),
            )
            done(false, note())
            return
          }
          blob = await render(await handle?.createWritable())
        }
        ac.signal.throwIfAborted()
        if (handle) {
          done(false, note())
          return
        }
      } else if (xml) {
        const out = timelineXml(track, plan, kind === 'xml' ? 'xml' : 'fcpxml', {
          fps,
          paths,
          hdr: check?.transfer,
          tokens,
          includeMarkers: includeXmlMarkers,
        })
        blob = new Blob([out], { type: 'application/xml;charset=utf-8' })
      } else if (kind === 'srt' || kind === 'vtt') {
        const out = captions(tokens, plan, kind, {
          ...(compactCaptions ? { maxColumns: 28 } : {}),
          ...(kind === 'vtt' && karaokeVtt ? { karaoke: true } : {}),
        })
        blob = new Blob([out], {
          type: kind === 'srt' ? 'application/x-subrip;charset=utf-8' : 'text/vtt;charset=utf-8',
        })
      } else if (kind === 'md') {
        blob = new Blob([mdText], { type: 'text/markdown;charset=utf-8' })
      } else if (kind === 'json') {
        const project = projectData(track, tokens)
        blob = packed
          ? await packProject(
              project,
              usedRecordings(track).map((t) => t.file),
              ac.signal,
              setProgress,
            )
          : new Blob([project], { type: 'application/json' })
      } else blob = new Blob(['\ufeff', text], { type: 'text/plain;charset=utf-8' })
      if (!blob.size) throw new Error(tr('没有可导出的内容。', 'Nothing to export.'))
      saveAs(blob, filename)
      done(kind === 'json', note())
    } catch (e) {
      if (!ac.signal.aborted) {
        if (audio && !part && (direct || stage)) setError(audioSaveHint(e, stage) ?? message(e))
        else if (!(e instanceof DOMException && e.name === 'AbortError')) setError(message(e))
        setProgress(null)
      }
    } finally {
      rendered?.close()
    }
  }
  async function copyMarkdown() {
    if (!mdText) return
    try {
      await navigator.clipboard.writeText(mdText)
      setCopiedMd(true)
      setError('')
    } catch {
      setError(tr('浏览器未允许访问剪贴板。', 'Clipboard permission denied.'))
    }
  }
  const disabled = (v: string) =>
    busy || (!plan.total && v !== 'json') || (!text && ['srt', 'vtt', 'txt', 'md', 'notes'].includes(v))
  const footer = (
    <>
      <ErrorNote error={error} />
      {busy && <progress max={1} value={Math.min(0.99, progress)} />}
      <div className="actions">
        {!busy && <FeedbackLink />}
        <button className="btn" onClick={cancel}>
          {tr('取消', 'Cancel')}
        </button>
        <button className="btn primary" disabled={disabled(kind) || !!unavailable} onClick={download}>
          <Download size={17} />
          {busy
            ? progress >= 0.995
              ? tr('正在写入…', 'Saving…')
              : Math.floor(progress * 100) + '%'
            : kind === 'notes'
              ? tr('查看章节', 'Show notes')
              : kind === 'json' && packed
                ? tr('导出工程包', 'Export project package')
                : tr('导出 ', 'Export ') + kind.toUpperCase()}
        </button>
      </div>
    </>
  )
  return (
    <Modal footer={footer} title={tr('导出', 'Export')} close={cancel} className="export-panel">
      <div className="export-info">
        <span>{track.title}</span>
        <time>{fmt(plan.total, true)}</time>
      </div>
      {!backup && plan.total > 0 && (
        <div className="pacing-card" aria-label={tr('成片节奏与说话人占比', 'Pacing & speaker summary')}>
          <div className="pacing-metrics">
            {stats.wordsPerMinute > 0 && (
              <span>
                <strong>{stats.wordsPerMinute}</strong> {tr('字/分', 'WPM')}
              </span>
            )}
            <span>
              {tr('已精简 ', 'Saved ')}
              <strong>{Math.round(stats.savedRatio * 100)}%</strong>
              {stats.savedSeconds >= 0.5 ? ` (${fmt(stats.savedSeconds)})` : ''}
            </span>
            <span>
              {tr('停顿 ', 'Pauses ')}
              <strong>{Math.round(stats.pauseRatio * 100)}%</strong>
            </span>
          </div>
          {stats.speakers.length > 1 && (
            <div className="speaker-pills">
              {stats.speakers.map((s, idx) => (
                <span key={s.speaker} className={'speaker-pill speaker-tone-' + ((idx % 3) + 1)}>
                  <strong>{s.speaker}</strong>
                  <em>{Math.round(s.share * 100)}%</em>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      {track.partial && (
        <p className="warning export-partial">
          {tr(
            `仅前 ${track.partial.seconds} 秒已转写。导出的媒体将保留未转写的尾段，字幕只含已转写部分。`,
            `Only the first ${track.partial.seconds} seconds are transcribed. Media exports include the untranscribed section. Captions cover only transcribed speech.`,
          )}
        </p>
      )}
      {(openWord || text) && !backup && (
        <div className="direct-exports">
          {openWord && !backup && (
            <button className="word-entry link" disabled={busy} onClick={openWord}>
              <FileText size={16} />
              Word (.docx)
            </button>
          )}
          {!backup && text && (
            <DeliveryButton track={track} tokens={tokens} plan={plan} disabled={busy} onError={setError} />
          )}
        </div>
      )}
      {groups.map(({ name, formats }) => (
        <div className="format-group" key={name} role="group" aria-label={name}>
          <h3>{name}</h3>
          <div className="export-grid">
            {formats
              .filter(([kind]) => kind !== 'notes' || openNotes)
              .map(([type, Icon, label, desc]) => (
                <button
                  key={type}
                  aria-pressed={kind === type}
                  className={type === 'mp4' ? 'export-tile export-video' : 'export-tile'}
                  disabled={disabled(type)}
                  onClick={() => {
                    setKind(type)
                    setSection(0)
                    setCopiedMd(false)
                    setError('')
                  }}
                >
                  <Icon size={19} />
                  <span>
                    <strong>{label}</strong>
                    <small>{desc}</small>
                  </span>
                  {type === kind && <Check size={15} />}
                </button>
              ))}
          </div>
        </div>
      ))}
      {(audio || movie) && (
        <div className="audio-choice">
          <div className="audio-summary">
            <span>{tr('输出音频', 'Output audio')}</span>
            <strong>
              {quality.sampleRate / 1000} kHz ·{' '}
              {channels === 1
                ? tr('单声道', 'Mono')
                : channels === 2
                  ? tr('立体声', 'Stereo')
                  : channels + tr(' 声道', ' channels')}
            </strong>
          </div>
          {original && (
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={restore}
                onChange={(e) => {
                  setRestore(e.target.checked)
                  setSection(0)
                  setError('')
                }}
              />
              {tr('从原片重新读取音频', 'Render from original audio')}
            </label>
          )}
          <SoundOptions
            {...{ track, tokens, plan, busy }}
            original={restore && !!original}
            how={cleanup}
            change={setCleanup}
          />
          {large && (
            <small>
              {tr(
                '一小时以上的素材用 24 kHz 单声道试听。',
                'Files of one hour or more use a 24 kHz mono preview. ',
              )}
              {unsupportedMix
                ? tr(
                    '多于两个声道的长素材保留试听混音。如需原始分轨，请导出 XML。',
                    'Long files with more than two channels keep the preview mix. Use XML for the original tracks.',
                  )
                : original
                  ? tr(
                      '从原片读取会保留双声道，文件可能更大。',
                      'Reading originals preserves stereo and may increase the file size.',
                    )
                  : tr('XML 可回链原片。', 'XML links to the originals.')}
            </small>
          )}
          {parts.length > 0 && (
            <>
              <label className="wav-section">
                {tr('导出范围', 'Export range')}
                <select
                  value={section}
                  disabled={busy}
                  onChange={(e) => {
                    setSection(Number(e.target.value))
                    setError('')
                  }}
                >
                  <option value={0}>{tr('完整音频', 'Full recording')}</option>
                  {parts.map((span, i) => (
                    <option key={span.start} value={i + 1}>
                      {parts.length === 1
                        ? tr('浏览器下载', 'Browser download')
                        : i + 1 + '/' + parts.length}{' '}
                      · {fmt(span.start / quality.sampleRate)} – {fmt(span.end / quality.sampleRate)}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                {parts.length === 1
                  ? tr(
                      '无法写入所选位置时，可改用浏览器下载。',
                      'Choose Browser download if direct saving fails.',
                    )
                  : tr(
                      '需要小文件时，逐段选择并下载。分段按剪辑后的时间排列。',
                      'For smaller files, select and download one section at a time, in edited order.',
                    )}
              </small>
            </>
          )}
          {stage && (
            <small>
              {tr(
                '整段导出将先写入浏览器临时文件，约 ' + Math.ceil(mb) + ' MB。',
                'The full export uses about ' + Math.ceil(mb) + ' MB of temporary browser storage.',
              )}
            </small>
          )}
          {direct && !part && (
            <small>
              {tr('大文件将直接写入所选磁盘。', 'Large exports will stream to your chosen file.')}
            </small>
          )}
        </div>
      )}
      {settings ? (
        <div className="xml-settings movie-settings">
          <div>
            <label htmlFor="resolution">{tr('画面尺寸', 'Resolution')}</label>
            <select
              id="resolution"
              value={resolution}
              disabled={busy || !!hdr || resolutions.length < 2}
              onChange={(e) =>
                setResolution(
                  e.target.value === 'source' ? 'source' : (Number(e.target.value) as Resolution),
                )
              }
            >
              {resolutions.map(({ value, width, height }) => (
                <option
                  key={value}
                  value={value}
                  disabled={!hdr && !!check && !check.codecs.includes(value)}
                >
                  {width} × {height}
                  {value === 'source' ? tr('（原片）', ' (source)') : ''}
                </option>
              ))}
            </select>
            <span>{Math.round(settings.fps * 100) / 100} fps</span>
          </div>
          {check?.hdrVideo && (
            <div>
              <label htmlFor="color">{tr('色彩', 'Color')}</label>
              <select
                id="color"
                value={format || 'sdr'}
                disabled={busy}
                onChange={(e) => setColor(e.target.value as typeof color)}
              >
                <option value="sdr">SDR · H.264</option>
                {check.hdrVideo.formats.map((f) => (
                  <option key={f} value={f}>
                    {f === 'hevc'
                      ? tr('HDR · HEVC（苹果设备可播放）', 'HDR · HEVC (plays on Apple devices)')
                      : tr('HDR · VP9 10 位', 'HDR · VP9 10-bit')}
                  </option>
                ))}
              </select>
            </div>
          )}
          {hdr && (
            <p className="privacy">
              {format === 'hevc'
                ? tr(
                    '保留原片尺寸和 HDR 色彩，QuickTime、iPhone 和 Chrome 都能播放。每种颜色存为 8 位。',
                    'Keeps the source size and HDR colors. Plays in QuickTime, on iPhones and in Chrome. Colors are stored with 8 bits.',
                  )
                : tr(
                    '保留原片尺寸和完整的 10 位 HDR 色彩。Chrome、VLC 可以播放；QuickTime 和 iPhone 相册不能播放。',
                    'Keeps the source size and all 10 bits of the HDR colors. Plays in Chrome and VLC, but not in QuickTime or iPhone Photos.',
                  )}
            </p>
          )}
          {!hdr && (
            <div>
              <label htmlFor="shape">{tr('画面比例', 'Picture shape')}</label>
              <select
                id="shape"
                value={shape}
                disabled={busy}
                onChange={(e) => {
                  setFraming({ ...chosenFraming, shape: e.target.value as Shape })
                  setResolution(undefined)
                }}
              >
                <option value="source">{tr('原片比例', 'As recorded')}</option>
                <option value="9:16">{tr('9:16 竖屏', '9:16 vertical')}</option>
                <option value="4:5">4:5</option>
                <option value="1:1">{tr('1:1 方形', '1:1 square')}</option>
                <option value="16:9">{tr('16:9 横屏', '16:9 landscape')}</option>
              </select>
            </div>
          )}
          {timed.length > 0 && <CaptionOptions {...{ style, changeStyle, burn, setBurn, upright, busy }} />}
          {axis && (
            <div className="crop-position">
              <label htmlFor="focus">{tr('保留的部分', 'Visible part')}</label>
              <span aria-hidden="true">{axis === 'x' ? tr('左', 'Left') : tr('上', 'Top')}</span>
              <input
                id="focus"
                type="range"
                min={0}
                max={100}
                value={Math.round(framing.focus * 100)}
                disabled={busy}
                onChange={(e) => setFraming({ shape, focus: Number(e.target.value) / 100 })}
              />
              <span aria-hidden="true">{axis === 'x' ? tr('右', 'Right') : tr('下', 'Bottom')}</span>
            </div>
          )}
          {axis && (
            <p className="privacy">
              {tr(
                '整段视频使用同一个位置，不会自动跟随人物。裁切会放大画面，原片越清晰效果越好。',
                'The whole video uses the same position. It does not follow a person. Cropping enlarges the picture, so a sharp recording looks best.',
              )}
            </p>
          )}
          {((burn && timed.length > 0) || framing.shape !== 'source') && (
            <PicturePreview
              {...{ track, plan, framing }}
              rows={timed}
              style={burn && timed.length ? style : undefined}
            />
          )}
          <p className="privacy">
            {(hdr
              ? tr(
                  `本地编码 ${format === 'hevc' ? 'HEVC' : 'VP9'} + AAC，保留剪口淡化。预计 `,
                  `${format === 'hevc' ? 'HEVC' : 'VP9'} + AAC encoded locally with audio crossfades. Approx. `,
                )
              : tr(
                  '本地编码 H.264 + AAC，保留剪口淡化。预计 ',
                  'H.264 + AAC encoded locally with audio crossfades. Approx. ',
                )) +
              mb.toFixed(1) +
              ' MB'}
          </p>
        </div>
      ) : xml ? (
        <div className="xml-settings">
          <div>
            <label htmlFor="fps">{tr('时间轴帧率', 'Timeline frame rate')}</label>
            <select id="fps" value={fps} disabled={busy} onChange={(e) => setFps(Number(e.target.value))}>
              {rates.map((r) => (
                <option key={r} value={r}>
                  {r} fps
                </option>
              ))}
            </select>
          </div>
          {chapterCount > 0 && (
            <label className="remember-key">
              <input
                type="checkbox"
                checked={includeXmlMarkers}
                disabled={busy}
                onChange={(e) => setIncludeXmlMarkers(e.target.checked)}
              />
              {tr(`包含章节标记（${chapterCount} 处）`, `Include chapter markers (${chapterCount})`)}
            </label>
          )}
          {xmlSources.map((i) => {
            const source = track.assets?.[i] ?? track
            const id = 'source-path-' + i
            return (
              <Fragment key={i}>
                <label htmlFor={id} className="source-path-label">
                  {tr('原片完整路径（可选）', 'Original file path (optional)')}
                  {track.sequence && ' · ' + (i + 1) + ' · ' + source.name}
                </label>
                <input
                  id={id}
                  className="name-field"
                  value={paths[i] ?? ''}
                  disabled={busy}
                  placeholder={'/Users/me/Movies/' + source.name}
                  onChange={(e) => {
                    const next = paths.slice()
                    next[i] = e.target.value
                    setPaths(next)
                  }}
                />
              </Fragment>
            )
          })}
          <p className="privacy">
            {tr(
              '剪点对齐到帧。未填写路径时，请在剪辑软件中重新链接原片。仅导出剪点，不含音频淡化。',
              'Cuts snap to frame boundaries. Relink the original in your editor if the path is blank. XML carries cuts only, without rendered audio fades.',
            )}
          </p>
        </div>
      ) : (
        <p className="privacy">
          {audio
            ? tr(
                '按原速导出剪辑版，含交叉淡化。预计 ',
                'Your edit at original speed, with crossfades. Approx. ',
              ) +
              mb.toFixed(1) +
              ' MB'
            : kind === 'json' && packed
              ? tr(
                  '工程包含有完整原片和剪掉的内容，只发给可以看到这些内容的人。密钥不在包内。',
                  'The package contains the complete recordings and everything you cut. Share it only with people who may see that. Keys are excluded.',
                )
              : kind === 'json'
                ? tr(
                    '备份含已删文字，请勿当作净稿分享。请保留原片，恢复时需与 JSON 一起导入。密钥不在备份内。',
                    'Backups include deleted text. Do not share as a clean transcript. Keep the original media with this JSON. Keys are excluded.',
                  )
                : kind === 'notes'
                  ? sample
                    ? tr(
                        '打开按剪辑版对齐的示例章节，无需密钥。',
                        'Open preset chapters timed to this edit. No key needed.',
                      )
                    : tr(
                        '下一步确认后，将使用保留的文稿生成章节。',
                        'Review before sending the remaining text to Gemini.',
                      )
                  : tr('按说话人分段，使用剪辑后的时间轴。', 'Uses speaker names and the edited timeline.')}
        </p>
      )}
      {(kind === 'srt' || kind === 'vtt') && (
        <div className="audio-choice caption-format-card">
          <div className="caption-width-row">
            <span>{tr('字幕行宽', 'Caption width')}</span>
            <div className="caption-templates" role="group" aria-label={tr('字幕行宽', 'Caption width')}>
              <button
                type="button"
                className="btn"
                disabled={busy}
                aria-pressed={!compactCaptions}
                onClick={() => setCompactCaptions(false)}
              >
                {tr('标准宽行', 'Standard')}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                aria-pressed={compactCaptions}
                onClick={() => setCompactCaptions(true)}
              >
                {tr('竖屏短句', 'Short-video compact')}
              </button>
            </div>
          </div>
          {kind === 'vtt' && (
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={karaokeVtt}
                onChange={(e) => setKaraokeVtt(e.target.checked)}
              />
              {tr('逐词卡拉 OK 时间标签 (<00:00.000>)', 'Karaoke word timing (<00:00.000>)')}
            </label>
          )}
        </div>
      )}
      {kind === 'md' && (
        <div className="audio-choice md-export-card">
          <span>
            {tr(
              '生成适合 YouTube、小宇宙、Apple Podcasts、Notion 与 GitHub 的时间轴章节与完整文稿。',
              'Publication-ready chapters, speaker breakdown and transcript for YouTube, podcasts, Notion and GitHub.',
            )}
          </span>
          <button
            type="button"
            className="btn"
            disabled={busy || !mdText}
            onClick={() => void copyMarkdown()}
          >
            {copiedMd ? <Check size={15} /> : <Copy size={15} />}
            {copiedMd ? tr('已复制 Markdown', 'Copied Markdown') : tr('复制 Markdown', 'Copy Markdown')}
          </button>
        </div>
      )}
      {kind === 'json' && (
        <div className="audio-choice">
          <label>
            <input
              type="checkbox"
              checked={packed}
              disabled={busy}
              onChange={(e) => setPacked(e.target.checked)}
            />
            {tr('把原片一起打包', 'Include the original recordings')}
          </label>
          {packed && (
            <small>
              {tr('生成一个 .wordcut.zip 文件，约 ', 'Creates one .wordcut.zip file of about ') +
                (usedRecordings(track).reduce((sum, t) => sum + t.file.size, 0) / 1e6).toFixed(1) +
                tr(
                  ' MB。换一台电脑时，在“导入”里选它就能继续剪辑。里面的原片未压缩，用任何解压软件都能取出。',
                  ' MB. Choose it under Import on another computer to continue. The recordings are stored unchanged and any ZIP program can take them out.',
                )}
            </small>
          )}
        </div>
      )}
      {kind === 'json' && !packed && track.assets && track.sequence && (
        <p className="privacy">
          {tr('恢复时请同时选择这些原片', 'Include these originals when reopening')} ·{' '}
          {[...new Set([0, ...track.sequence.map((s) => s.asset)])]
            .map((i) => track.assets![i].name)
            .join(' · ')}
        </p>
      )}
      {movie && !hdr && mediaNote(check) && <p className="warning">{mediaNote(check)}</p>}
      {movie && loading && (
        <p className="privacy" role="status">
          {tr('正在检查视频编解码器…', 'Checking video codecs…')}
        </p>
      )}
      {movie && failed && (
        <p className="warning">
          {tr('预检失败，导出时将再次验证编解码器。', 'Preflight failed. Export will check codecs again.')}
        </p>
      )}
      {movie && !loading && advice?.message && !choice && !hdr && (
        <p className="warning">{advice.message}</p>
      )}
      {riffOverflow && !part && (
        <p role="alert" className="warning">
          {tr(
            'WAV 超过 4 GB。请选择 MP3 或分段导出。',
            'WAV exceeds 4 GB. Use MP3 or export shorter sections.',
          )}
        </p>
      )}
      {!riffOverflow && tooLarge && (!movie || advice?.best || choice || hdr) && (
        <p className="warning" role="alert">
          {tr(
            '预计超过内存下载上限 400 MB。可按段导出 WAV，或在桌面 Chrome 独立标签页中直接写盘。',
            'Estimate exceeds the 400 MB download limit. Export WAV sections or use a desktop Chrome tab with direct disk saving.',
          )}
          {movie && !hdr && advice?.best && (
            <button className="link" onClick={() => setResolution(advice.best!.value)}>
              {tr('改用 ', 'Use ')}
              {advice.best.width} × {advice.best.height}
            </button>
          )}
        </p>
      )}
      {kind === 'json' && track.pendingHash && (
        <p className="warning">{tr('请先完成原片校验。', 'Finish file verification first.')}</p>
      )}
    </Modal>
  )
}
