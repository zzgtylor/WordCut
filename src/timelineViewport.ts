export const MAX_TIMELINE_ZOOM = 25
const MAX_CANVAS_DEVICE_WIDTH = 16384

export interface WaveViewport {
  left: number
  width: number
  right: number
  scale: number
}

export function clampCanvasScale(windowWidth: number, dpr = 1): number {
  const safeWidth = Math.max(1, windowWidth)
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  return Math.min(2, safeDpr, MAX_CANVAS_DEVICE_WIDTH / safeWidth)
}

export function computeWaveViewport(
  totalWidth: number,
  viewportWidth: number,
  scrollLeft: number,
  overscan = 240,
  dpr = 1,
): WaveViewport {
  const total = Math.max(1, Math.round(Number.isFinite(totalWidth) ? totalWidth : 1))
  const view = Math.max(1, Math.round(Number.isFinite(viewportWidth) ? viewportWidth : 1))
  const maxScroll = Math.max(0, total - view)
  const clampedScroll = Math.max(0, Math.min(maxScroll, Number.isFinite(scrollLeft) ? scrollLeft : 0))
  const pad = Math.max(0, Number.isFinite(overscan) ? overscan : 240)
  const left = Math.max(0, Math.floor(clampedScroll - pad))
  const right = Math.min(total, Math.ceil(clampedScroll + view + pad))
  const width = Math.max(1, right - left)
  return {
    left,
    width,
    right,
    scale: clampCanvasScale(width, dpr),
  }
}

export function needsViewportRedraw(
  rendered: { left: number; right: number } | null,
  scrollLeft: number,
  viewportWidth: number,
  totalWidth: number,
  safetyMargin = 96,
): boolean {
  if (!rendered) return true
  const total = Math.max(1, Math.round(Number.isFinite(totalWidth) ? totalWidth : 1))
  const view = Math.max(1, Math.round(Number.isFinite(viewportWidth) ? viewportWidth : 1))
  const maxScroll = Math.max(0, total - view)
  const s = Math.max(0, Math.min(maxScroll, Number.isFinite(scrollLeft) ? scrollLeft : 0))
  const viewRight = s + view
  if (s < rendered.left || viewRight > rendered.right) return true
  if (rendered.left > 0 && s - rendered.left < safetyMargin) return true
  if (rendered.right < total && rendered.right - viewRight < safetyMargin) return true
  return false
}

export function visibleBarRange(
  totalWidth: number,
  step: number,
  viewLeft: number,
  viewRight: number,
  barWidth = 2.35,
): { count: number; first: number; last: number } {
  const total = Math.max(1, Number.isFinite(totalWidth) ? totalWidth : 1)
  const s = Number.isFinite(step) && step > 0 ? step : 3.6
  const count = Math.ceil(total / s)
  if (!(viewRight >= viewLeft) || viewRight < 1) return { count, first: 0, last: 0 }
  const first = Math.max(0, Math.min(count, Math.ceil((viewLeft - 1 - barWidth) / s)))
  const last = Math.max(first, Math.min(count, Math.floor((viewRight - 1) / s) + 1))
  return { count, first, last }
}
