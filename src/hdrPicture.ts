/** Draws captions on ten-bit HDR frames. A canvas would reduce them to SDR, so
 * the caption is painted once on a canvas and then mixed into each frame here.
 * Frames are I420P10: all of the brightness, then two quarter-size color planes. */
type Layer = {
  /** The rows of the picture with any caption, both even. */
  top: number
  bottom: number
  y: Uint16Array
  alpha: Uint8ClampedArray
  cb: Float32Array
  cr: Float32Array
  /** How much of each two by two block is covered, from 0 to 1. */
  cover: Float32Array
}

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
/** The brightness of white text in HDR video, in cd/m² (ITU-R BT.2408). */
const WHITE = 203

/** One sRGB color as BT.2020 brightness and color differences, from 0 to 1. */
function convert(red: number, green: number, blue: number, pq: boolean) {
  const [r, g, b] = [red, green, blue].map((v) => linear(v / 255))
  // BT.709 to BT.2020 primaries (ITU-R BT.2087).
  const wide = [
    0.6274 * r + 0.3293 * g + 0.0433 * b,
    0.0691 * r + 0.9195 * g + 0.0114 * b,
    0.0164 * r + 0.088 * g + 0.8956 * b,
  ]
  const light = 0.2627 * wide[0] + 0.678 * wide[1] + 0.0593 * wide[2]
  const signal = wide.map((v) => {
    if (pq) {
      const p = ((v * WHITE) / 10000) ** 0.1593017578125
      return ((0.8359375 + 18.8515625 * p) / (1 + 18.6875 * p)) ** 78.84375
    }
    // HLG describes the scene. Undo the brightening of a 1000 cd/m² screen first.
    const peak = WHITE / 1000
    const scene = light > 0 ? v * peak * (light * peak) ** (1 / 1.2 - 1) : 0
    return scene <= 1 / 12
      ? Math.sqrt(3 * scene)
      : 0.17883277 * Math.log(12 * scene - 0.28466892) + 0.55991073
  })
  const y = 0.2627 * signal[0] + 0.678 * signal[1] + 0.0593 * signal[2]
  return [y, (signal[2] - y) / 1.8814, (signal[0] - y) / 1.4746]
}

/** Prepare a painted caption for frames of these colors. Width and height are even. */
export function captionLayer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  { transfer, fullRange }: VideoColorSpaceInit,
): Layer | undefined {
  let top = height
  let bottom = 0
  for (let i = 3; i < rgba.length; i += 4)
    if (rgba[i]) {
      const row = Math.floor((i >> 2) / width)
      top = Math.min(top, row & ~1)
      bottom = (row & ~1) + 2
    }
  if (!bottom) return
  const pq = (transfer as string) === 'pq'
  const known = new Map<number, number[]>()
  const [base, range, chroma] = fullRange ? [0, 1023, 1023] : [64, 876, 896]
  const rows = bottom - top
  const half = width / 2
  const layer: Layer = {
    top,
    bottom,
    y: new Uint16Array(width * rows),
    alpha: new Uint8ClampedArray(width * rows),
    cb: new Float32Array((half * rows) / 2),
    cr: new Float32Array((half * rows) / 2),
    cover: new Float32Array((half * rows) / 2),
  }
  for (let i = 0; i < width * rows; i++) {
    const at = (top * width + i) * 4
    const alpha = rgba[at + 3]
    if (!alpha) continue
    const key = (rgba[at] << 16) | (rgba[at + 1] << 8) | rgba[at + 2]
    let color = known.get(key)
    if (!color) known.set(key, (color = convert(rgba[at], rgba[at + 1], rgba[at + 2], pq)))
    layer.alpha[i] = alpha
    layer.y[i] = Math.round(base + range * color[0])
    const block = (Math.floor(i / width) >> 1) * half + ((i % width) >> 1)
    const share = alpha / 1020
    layer.cover[block] += share
    layer.cb[block] += share * (512 + chroma * color[1])
    layer.cr[block] += share * (512 + chroma * color[2])
  }
  return layer
}

/** Mix the caption into one frame. */
export function drawLayer(frame: Uint16Array, width: number, height: number, layer: Layer) {
  const start = layer.top * width
  for (let i = 0; i < layer.y.length; i++) {
    const alpha = layer.alpha[i] / 255
    if (alpha) frame[start + i] = Math.round(frame[start + i] * (1 - alpha) + layer.y[i] * alpha)
  }
  const blue = width * height + start / 4
  const red = blue + (width * height) / 4
  for (let i = 0; i < layer.cover.length; i++) {
    const rest = 1 - layer.cover[i]
    if (rest === 1) continue
    frame[blue + i] = Math.round(frame[blue + i] * rest + layer.cb[i])
    frame[red + i] = Math.round(frame[red + i] * rest + layer.cr[i])
  }
}

/** The same picture in ten bits, for sources that store HDR in eight. */
export const toTenBits = (frame: Uint8Array) => Uint16Array.from(frame, (v) => v << 2)

const PATTERN = [0, 2, 3, 1]
/** Drop two bits. A fine pattern stands in for the lost steps, so that a clear
 * sky does not break into bands. */
export function toEightBits(frame: Uint16Array, width: number, height: number) {
  const out = new Uint8Array(frame.length)
  const size = width * height
  for (const [from, w, h] of [
    [0, width, height],
    [size, width / 2, height / 2],
    [size * 1.25, width / 2, height / 2],
  ])
    for (let row = 0, i = from; row < h; row++)
      for (let x = 0; x < w; x++, i++)
        out[i] = Math.min(255, (frame[i] + PATTERN[(row & 1) * 2 + (x & 1)]) >> 2)
  return out
}
