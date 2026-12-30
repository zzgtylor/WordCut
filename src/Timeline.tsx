import { useState, useEffect, useMemo, useRef, type CSSProperties, type PointerEvent } from 'react'
import {
  Play,
  Pause,
  Repeat,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
  ChevronDown,
  Check,
  Maximize,
  AudioLines,
  Scissors,
  ScanLine,
} from 'lucide-react'
import { fmt, editedAt, type Plan } from './edl'
import type { Player } from './player'
import { previewPlan } from './repair'
import {
  MAX_TIMELINE_ZOOM,
  computeWaveViewport,
  needsViewportRedraw,
  visibleBarRange,
  type WaveViewport,
} from './timelineViewport'

import type { AudioSource } from './source'
import { tr } from './i18n'

export function slider(value: number, min: number, max: number) {
  return { '--fill': ((value - min) * 100) / (max - min) + '%' } as CSSProperties
}

export type TimelineChapterItem = {
  index: number
  time: number
  source: number
  title: string
}

interface Props {
  chapters?: number[]
  chapterItems?: TimelineChapterItem[]
  onChapterClick?: (index: number, source: number) => void
  buffer: AudioSource
  suspendPeaks?: boolean
  edited: Plan
  original: boolean
  swap: () => void
  waveCut?: () => void
  navigate: () => void
  p: Player
  selection?: { start: number; end: number }
}
export function Timeline({
  chapters,
  chapterItems,
  onChapterClick,
  buffer,
  suspendPeaks,
  edited,
  original,
  swap,
  p,
  selection,
  waveCut,
  navigate,
}: Props) {
  const [zoom, setZoom] = useState(1)
  const [rateMenu, setRateMenu] = useState(false)
  const [mutedValue, setMutedValue] = useState(0.85)
  const [auditioning, setAuditioning] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const hoverTip = useRef<HTMLSpanElement>(null)
  const renderedViewport = useRef<WaveViewport | null>(null)
  const scheduleDrawRef = useRef<(() => void) | null>(null)
  const [w, setW] = useState(1)
  const duration = buffer.duration
  const peaks = buffer.peaks
  const width = Math.max(1, Math.round(w * zoom))
  const x = duration > 0 ? (p.source / duration) * width : 0
  const clampedHead = Math.min(Math.max(5, width - 5), Math.max(5, x)) - 1
  const time = original ? p.source : editedAt(edited, p.source)
  const len = original ? duration : edited.total
  useEffect(() => {
    if (!p.playing && auditioning) setAuditioning(false)
  }, [p.playing, auditioning])
  useEffect(() => {
    setAuditioning(false)
  }, [selection?.start, selection?.end, original])

  const selectionPlan = useMemo(() => {
    if (!selection || selection.end <= selection.start + 0.05 || duration <= 0) return null
    if (original) {
      const start = Math.max(0, selection.start)
      const end = Math.min(duration, selection.end)
      return end > start + 0.05
        ? { clips: [{ start, end, offset: 0 }], cuts: [], total: end - start }
        : null
    }
    const start = editedAt(edited, selection.start)
    const end = editedAt(edited, selection.end)
    if (end <= start + 0.05) return null
    const sub = previewPlan(edited, start, end)
    return sub.total > 0.05 && sub.clips.length ? sub : null
  }, [selection, original, duration, edited])

  function toggleSelectionPreview() {
    if (!selectionPlan) return
    if (auditioning && p.playing) {
      setAuditioning(false)
      p.pause()
      return
    }
    setAuditioning(true)
    p.play(selectionPlan.clips[0].start, p.rate, selectionPlan, false, () => setAuditioning(false))
  }

  const zoomTo = (z: number) => {
    const newZoom = Math.min(MAX_TIMELINE_ZOOM, Math.max(1, z))
    const offset = x - (scroll.current?.scrollLeft ?? 0)
    setZoom(newZoom)
    requestAnimationFrame(() => {
      if (scroll.current) scroll.current.scrollLeft = (x * newZoom) / zoom - offset
    })
  }
  useEffect(() => {
    const r = new ResizeObserver(([e]) => setW(e.contentRect.width))
    r.observe(scroll.current!)
    return () => r.disconnect()
  }, [])
  useEffect(() => {
    const sc = scroll.current
    if (!sc || zoom === 1) return
    if (x < sc.scrollLeft || x > sc.scrollLeft + w - 1) sc.scrollLeft = Math.max(0, x - w * 0.2)
  }, [p.source, w])
  const cut = original ? [] : edited.cuts
  const hasPinButtons = !!chapterItems?.length
  useEffect(() => {
    const c = canvas.current!
    const draw = () => {
      const h = c.clientHeight
      if (!h || width < 2 || duration <= 0) return
      const scrollLeft = scroll.current?.scrollLeft ?? 0
      const vp = computeWaveViewport(
        width,
        w,
        scrollLeft,
        240,
        typeof devicePixelRatio === 'number' ? devicePixelRatio : 1,
      )
      renderedViewport.current = vp
      const { scale } = vp
      c.width = Math.max(1, Math.floor(vp.width * scale))
      c.height = Math.round(h * scale)
      c.style.width = vp.width + 'px'
      c.style.transform = `translate3d(${vp.left}px, 0, 0)`
      const ctx = c.getContext('2d')!
      ctx.scale(scale, scale)
      ctx.translate(-vp.left, 0)
      const top = 27,
        bh = h - top
      const px = width / duration
      const dist =
        [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200].find(
          (t) => t * px >= 76,
        ) || 14400
      ctx.font = '12px ui-monospace, "SFMono-Regular", Consolas, monospace'
      const pillLeft = vp.left > 10 ? vp.left - 10 : 0
      const pillRight = vp.right < width - 10 ? vp.right + 10 : width
      ctx.fillStyle = '#f0eefe'
      ctx.beginPath()
      ctx.roundRect(pillLeft, top, Math.max(1, pillRight - pillLeft), bh, 7)
      ctx.fill()
      const tickSeconds = dist / 5
      const tickPx = tickSeconds * px
      const firstTick = tickPx > 0 ? Math.max(0, Math.floor((vp.left - 60) / tickPx)) : 0
      const lastTick =
        tickPx > 0 ? Math.ceil(Math.min(duration, (vp.right + 60) / px) / tickSeconds) : 0
      for (let i = firstTick; i <= lastTick && i * tickSeconds < duration; i++) {
        const rx = i * tickSeconds * px
        if (rx < vp.left - 60 || rx > vp.right + 60) continue
        ctx.fillStyle = '#c9c9d6'
        ctx.fillRect(Math.round(rx), top - (i % 5 ? 5 : 8), 1, i % 5 ? 5 : 8)
        if (i % 5 === 0 && rx < width - 38) {
          ctx.fillStyle = '#78788a'
          ctx.fillText(fmt(i * tickSeconds, dist < 1), rx === 0 ? 12 : rx - (dist < 1 ? 24 : 18), 12)
        }
      }
      ctx.save()
      ctx.clip()
      for (const r of cut) {
        const left = r.start * px,
          right = r.end * px
        if (right < vp.left || left > vp.right) continue
        const visLeft = Math.max(left, vp.left),
          visRight = Math.min(right, vp.right)
        if (visRight <= visLeft) continue
        ctx.fillStyle = '#eaeaef'
        ctx.fillRect(visLeft, top, visRight - visLeft, bh)
        ctx.strokeStyle = '#d2d2dd'
        ctx.save()
        ctx.beginPath()
        ctx.rect(visLeft, top, visRight - visLeft, bh)
        ctx.clip()
        const phaseOffset = Math.max(0, Math.floor((visLeft - left) / 6) * 6)
        for (let i = left - bh + phaseOffset; i < visRight; i += 6) {
          ctx.beginPath()
          ctx.moveTo(i, h)
          ctx.lineTo(i + bh, top)
          ctx.stroke()
        }
        ctx.restore()
      }
      let ci = 0
      const step = 3.6
      const { count, first: firstBar, last: lastBar } = visibleBarRange(width, step, vp.left, vp.right)
      const density = peaks.length / Math.max(1, count)
      for (let i = firstBar; i < lastBar; i++) {
        const bx = i * step + 1
        const first = Math.floor(i * density),
          last = Math.min(peaks.length, Math.ceil((i + 1) * density))
        let max = 0,
          sum = 0
        for (let j = first; j < last; j++) {
          max = Math.max(max, peaks[j])
          sum += peaks[j] * peaks[j]
        }
        const rms = Math.sqrt(sum / Math.max(1, last - first))
        const amp = Math.min(0.92, Math.pow(0.55 * max + 0.45 * rms, 0.74) * 1.15)
        const bar = Math.max(2, amp * bh)
        while (ci < cut.length && bx >= cut[ci].end * px) ci++
        ctx.fillStyle = ci < cut.length && bx >= cut[ci].start * px ? '#bcbac7' : '#7b67de'
        ctx.beginPath()
        ctx.roundRect(bx, top + bh * 0.5 - bar * 0.5, 2.35, bar, 1.175)
        ctx.fill()
      }
      ctx.restore()
      // The waveform uses source time. Chapter exports use edited time.
      const stamps = hasPinButtons ? chapterItems!.map((c) => c.source) : chapters
      if (stamps?.length) {
        ctx.fillStyle = '#068378'
        for (const stamp of stamps) {
          const cx = Math.round(stamp * px)
          if (cx < vp.left - 12 || cx > vp.right + 12) continue
          ctx.fillRect(cx, hasPinButtons ? top : top - 6, 1.5, hasPinButtons ? bh : bh + 6)
          if (!hasPinButtons) {
            ctx.beginPath()
            ctx.moveTo(cx, top - 7)
            ctx.lineTo(cx + 9, top - 7)
            ctx.lineTo(cx + 6, top - 4)
            ctx.lineTo(cx + 9, top)
            ctx.lineTo(cx, top)
            ctx.fill()
          }
        }
      }
    }
    let frame = 0
    const scheduleDraw = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        draw()
      })
    }
    scheduleDrawRef.current = scheduleDraw
    const r = new ResizeObserver(draw)
    r.observe(c.parentElement ?? c)
    draw()
    // Keep the existing waveform visible while the export owns decoding.
    const off = suspendPeaks ? undefined : buffer.onPeaks?.(scheduleDraw)
    return () => {
      scheduleDrawRef.current = null
      if (frame) cancelAnimationFrame(frame)
      off?.()
      r.disconnect()
    }
  }, [width, w, duration, peaks, edited, original, buffer, suspendPeaks, chapters, chapterItems, hasPinButtons])

  const seek = (e: PointerEvent<HTMLDivElement>) => {
    setAuditioning(false)
    p.seek(((e.clientX - e.currentTarget.getBoundingClientRect().left) / width) * duration)
  }

  function updateHoverTip(e: PointerEvent<HTMLDivElement>) {
    const tip = hoverTip.current
    if (!tip || duration <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const relX = Math.max(0, Math.min(width, e.clientX - rect.left))
    const hoverSource = (relX / width) * duration
    const hoverTime = original ? hoverSource : editedAt(edited, hoverSource)
    tip.textContent = fmt(hoverTime, true)
    const tipX = Math.min(Math.max(24, relX), Math.max(24, width - 24))
    tip.style.transform = `translate3d(${tipX}px, 0, 0) translateX(-50%)`
    tip.dataset.show = 'true'
  }
  function hideHoverTip() {
    if (hoverTip.current) delete hoverTip.current.dataset.show
  }

  return (
    <footer className="deck">
      <div className="transport">
        <div className="transport-left">
          <div className="controls">
            <button
              className="icon skip"
              aria-label={tr('后退 5 秒', 'Back 5 seconds')}
              title={tr('后退 5 秒', 'Back 5 seconds')}
              onClick={() => p.jump(-5)}
            >
              <RotateCcw />
              <b>5</b>
            </button>
            <button
              className="play"
              aria-label={p.playing ? tr('暂停', 'Pause') : tr('播放', 'Play')}
              title={tr('播放 / 暂停（空格）', 'Play / pause (Space)')}
              onClick={() => {
                setAuditioning(false)
                p.toggle()
              }}
              disabled={!len}
            >
              {p.playing ? <Pause size={19} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
            </button>
            <button
              className="icon skip"
              aria-label={tr('前进 5 秒', 'Forward 5 seconds')}
              title={tr('前进 5 秒', 'Forward 5 seconds')}
              onClick={() => p.jump(5)}
            >
              <RotateCw />
              <b>5</b>
            </button>
          </div>
          <button
            className="time"
            aria-label={tr('跳转到成片时间', 'Go to edited time')}
            aria-description={
              (original ? tr('原片', 'Original') : tr('成片', 'Edited')) +
              ' ' +
              fmt(time, true) +
              ' / ' +
              fmt(len, true)
            }
            title={tr('输入时间跳转到成片位置（⌘ / Ctrl + K）', 'Enter a time in the edit (⌘ / Ctrl + K)')}
            onClick={navigate}
          >
            <strong>{fmt(time, true)}</strong>
            <span>/</span>
            {fmt(len, true)}
          </button>
          <div className="speed">
            <button
              className="text-btn"
              aria-label={tr('播放速度', 'Playback speed')}
              aria-expanded={rateMenu}
              onClick={() => setRateMenu(!rateMenu)}
            >
              {p.rate}× <ChevronDown size={14} />
            </button>
            {rateMenu && (
              <>
                <button
                  className="catch"
                  aria-label={tr('关闭倍速菜单', 'Close speed menu')}
                  onClick={() => setRateMenu(false)}
                />
                <div className="menu upward">
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                    <button
                      key={r}
                      onClick={() => {
                        p.changeRate(r)
                        setRateMenu(false)
                      }}
                    >
                      {r}×{r === p.rate && <Check size={15} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="volume">
            <button
              className="icon"
              aria-label={p.volume ? tr('静音', 'Mute') : tr('取消静音', 'Unmute')}
              onClick={() => {
                if (p.volume) setMutedValue(p.volume)
                p.setVolume(p.volume ? 0 : mutedValue)
              }}
            >
              {p.volume ? <Volume2 /> : <VolumeX />}
            </button>
            <input
              type="range"
              min="0"
              max="1"
              step=".01"
              value={p.volume}
              aria-label={tr('音量', 'Volume')}
              style={slider(p.volume, 0, 1)}
              onChange={(e) => p.setVolume(+e.target.value)}
            />
          </div>
        </div>
        <div className="transport-right">
          {selectionPlan && (
            <button
              type="button"
              className={'range-open sel-audition' + (auditioning && p.playing ? ' active' : '')}
              aria-pressed={auditioning && p.playing}
              onClick={toggleSelectionPreview}
              aria-label={
                auditioning && p.playing
                  ? tr('停止试听选区', 'Stop selection preview')
                  : tr('试听选区', 'Play selection')
              }
              title={tr('仅试听当前划选区间', 'Audition only the selected range')}
            >
              <Repeat size={15} />
              <span>
                {auditioning && p.playing
                  ? tr('停止试听', 'Stop selection')
                  : tr('试听选区', 'Play selection')}
              </span>
            </button>
          )}
          <button
            className="range-open"
            disabled={!waveCut}
            onClick={waveCut}
            aria-label={tr('波形剪辑', 'Waveform cut')}
            title={
              waveCut
                ? tr('选择没有对齐文字的声音，试听后剪掉', 'Select and preview unlabelled audio')
                : tr('请先完成转写和原片校验', 'Finish transcription and verification first')
            }
          >
            <ScanLine size={17} />
            <span>{tr('波形剪辑', 'Waveform cut')}</span>
          </button>
          <div
            className="mode"
            title={tr('对比原始音频和剪辑后的效果', 'Compare your edit with the original')}
          >
            <button aria-pressed={!original} onClick={() => original && swap()}>
              <Scissors size={15} />
              {tr('剪辑版', 'Edited')}
            </button>
            <button aria-pressed={original} onClick={() => !original && swap()}>
              <AudioLines size={15} />
              {tr('原音', 'Original')}
            </button>
          </div>
          <div className="zoom">
            <button
              className="icon"
              title={tr('缩小波形', 'Zoom out')}
              aria-label={tr('缩小波形', 'Zoom out')}
              onClick={() => zoomTo(zoom - 1)}
              disabled={zoom <= 1}
            >
              <ZoomOut />
            </button>
            <input
              type="range"
              min="1"
              max={MAX_TIMELINE_ZOOM}
              step=".5"
              value={zoom}
              aria-label={tr('缩放波形', 'Waveform zoom')}
              style={slider(zoom, 1, MAX_TIMELINE_ZOOM)}
              onChange={(e) => zoomTo(+e.target.value)}
            />
            <button
              className="icon"
              title={tr('放大波形', 'Zoom in')}
              aria-label={tr('放大波形', 'Zoom in')}
              onClick={() => zoomTo(zoom + 1)}
              disabled={zoom >= MAX_TIMELINE_ZOOM}
            >
              <ZoomIn />
            </button>
            <button
              className="icon"
              title={tr('适应窗口', 'Fit to view')}
              aria-label={tr('适应窗口', 'Fit to view')}
              onClick={() => zoomTo(1)}
            >
              <Maximize size={17} />
            </button>
          </div>
        </div>
      </div>
      {buffer.peaksReady?.() === false && !suspendPeaks && (
        <span className="wave-loading" role="status">
          {tr('正在生成波形…', 'Building waveform…')}
        </span>
      )}
      <div
        className="wave-scroll"
        ref={scroll}
        onScroll={(e) => {
          if (needsViewportRedraw(renderedViewport.current, e.currentTarget.scrollLeft, w, width)) {
            scheduleDrawRef.current?.()
          }
        }}
      >
        <div
          className="wave wave-track"
          style={{ width: w > 1 ? width : zoom * 100 + '%' }}
          tabIndex={0}
          role="slider"
          aria-label={tr('原音时间轴', 'Source timeline')}
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={p.source}
          onPointerDown={(e) => {
            if (e.button === 0) {
              e.currentTarget.setPointerCapture(e.pointerId)
              seek(e)
            }
          }}
          onPointerMove={(e) => {
            updateHoverTip(e)
            if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e)
          }}
          onPointerLeave={hideHoverTip}
          onPointerCancel={hideHoverTip}
        >
          <canvas ref={canvas} />
          {hasPinButtons &&
            chapterItems!.map((item) => {
              const pinX =
                duration > 0
                  ? Math.min(Math.max(2, width - 16), Math.max(2, (item.source / duration) * width))
                  : 2
              const summary = `${fmt(item.time)} · ${item.title}`
              return (
                <button
                  key={item.index}
                  type="button"
                  className="chapter-pin"
                  style={{ transform: `translate3d(${pinX}px, 0, 0)` }}
                  title={summary}
                  aria-label={tr('跳转到章节 ', 'Jump to chapter ') + summary}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    setAuditioning(false)
                    if (onChapterClick) onChapterClick(item.index, item.source)
                    else p.seek(item.source)
                  }}
                >
                  <span>{item.title}</span>
                </button>
              )
            })}
          <span ref={hoverTip} className="wave-hover-time" aria-hidden="true" />
          {selection && (
            <div
              className="wave-sel"
              style={{
                left: (selection.start / duration) * 100 + '%',
                width: ((selection.end - selection.start) / duration) * 100 + '%',
              }}
            />
          )}
          <div className="head" style={{ transform: `translate3d(${clampedHead}px, 0, 0)` }} />
        </div>
      </div>
    </footer>
  )
}
