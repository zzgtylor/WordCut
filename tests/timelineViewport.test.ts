import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  MAX_TIMELINE_ZOOM,
  clampCanvasScale,
  computeWaveViewport,
  needsViewportRedraw,
  visibleBarRange,
} from '../src/timelineViewport'
import { Timeline } from '../src/Timeline'
import { buildPlan, tokenize } from '../src/edl'
import { withLanguage } from '../src/i18n'

test('MAX_TIMELINE_ZOOM enables 25x word-level zoom and computeWaveViewport clamps boundaries and HiDPI scale', () => {
  assert.equal(MAX_TIMELINE_ZOOM, 25)

  const unzoomed = computeWaveViewport(1200, 1200, 0, 240, 2)
  assert.equal(unzoomed.left, 0)
  assert.equal(unzoomed.right, 1200)
  assert.equal(unzoomed.width, 1200)
  assert.equal(unzoomed.scale, 2)

  const atLeftEdge = computeWaveViewport(30000, 1200, -50, 240, 2)
  assert.equal(atLeftEdge.left, 0)
  assert.equal(atLeftEdge.right, 1440)
  assert.equal(atLeftEdge.width, 1440)

  const atRightEdge = computeWaveViewport(30000, 1200, 28800, 240, 2)
  assert.equal(atRightEdge.left, 28560)
  assert.equal(atRightEdge.right, 30000)
  assert.equal(atRightEdge.width, 1440)

  const pastRightEdge = computeWaveViewport(30000, 1200, 99999, 240, 2)
  assert.equal(pastRightEdge.left, 28560)
  assert.equal(pastRightEdge.right, 30000)

  const degenerate = computeWaveViewport(0, 0, Number.NaN)
  assert.equal(degenerate.left, 0)
  assert.equal(degenerate.width, 1)
  assert.equal(degenerate.right, 1)
  assert.ok(degenerate.scale > 0)

  const hugeScale = clampCanvasScale(12000, 2)
  assert.ok(Math.floor(12000 * hugeScale) <= 16384)
})

test('visibleBarRange achieves 85%-95% bar reduction at 10x and 25x zoom with exact bar intersection bounds', () => {
  const viewportWidth = 1200
  const step = 3.6
  const barWidth = 2.35

  // 10x zoom: 12,000 px track, scrolled into middle
  const vp10 = computeWaveViewport(viewportWidth * 10, viewportWidth, 4000, 240)
  const bars10 = visibleBarRange(viewportWidth * 10, step, vp10.left, vp10.right, barWidth)
  const drawn10 = bars10.last - bars10.first
  const reduction10 = 1 - drawn10 / bars10.count
  assert.ok(
    reduction10 >= 0.85 && reduction10 <= 0.9,
    `expected 85%-90% reduction at 10x, got ${(reduction10 * 100).toFixed(1)}%`,
  )

  // 25x zoom: 30,000 px track, scrolled into middle
  const vp25 = computeWaveViewport(viewportWidth * 25, viewportWidth, 10000, 240)
  const bars25 = visibleBarRange(viewportWidth * 25, step, vp25.left, vp25.right, barWidth)
  const drawn25 = bars25.last - bars25.first
  const reduction25 = 1 - drawn25 / bars25.count
  assert.ok(
    reduction25 >= 0.93 && reduction25 <= 0.96,
    `expected 93%-96% reduction at 25x, got ${(reduction25 * 100).toFixed(1)}%`,
  )

  // Exact intersection invariants at both edges of [first, last)
  for (let i = bars25.first; i < bars25.last; i++) {
    const barStart = i * step + 1
    const barEnd = barStart + barWidth
    assert.ok(barEnd >= vp25.left && barStart <= vp25.right, `bar ${i} should intersect viewport`)
  }
  assert.ok(bars25.first > 0)
  assert.ok((bars25.first - 1) * step + 1 + barWidth < vp25.left)
  assert.ok(bars25.last < bars25.count)
  assert.ok(bars25.last * step + 1 > vp25.right)
})

test('needsViewportRedraw provides overscan hysteresis without false triggers at clamped track edges', () => {
  const total = 30000
  const view = 1200
  const mid = computeWaveViewport(total, view, 10000, 240)

  assert.equal(needsViewportRedraw(null, 10000, view, total, 96), true)
  assert.equal(needsViewportRedraw(mid, 10000, view, total, 96), false)
  // Small +/- 120px scrolls stay well inside the 240px overscan buffer (120px margin >= 96px).
  assert.equal(needsViewportRedraw(mid, 10120, view, total, 96), false)
  assert.equal(needsViewportRedraw(mid, 9880, view, total, 96), false)
  // Scrolling +150px brings right edge within 90px (< 96px safetyMargin) -> triggers redraw.
  assert.equal(needsViewportRedraw(mid, 10150, view, total, 96), true)
  assert.equal(needsViewportRedraw(mid, 9850, view, total, 96), true)

  // At scrollLeft = 0, rendered.left === 0 must not falsely trigger left-margin redraws.
  const leftEdge = computeWaveViewport(total, view, 0, 240)
  assert.equal(needsViewportRedraw(leftEdge, 0, view, total, 96), false)
  assert.equal(needsViewportRedraw(leftEdge, 40, view, total, 96), false)

  // At max scrollLeft = 28800, rendered.right === total must not falsely trigger right-margin redraws.
  const rightEdge = computeWaveViewport(total, view, 28800, 240)
  assert.equal(needsViewportRedraw(rightEdge, 28800, view, total, 96), false)
  assert.equal(needsViewportRedraw(rightEdge, 28760, view, total, 96), false)
})

test('Timeline renders 25x max zoom control and culled canvas container', () => {
  const tokens = tokenize([{ start: 0, end: 1, text: 'Hello', speaker: 'Host' }], 4)
  const plan = buildPlan(tokens, 4)
  const noop = () => {}
  const html = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(Timeline, {
        buffer: {
          duration: 4,
          length: 64000,
          sampleRate: 16000,
          numberOfChannels: 1,
          peaks: new Float32Array(32),
          peaksReady: () => false,
          read: async () => [],
        },
        edited: plan,
        original: false,
        swap: noop,
        navigate: noop,
        p: {
          playing: false,
          source: 0.5,
          pause: noop,
          seek: noop,
          play: noop,
          volume: 0.85,
          setVolume: noop,
          rate: 1,
          toggle: noop,
          jump: noop,
          changeRate: noop,
          changePlan: noop,
        },
      }),
    ),
  )
  assert.match(html, /Building waveform/)
  assert.match(html, /aria-label="Waveform zoom"/)
  assert.match(html, /max="25"/)
})
