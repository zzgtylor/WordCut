import assert from 'node:assert/strict'
import test from 'node:test'
import { captionArea, captionTemplates, defaultStyle, templateOf } from '../src/captionStyle'
import { coverBox, cropAxis, framedVideo, wholePicture } from '../src/framing'
import { movieOptions } from '../src/videoCheck'
import { videoSettings } from '../src/videoSettings'

const landscape = { width: 1920, height: 1080, fps: 30 }

test('every shape has the size that the platforms expect, whatever the recording is', () => {
  for (const video of [
    landscape,
    { width: 3840, height: 2160, fps: 25 },
    { width: 640, height: 360, fps: 30 },
  ]) {
    const size = (shape: '9:16' | '4:5' | '1:1' | '16:9', resolution: 1080 | 720 | 480 = 1080) => {
      const s = videoSettings(framedVideo(video, { shape, focus: 0.5 }), resolution)
      return [s.width, s.height]
    }
    assert.deepEqual(size('9:16'), [1080, 1920])
    assert.deepEqual(size('9:16', 720), [720, 1280])
    assert.deepEqual(size('4:5'), [1080, 1350])
    assert.deepEqual(size('1:1'), [1080, 1080])
    assert.deepEqual(size('16:9'), [1920, 1080])
    assert.equal(framedVideo(video, { shape: '9:16', focus: 0 }).fps, video.fps)
  }
  assert.equal(framedVideo(landscape, wholePicture), landscape)
  // The list of sizes has no second copy of the largest one.
  const rows = movieOptions(framedVideo(landscape, { shape: '9:16', focus: 0.5 }), 60)
  assert.deepEqual(
    rows.map((r) => r.width),
    [1080, 720, 480, 360],
  )
})

test('the picture fills the frame without distortion, and the focus chooses the part', () => {
  const frame = { width: 1080, height: 1920 }
  const middle = coverBox(landscape, frame, 0.5)
  assert.equal(middle.height, 1920)
  assert.ok(Math.abs(middle.width / middle.height - 16 / 9) < 1e-9)
  assert.ok(Math.abs(middle.x + middle.width / 2 - 540) < 1e-9)
  assert.equal(coverBox(landscape, frame, 0).x, 0)
  const right = coverBox(landscape, frame, 1)
  assert.ok(Math.abs(right.x + right.width - 1080) < 1e-9)
  // Upright phone footage in a landscape frame moves up and down.
  const upright = { width: 1080, height: 1920 }
  const wide = { width: 1920, height: 1080 }
  assert.equal(coverBox(upright, wide, 0).y, 0)
  const bottom = coverBox(upright, wide, 1)
  assert.equal(bottom.width, 1920)
  assert.ok(Math.abs(bottom.y + bottom.height - 1080) < 1e-9)
  assert.equal(cropAxis(landscape, '9:16'), 'x')
  assert.equal(cropAxis(upright, '16:9'), 'y')
  assert.equal(cropAxis(landscape, '16:9'), undefined)
  assert.equal(cropAxis(landscape, 'source'), undefined)
  // Values from a saved or edited state never leave a gap.
  for (const focus of [-3, 9, NaN]) {
    const box = coverBox(landscape, frame, focus)
    assert.ok(box.x <= 0 && box.x + box.width >= 1080 - 1e-9, String(focus))
  }
})

test('captions stay clear of the buttons that short-video apps put over the picture', () => {
  const plain = captionArea(1080, 1920, defaultStyle)
  const safe = captionArea(1080, 1920, { ...defaultStyle, safe: true })
  assert.ok(plain.bottom > 0.9 * 1920)
  // The lower fifth and the right edge belong to the app.
  assert.ok(safe.bottom <= 0.8 * 1920)
  assert.ok(safe.top >= 0.1 * 1920)
  assert.ok(safe.width <= 0.78 * 1080)
  assert.ok(safe.width >= 0.6 * 1080)
})

test('a template sets the whole look, and a changed detail is no longer that template', () => {
  assert.ok(captionTemplates.length >= 4)
  assert.equal(new Set(captionTemplates.map((t) => t.id)).size, captionTemplates.length)
  for (const { id, style } of captionTemplates) assert.equal(templateOf({ ...defaultStyle, ...style }), id)
  const [first] = captionTemplates
  const other = first.style.size === 'small' ? 'large' : 'small'
  assert.equal(templateOf({ ...defaultStyle, ...first.style, size: other }), undefined)
  // Names and the safe area are separate choices.
  assert.equal(templateOf({ ...defaultStyle, ...first.style, names: true, safe: true }), first.id)
})
