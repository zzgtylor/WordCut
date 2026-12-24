import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronUp, Film, LoaderCircle, VideoOff } from 'lucide-react'
import { fmt, type Plan } from './edl'
import { tr } from './i18n'
import type { Track } from './project'
import { openPicture } from './softPicture'
import { followAudio, mappedCue, type PreviewClock } from './videoSync'
import './videoPreview.css'

type Props = {
  track: Track
  plan: Plan
  p: PreviewClock
  compact?: boolean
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

export function VideoPreview({ track, plan, p, compact = false }: Props) {
  const [hidden, setHidden] = useState(false)
  if (!track.video) return null
  const label = tr('画面预览', 'Video preview')
  const action = hidden
    ? tr('显示画面预览', 'Show video preview')
    : tr('收起画面预览', 'Hide video preview')
  const cue = mappedCue(track, plan, p.source)
  const media = cue && track.assets ? track.assets[cue.asset] : track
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
          </div>
          <div className="vp-meta">
            <span>
              {track.assets && track.sequence ? media.name : track.video.width + ' × ' + track.video.height}
            </span>
            {cue && (
              <time>
                {tr('原片 ', 'Source ')}
                {fmt(cue.target, true)}
              </time>
            )}
          </div>
        </>
      )}
    </section>
  )
}
