import assert from 'node:assert/strict'
import { test } from 'node:test'
import { correctAvcRange } from '../src/avcRange'

// avcC records from 128x96 synthetic black/white frames in Safari. The
// decoded canvas bars measure 16/234, limited YUV 16/235 and full YUV 0/255.
const baseline = '0142001fffe1000a2742001fab4186f043a001000428ce3c80'
const high = '01640014ffe1000b27640014ac56830de0874001000428ee3cb0fdf8f800'
const fullBaseline = '0142001fffe1000f2742001fab4186f043cdc08080808001000428ce3c80'
const fullHigh = '01640014ffe1000f27640014ac56830de0879b8101010101000428ee3cb0fdf8f800'
function config(hex = baseline): VideoDecoderConfig {
  return {
    codec: 'avc1.' + hex.slice(2, 8),
    description: Uint8Array.from(Buffer.from(hex, 'hex')),
    colorSpace: { primaries: 'bt709', matrix: 'bt709', transfer: 'iec61966-2-1', fullRange: true },
  }
}

test('Apple canvas video flags limited samples correctly without changing the bitstream', () => {
  for (const hex of [
    baseline,
    high,
    '0142001fffe1000a2742001fab402802dc8001000428ce3c80',
    '0142001fffe1000a2742001fab405a050c8001000428ce3c80',
  ]) {
    const c = config(hex)
    const before = structuredClone(c)
    correctAvcRange(c, true)
    assert.deepEqual(c, { ...before, colorSpace: { ...before.colorSpace, fullRange: false } })
    correctAvcRange(c, true)
    assert.equal(c.colorSpace?.fullRange, false)
  }
  const bytes = Uint8Array.from(Buffer.from(baseline, 'hex'))
  const c = config()
  c.description = bytes.buffer
  correctAvcRange(c, true)
  assert.equal(c.colorSpace?.fullRange, false)
})

test('explicit full range, other encoders, and unrecognized records remain untouched', () => {
  correctAvcRange(undefined, true)
  const sample = config()
  correctAvcRange(sample, false)
  assert.deepEqual(sample, config())
  for (const c of [
    config(fullBaseline),
    config(fullHigh),
    { ...config(), codec: 'hvc1.1.6.L93.B0' },
    { ...config(), description: undefined },
    { ...config(), colorSpace: undefined },
    { ...config(), colorSpace: { ...config().colorSpace, transfer: 'bt709' as const } },
    { ...config(), colorSpace: { ...config().colorSpace, matrix: 'rgb' as const } },
    config(''),
    config('00000000000000000000000000'),
    config(baseline.replace('ffe1', 'ffe2')),
    config(baseline.replace('000a27', '000a28')),
    config(baseline.replace('2742', '276e')),
    config(baseline.replace('000a27', 'ffff27')),
    config(baseline.replace('ab4186f043a0', '000000000000')),
  ]) {
    const before = structuredClone(c)
    correctAvcRange(c, true)
    assert.deepEqual(c, before)
  }
})
