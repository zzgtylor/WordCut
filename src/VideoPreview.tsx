import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Film,
  Headphones,
  LoaderCircle,
  Pause,
  Play,
  VideoOff,
} from 'lucide-react'
import { editedAt, fmt, type Plan, type Token } from './edl'
import { cues } from './exports'
import { tr } from './i18n'
import type { Track } from './project'
import { openPicture } from './softPicture'
import { activeCaptionRows } from './captionStyle'
import { followAudio, mappedCue, type PreviewClock } from './videoSync'
import './videoPreview.css'

type Props = {
  track: Track
  plan: Plan
  p: PreviewClock
  tokens?: readonly Token[]
  compact?: boolean
  inspectingDeleted?: boolean
  editedTotal?: number
  toggle?: () => void
  review?: { index: number; count: number; time: number; open: () => void }
}

/** A stand-in for files that the video element refuses, such as HEVC in many browsers. */
function DecodedPicture({ file, time }: { file: File; time: number }) {
  const element = useRef<HTMLCanvasElement>(null)
  const [picture, setPicture] = useState<Awaited<ReturnType<typeof openPicture>>>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    let opened: Awaited<ReturnType<typeof openPicture>> | undefined
    openPicture(file, element.current!).then(
      (value) => {
        if (!active) return value.close()
        opened = value
        setPicture(value)
      },
      () => active && setFailed(true),
    )
    return () => {
      active = false
      opened?.close()
    }
  }, [file])
  useEffect(() => {
    picture?.show(time).catch(() => setFailed(true))
  }, [picture, time])
  return (
    <>
      <canvas
        ref={element}
        role="img"
        aria-label={tr('视频画面', 'Video picture')}
        hidden={!picture || failed}
      />
      {!picture && !failed && <LoaderCircle className="spin" size={19} aria-hidden />}
      {failed && (
        <span role="status">
          <VideoOff size={20} />
          {tr(
            '此浏览器无法预览画面，仍可剪辑音轨。',
            'This browser cannot preview the picture. You can still edit the audio.',
          )}
        </span>
      )}
    </>
  )
}

function Picture({
  file,
  cue,
  p,
}: {
  file: File
  cue: NonNullable<ReturnType<typeof mappedCue>>
  p: PreviewClock
}) {
  const element = useRef<HTMLVideoElement>(null)
  const sync = useRef<ReturnType<typeof followAudio> | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  useLayoutEffect(() => {
    const video = element.current!
    const url = URL.createObjectURL(file)
    const connection = followAudio(video)
    sync.current = connection
    // The Web Audio player already supplies the clip's edited soundtrack.
    video.muted = true
    video.volume = 0
    video.src = url
    return () => {
      sync.current = null
      connection.pause()
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
    }
  }, [file])
  useLayoutEffect(() => {
    if (status === 'ready') sync.current?.update(cue, p.playing, p.rate)
    else sync.current?.pause()
  }, [status, cue.target, cue.clip, cue.audioOnly, p.playing, p.rate])

  return (
    <>
      <video
        ref={element}
        aria-label={tr('视频画面', 'Video picture')}
        preload="auto"
        muted
        playsInline
        disablePictureInPicture
        disableRemotePlayback
        hidden={status !== 'ready' || cue.audioOnly}
        onLoadedMetadata={(e) => setStatus(e.currentTarget.videoWidth ? 'ready' : 'error')}
        onError={() => setStatus('error')}
      />
      {cue.audioOnly && (
        <span>{tr('此处仅有音频，导出 MP4 时补黑帧。', 'Audio only here. MP4 uses black frames.')}</span>
      )}
      {!cue.audioOnly && status === 'loading' && <LoaderCircle className="spin" size={19} aria-hidden />}
      {!cue.audioOnly && status === 'error' && <DecodedPicture file={file} time={cue.target} />}
    </>
  )
}

export function VideoPreview({
  track,
  plan,
  p,
  tokens,
  compact = false,
  inspectingDeleted = false,
  editedTotal,
  toggle,
  review,
}: Props) {
  const [hidden, setHidden] = useState(false)
  const [liveCc, setLiveCc] = useState(false)
  const [compactCc, setCompactCc] = useState(false)
  const hasTokens = !!tokens && tokens.length > 0
  const captionList = useMemo(
    () => (liveCc && hasTokens ? cues(tokens, plan, compactCc ? { maxColumns: 28 } : undefined) : []),
    [liveCc, compactCc, hasTokens, tokens, plan],
  )
  if (!track.video) return null
  const label = tr('画面预览', 'Video preview')
  const action = hidden
    ? tr('显示画面预览', 'Show video preview')
    : tr('收起画面预览', 'Hide video preview')
  const cue = mappedCue(track, plan, p.source)
  const media = cue && track.assets ? track.assets[cue.asset] : track
  const editedMs = editedAt(plan, p.source) * 1000
  const liveRows = liveCc && !inspectingDeleted ? activeCaptionRows(captionList, editedMs) : []
  return (
    <section
      className={'video-preview' + (hidden ? ' collapsed' : '') + (compact ? ' compact' : '')}
      aria-label={label}
    >
      <div className="vp-title">
        <h3>
          <Film size={16} />
          {label}
        </h3>
        <div className="vp-actions">
          {hasTokens && !hidden && (
            <>
              {liveCc && (
                <button
                  type="button"
                  className="vp-cc-btn"
                  aria-pressed={compactCc}
                  title={tr(
                    '切换竖屏短句（28 列）或标准宽行字幕预览',
                    'Switch between compact short-video (28 col) and standard caption preview',
                  )}
                  aria-label={tr('短句字幕预览', 'Compact caption preview')}
                  onClick={() => setCompactCc(!compactCc)}
                >
                  {compactCc ? tr('短句', 'Compact') : tr('宽行', 'Standard')}
                </button>
              )}
              <button
                type="button"
                className="vp-cc-btn"
                aria-pressed={liveCc}
                title={tr('实时字幕预览', 'Live caption preview')}
                aria-label={tr('实时字幕预览', 'Live caption preview')}
                onClick={() => setLiveCc(!liveCc)}
              >
                CC
              </button>
            </>
          )}
          <button
            type="button"
            title={action}
            aria-label={action}
            aria-expanded={!hidden}
            onClick={() => setHidden(!hidden)}
          >
            {hidden ? (
              <Film size={17} />
            ) : (
              <>
                <ChevronLeft size={18} />
                <ChevronUp size={18} />
              </>
            )}
          </button>
        </div>
      </div>
      {!hidden && (
        <>
          <div className="vp-picture">
            {cue ? (
              media.video ? (
                <Picture key={cue.asset} file={media.file} cue={cue} p={p} />
              ) : (
                <span>{tr('此处仅有音频，MP4 将补黑帧。', 'Audio only here. MP4 uses black frames.')}</span>
              )
            ) : (
              <span>{tr('没有保留画面', 'No footage retained')}</span>
            )}
            {toggle && cue && (
              <button
                className="picture-toggle"
                onClick={toggle}
                aria-label={
                  p.playing
                    ? tr('暂停视频预览', 'Pause video preview')
                    : tr('播放视频预览', 'Play video preview')
                }
              >
                {p.playing ? (
                  <Pause size={20} fill="currentColor" />
                ) : (
                  <Play size={20} fill="currentColor" />
                )}
              </button>
            )}
            {liveRows.length > 0 && (
              <div className={'vp-caption-overlay' + (compactCc ? ' compact' : '')} aria-live="off">
                <div className="vp-caption-box">
                  {liveRows.map((row, i) => (
                    <div key={i}>
                      {row.speaker && <b className="vp-caption-speaker">[{row.speaker}] </b>}
                      {row.text}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="vp-meta">
            <span>
              {track.assets && track.sequence ? media.name : track.video.width + ' × ' + track.video.height}
            </span>
            {cue && (
              <time>
                {inspectingDeleted ? tr('已删原片 ', 'Cut source ') : tr('原片 ', 'Source ')}
                {fmt(cue.target, true)}
              </time>
            )}
          </div>
          {editedTotal !== undefined && (
            <dl className="edit-summary">
              <div>
                <dt>{tr('原片时长', 'Original')}</dt>
                <dd>
                  <time>{fmt(track.duration, true)}</time>
                </dd>
              </div>
              <div>
                <dt>{tr('已剪去', 'Removed')}</dt>
                <dd>
                  <time>{fmt(Math.max(0, track.duration - editedTotal), true)}</time>
                </dd>
              </div>
              <div>
                <dt>{tr('成片时长', 'Edited')}</dt>
                <dd>
                  <time>{fmt(editedTotal, true)}</time>
                </dd>
              </div>
            </dl>
          )}
          {review && (
            <button
              className="review-nearby"
              onClick={review.open}
              aria-label={tr('复核附近剪口', 'Review nearest cut')}
              aria-description={
                tr('剪口 ', 'Cut ') +
                (review.index + 1) +
                ' / ' +
                review.count +
                ' · ' +
                fmt(review.time, true)
              }
            >
              <Headphones size={16} />
              {tr('复核附近剪口', 'Review nearest cut')}
              <b>
                {review.index + 1} / {review.count}
              </b>
              <time>{fmt(review.time, true)}</time>
              <ChevronRight size={16} />
            </button>
          )}
        </>
      )}
    </section>
  )
}
