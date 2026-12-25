import { useEffect, useRef, useState } from 'react'
import { tr } from './i18n'
import { activeCues, captionTemplates, paintCaption, templateOf, type CaptionStyle } from './captionStyle'
import { sourceAt, type Plan } from './edl'
import type { Cue } from './exports'
import { coverBox, framedVideo, type Framing } from './framing'
import type { Track } from './project'
import { mappedCue } from './videoSync'
import { videoSettings } from './videoSettings'

const templateNames: Record<string, () => string> = {
  subtitle: () => tr('常规字幕', 'Subtitles'),
  interview: () => tr('访谈', 'Interview'),
  short: () => tr('短视频', 'Short video'),
  highlight: () => tr('金色重点', 'Highlight'),
}

/** A frame of the export with its crop and captions. */
export function PicturePreview({
  track,
  plan,
  rows,
  framing,
  style,
}: {
  track: Track
  plan: Plan
  rows: Cue[]
  framing: Framing
  /** Without a style there are no captions in the picture. */
  style?: CaptionStyle
}) {
  const target = useRef<HTMLCanvasElement>(null)
  const [sample, setSample] = useState(0)
  const row = rows[sample] ?? rows[0]
  const ms = row ? (row.start + row.end) / 2 : plan.total * 500
  const text = style ? activeCues(rows, ms, style.names) : ''
  const { shape, focus } = framing
  const latest = useRef(focus)
  const redraw = useRef<() => void>(undefined)
  useEffect(() => {
    const canvas = target.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const size = videoSettings(framedVideo(track.video!, { shape, focus: 0.5 }), 480)
    canvas.width = size.width
    canvas.height = size.height
    const draw = (video?: HTMLVideoElement) => {
      const w = canvas.width,
        h = canvas.height
      ctx.fillStyle = '#232334'
      ctx.fillRect(0, 0, w, h)
      if (video && video.videoWidth) {
        const picture = { width: video.videoWidth, height: video.videoHeight }
        const k = Math.min(w / picture.width, h / picture.height)
        const width = picture.width * k,
          height = picture.height * k
        const box =
          shape === 'source'
            ? { x: (w - width) / 2, y: (h - height) / 2, width, height }
            : coverBox(picture, { width: w, height: h }, latest.current)
        ctx.drawImage(video, box.x, box.y, box.width, box.height)
      }
      if (style) paintCaption(ctx, text, style)
    }
    redraw.current = draw
    draw()
    const cue = mappedCue(track, plan, sourceAt(plan, ms / 1000))
    if (!cue || cue.audioOnly) return
    const v = document.createElement('video')
    const url = URL.createObjectURL((track.assets?.[cue.asset] ?? track).file)
    v.muted = true
    v.playsInline = true
    v.onloadedmetadata = () => {
      v.currentTime = cue.target
    }
    v.onseeked = () => {
      redraw.current = () => draw(v)
      draw(v)
    }
    v.src = url
    return () => {
      v.onloadedmetadata = v.onseeked = null
      v.removeAttribute('src')
      v.load()
      URL.revokeObjectURL(url)
    }
  }, [ms, track, plan, text, style, shape])
  // Moving the crop must not load the recording again.
  useEffect(() => {
    latest.current = focus
    redraw.current?.()
  }, [focus])
  return (
    <div className="caption-preview">
      <canvas
        ref={target}
        aria-label={text || tr('导出画面预览', 'Preview of the exported picture')}
        role="img"
      />
      {rows.length > 1 && (
        <input
          type="range"
          min={0}
          max={rows.length - 1}
          value={sample}
          onChange={(e) => setSample(+e.target.value)}
          aria-label={
            style ? tr('预览其他字幕', 'Preview caption') : tr('预览其他时间', 'Preview another moment')
          }
        />
      )}
    </div>
  )
}

export function CaptionOptions({
  burn,
  setBurn,
  style,
  changeStyle,
  upright,
  busy,
}: {
  burn: boolean
  setBurn: (v: boolean) => void
  style: CaptionStyle
  /** Only the changed part. The shown style can differ from the stored choice. */
  changeStyle: (part: Partial<CaptionStyle>) => void
  upright: boolean
  busy: boolean
}) {
  function control(field: 'size' | 'theme' | 'position', label: string, options: Record<string, string>) {
    return (
      <label>
        {label}
        <select
          aria-label={label}
          value={style[field]}
          onChange={(e) => changeStyle({ [field]: e.target.value })}
        >
          {Object.entries(options).map(([id, value]) => (
            <option key={id} value={id}>
              {value}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <fieldset className="burn-options" disabled={busy}>
      <legend>
        <label>
          <input
            type="checkbox"
            disabled={busy}
            checked={burn}
            onChange={(e) => setBurn(e.target.checked)}
          />
          {tr('将字幕烧录到 MP4', 'Burn captions into MP4')}
        </label>
      </legend>
      {burn && (
        <>
          <div className="caption-templates" role="group" aria-label={tr('字幕模板', 'Caption templates')}>
            {captionTemplates.map(({ id, style: look }) => (
              <button
                key={id}
                type="button"
                className="btn"
                aria-pressed={templateOf(style) === id}
                onClick={() => changeStyle(look)}
              >
                {templateNames[id]()}
              </button>
            ))}
          </div>
          <div className="caption-controls">
            {control('theme', tr('字幕样式', 'Caption style'), {
              ink: tr('半透明底', 'Soft box'),
              outline: tr('白字描边', 'Outline'),
              gold: tr('金色描边', 'Gold'),
            })}
            {control('size', tr('字号', 'Caption size'), {
              small: tr('小', 'Small'),
              medium: tr('中', 'Medium'),
              large: tr('大', 'Large'),
            })}
            {control('position', tr('位置', 'Caption position'), {
              top: tr('上方', 'Top'),
              middle: tr('中央', 'Middle'),
              bottom: tr('下方', 'Bottom'),
            })}
            <label>
              <input
                type="checkbox"
                checked={style.names}
                onChange={(e) => changeStyle({ names: e.target.checked })}
              />
              {tr('显示说话人姓名', 'Show speaker names')}
            </label>
            {upright && (
              <label>
                <input
                  type="checkbox"
                  checked={!!style.safe}
                  onChange={(e) => changeStyle({ safe: e.target.checked })}
                />
                {tr('避开短视频平台的按钮', 'Keep clear of short-video buttons')}
              </label>
            )}
          </div>
        </>
      )}
    </fieldset>
  )
}
