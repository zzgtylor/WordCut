import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hdrCodec } from '../src/hdr'
import { captionLayer, drawLayer, toEightBits, toTenBits } from '../src/hdrPicture'

const color = (transfer: string, fullRange = false) =>
  ({ primaries: 'bt2020', transfer, matrix: 'bt2020-ncl', fullRange }) as unknown as VideoColorSpaceInit
const pixels = (w: number, h: number, at: (x: number, y: number) => number[]) =>
  Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => at((i >> 2) % w, Math.floor((i >> 2) / w))[i & 3])
const frame = (w: number, h: number, y: number) => new Uint16Array(w * h * 1.5).fill(y).fill(512, w * h)

test('HEVC levels follow picture size, frame rate and bit rate', () => {
  assert.equal(hdrCodec('hevc', 1920, 1080, 30, 8e6), 'hvc1.1.6.L120.B0')
  assert.equal(hdrCodec('hevc', 1080, 1920, 60, 16e6), 'hvc1.1.6.L123.B0')
  assert.equal(hdrCodec('hevc', 1920, 1080, 30, 15e6), 'hvc1.1.6.L123.B0')
  assert.equal(hdrCodec('hevc', 3840, 2160, 60, 40e6), 'hvc1.1.6.L153.B0')
  assert.equal(hdrCodec('hevc', 3840, 2160, 60, 50e6), 'hvc1.1.6.L156.B0')
})

test('a white caption has the standard brightness of text in HDR video', () => {
  for (const [transfer, white] of [
    ['hlg', 0.75],
    ['pq', 0.58],
  ] as const) {
    const layer = captionLayer(
      pixels(4, 4, () => [255, 255, 255, 255]),
      4,
      4,
      color(transfer),
    )!
    const data = frame(4, 4, 100)
    drawLayer(data, 4, 4, layer)
    assert.ok(Math.abs(data[5] - (64 + 876 * white)) < 5, transfer + ' ' + data[5])
    assert.deepEqual([data[16], data[20]], [512, 512])
  }
  const full = captionLayer(
    pixels(4, 4, () => [255, 255, 255, 255]),
    4,
    4,
    color('hlg', true),
  )!
  const data = frame(4, 4, 0)
  drawLayer(data, 4, 4, full)
  assert.ok(Math.abs(data[0] - 1023 * 0.75) < 5, String(data[0]))
})

test('a caption covers only its own pixels and keeps its edges and color', () => {
  assert.equal(
    captionLayer(
      pixels(4, 4, () => [0, 0, 0, 0]),
      4,
      4,
      color('hlg'),
    ),
    undefined,
  )
  const layer = captionLayer(
    pixels(4, 4, (x, y) => (y < 2 ? [0, 0, 0, 0] : [255, 222, 89, x < 2 ? 255 : 128])),
    4,
    4,
    color('hlg'),
  )!
  const data = frame(4, 4, 300)
  drawLayer(data, 4, 4, layer)
  assert.deepEqual([...data.slice(0, 8)], new Array(8).fill(300))
  assert.ok(data[8] > 650)
  assert.ok(Math.abs(data[10] - (300 + data[8]) / 2) < 3, 'half covered')
  // Yellow has little blue and more red.
  const [cb, cr] = [data.slice(16, 20), data.slice(20, 24)]
  assert.deepEqual([...cb.slice(0, 2), ...cr.slice(0, 2)], [512, 512, 512, 512])
  assert.ok(cb[2] < 440 && cr[2] > 512 && cb[3] > cb[2] && cb[3] < 512)
})

test('eight bits keep the average brightness of a smooth area', () => {
  for (const value of [400, 401, 402, 403, 1023]) {
    const data = toEightBits(frame(4, 4, value), 4, 4)
    const mean = data.slice(0, 16).reduce((a, b) => a + b, 0) / 16
    assert.equal(mean, Math.min(255, value / 4))
    assert.deepEqual([...data.slice(16)], new Array(8).fill(128))
  }
})

test('an eight-bit picture survives the way to ten bits and back', () => {
  const picture = Uint8Array.from({ length: 24 * 16 }, (_, i) => i % 256)
  const wide = toTenBits(picture)
  assert.deepEqual([wide[16], wide[235]], [64, 940])
  assert.deepEqual(toEightBits(wide, 16, 16), picture)
})
