import { linesForCaption } from './captionWrap'
export { linesForCaption } from './captionWrap'
import { lastBefore } from './edl'
import type { Cue } from './exports'

export type CaptionStyle = {
  size: 'small' | 'medium' | 'large'
  position: 'top' | 'middle' | 'bottom'
  theme: 'ink' | 'outline' | 'gold'
  names: boolean
  /** Leave room for the buttons of short-video apps. */
  safe?: boolean
}
export const defaultStyle: CaptionStyle = { size: 'medium', position: 'bottom', theme: 'ink', names: false }

type Look = Pick<CaptionStyle, 'size' | 'position' | 'theme'>
export const captionTemplates: { id: string; style: Look }[] = [
  { id: 'subtitle', style: { size: 'medium', position: 'bottom', theme: 'ink' } },
  { id: 'interview', style: { size: 'small', position: 'bottom', theme: 'outline' } },
  { id: 'short', style: { size: 'large', position: 'middle', theme: 'outline' } },
  { id: 'highlight', style: { size: 'large', position: 'bottom', theme: 'gold' } },
]
export function templateOf(style: CaptionStyle) {
  return captionTemplates.find(({ style: look }) =>
    (Object.keys(look) as (keyof Look)[]).every((key) => look[key] === style[key]),
  )?.id
}

/** Short-video apps put the title, the account and the buttons over the lower
 * fifth and the right edge. Centered captions keep the same distance on both sides. */
export function captionArea(w: number, h: number, { safe }: CaptionStyle) {
  return safe
    ? { top: h * 0.12, bottom: h * 0.79, width: w * 0.74 }
    : { top: h * 0.08, bottom: h * 0.92, width: w * 0.9 }
}
export type BurnIn = { style: CaptionStyle; rows: Cue[] }

const ends = new WeakMap<Cue[], number[]>()
/** An interjection can finish before the underlying speaker does. */
export function activeCaptionRows(rows: Cue[], ms: number) {
  let max = ends.get(rows)
  if (!max) {
    let peak = 0
    max = rows.map((r) => (peak = Math.max(peak, r.end)))
    ends.set(rows, max)
  }
  const list: Cue[] = []
  for (let i = lastBefore(rows, (r) => r.start <= ms); i >= 0 && max[i] > ms; i--) {
    const c = rows[i]
    if (c.end > ms) list.push(c)
  }
  return list.reverse()
}

export function activeCues(rows: Cue[], ms: number, names: boolean) {
  return activeCaptionRows(rows, ms)
    .map((c) => (names && c.speaker ? '[' + c.speaker + '] ' : '') + c.text)
    .join('\n')
}
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** Same layout engine for the export preview and the encoded frame. */
export function paintCaption(ctx: Context, text: string, style: CaptionStyle) {
  if (!text) return
  const { width: w, height: h } = ctx.canvas
  const area = captionArea(w, h, style)
  ctx.save()
  const scale = { small: 0.042, medium: 0.058, large: 0.077 }[style.size]
  let size = Math.max(7, Math.round(Math.min(w, h) * scale))
  const measure = (s: string) => ctx.measureText(s).width
  let lines: string[] = []
  do {
    ctx.font = '700 ' + size + 'px system-ui, "PingFang SC", sans-serif'
    lines = linesForCaption(text, area.width, measure)
    if (lines.length * size * 1.35 < (area.bottom - area.top) * 0.952 || size <= 5) break
    size = Math.max(5, Math.floor(size * 0.88))
  } while (true)
  const row = size * 1.34
  const total = lines.length * row
  const y =
    style.position === 'top'
      ? area.top
      : style.position === 'middle'
        ? (area.top + area.bottom - total) * 0.5
        : area.bottom - total
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  lines.forEach((line, i) => {
    const cy = y + (i + 0.5) * row
    if (style.theme === 'ink') {
      const width = measure(line) + size * 0.8
      ctx.fillStyle = 'rgba(10,11,20,.8)'
      ctx.fillRect((w - width) * 0.5, cy - row * 0.5, width, row + 0.25)
    } else {
      ctx.lineWidth = Math.max(1.5, size * 0.13)
      ctx.strokeStyle = '#100d19'
      ctx.strokeText(line, w * 0.5, cy)
    }
    ctx.fillStyle = style.theme === 'gold' ? '#ffde59' : 'white'
    ctx.fillText(line, w * 0.5, cy)
  })
  ctx.restore()
}
