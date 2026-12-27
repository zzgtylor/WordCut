import { useState, useEffect, useRef, type CSSProperties, type PointerEvent } from 'react'
import {
  Play,
  Pause,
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

import type { AudioSource } from './source'
import { tr } from './i18n'

export function slider(value: number, min: number, max: number) {
  return { '--fill': ((value - min) * 100) / (max - min) + '%' } as CSSProperties
}

interface Props {
  chapters?: number[]
  buffer: AudioSource
  suspendPeaks?: boolean
  edited: Plan
  original: boolean
  swap: () => void
  waveCut?: () => void
  p: Player
  selection?: { start: number; end: number }
}
export function Timeline({
  chapters,
  buffer,
  suspendPeaks,
  edited,
  original,
  swap,
  p,
  selection,
  waveCut,
}: Props) {
  const [zoom, setZoom] = useState(1)
  const [rateMenu, setRateMenu] = useState(false)
  const [mutedValue, setMutedValue] = useState(0.85)
  const canvas = useRef<HTMLCanvasElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(1)
  const duration = buffer.duration
  const peaks = buffer.peaks
  const width = Math.round(w * zoom)
  const x = (p.source / duration) * width
  const time = original ? p.source : editedAt(edited, p.source)
  const len = original ? duration : edited.total
  const zoomTo = (z: number) => {
    const newZoom = Math.min(10, Math.max(1, z))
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
  useEffect(() => {
    const c = canvas.current!
    const draw = () => {
      const scale = Math.min(2, devicePixelRatio || 1, 30000 / width)
      const h = c.clientHeight
      if (!h || width < 2) return
      c.width = Math.floor(width * scale)
      c.height = Math.round(h * scale)
      const ctx = c.getContext('2d')!
      ctx.scale(scale, scale)
      const top = 27,
        bh = h - top
      const px = width / duration
      const dist =
        [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200].find(
          (t) => t * px >= 76,
        ) || 14400
      ctx.font = '12px ui-monospace, "SFMono-Regular", Consolas, monospace'
      ctx.fillStyle = '#f0eefe'
      ctx.beginPath()
      ctx.roundRect(0, top, width, bh, 7)
      ctx.fill()
      for (let i = 0; (i * dist) / 5 < duration; i++) {
        const x = ((i * dist) / 5) * px
        ctx.fillStyle = '#c9c9d6'
        ctx.fillRect(Math.round(x), top - (i % 5 ? 5 : 8), 1, i % 5 ? 5 : 8)
        if (i % 5 === 0 && x < width - 38) {
          ctx.fillStyle = '#78788a'
          ctx.fillText(fmt((i * dist) / 5, dist < 1), x === 0 ? 12 : x - (dist < 1 ? 24 : 18), 12)
        }
      }
      ctx.save()
      ctx.clip()
      for (const r of cut) {
        const left = r.start * px,
          right = r.end * px
        ctx.fillStyle = '#eaeaef'
        ctx.fillRect(left, top, right - left, bh)
        ctx.strokeStyle = '#d2d2dd'
        ctx.save()
        ctx.beginPath()
        ctx.rect(left, top, right - left, bh)
        ctx.clip()
        for (let i = left - bh; i < right; i += 6) {
          ctx.beginPath()
          ctx.moveTo(i, h)
          ctx.lineTo(i + bh, top)
          ctx.stroke()
        }
        ctx.restore()
      }
      let ci = 0
      const step = 3.6
      const count = Math.ceil(width / step)
      const density = peaks.length / count
      for (let i = 0; i < count; i++) {
        const x = i * step + 1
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
        while (ci < cut.length && x >= cut[ci].end * px) ci++
        ctx.fillStyle = ci < cut.length && x >= cut[ci].start * px ? '#bcbac7' : '#7b67de'
        ctx.beginPath()
        ctx.roundRect(x, top + bh * 0.5 - bar * 0.5, 2.35, bar, 1.175)
        ctx.fill()
      }
      ctx.restore()
      // The waveform uses source time. Chapter exports use edited time.
      if (chapters?.length) {
        ctx.fillStyle = '#068378'
        for (const stamp of chapters) {
          const x = Math.round(stamp * px)
          ctx.fillRect(x, top - 6, 1.5, bh + 6)
          ctx.beginPath()
          ctx.moveTo(x, top - 7)
          ctx.lineTo(x + 9, top - 7)
          ctx.lineTo(x + 6, top - 4)
          ctx.lineTo(x + 9, top)
          ctx.lineTo(x, top)
          ctx.fill()
        }
      }
    }
    const r = new ResizeObserver(draw)
    r.observe(c)
    draw()
    // Keep the existing waveform visible while the export owns decoding.
    const off = suspendPeaks ? undefined : buffer.onPeaks?.(draw)
    return () => {
      off?.()
      r.disconnect()
    }
  }, [width, peaks, edited, original, buffer, suspendPeaks, chapters])
  const seek = (e: PointerEvent<HTMLDivElement>) =>
    p.seek(((e.clientX - e.currentTarget.getBoundingClientRect().left) / width) * duration)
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
              onClick={p.toggle}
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
          <div className="time">
            <strong>{fmt(time, true)}</strong>
            <span>/</span>
            {fmt(len, true)}
          </div>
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
              max="10"
              step=".5"
              value={zoom}
              aria-label={tr('缩放波形', 'Waveform zoom')}
              style={slider(zoom, 1, 10)}
              onChange={(e) => zoomTo(+e.target.value)}
            />
            <button
              className="icon"
              title={tr('放大波形', 'Zoom in')}
              aria-label={tr('放大波形', 'Zoom in')}
              onClick={() => zoomTo(zoom + 1)}
              disabled={zoom >= 10}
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
      <div className="wave-scroll" ref={scroll}>
        <div
          className="wave"
          style={{ width: zoom * 100 + '%' }}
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
            if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e)
          }}
        >
          <canvas ref={canvas} />
          {selection && (
            <div
              className="wave-sel"
              style={{
                left: (selection.start / duration) * 100 + '%',
                width: ((selection.end - selection.start) / duration) * 100 + '%',
              }}
            />
          )}
          <div className="head" style={{ left: Math.min(width - 5, Math.max(5, x)) }} />
        </div>
      </div>
    </footer>
  )
}
