import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aacClock, firstAacGap, restoreAacGap } from '../src/aacTiming'

const rate = 48000
function gapAt(frames: number, start = 0, packet = 1024, first = frames) {
  return firstAacGap(
    { timestamp: start / rate, duration: first / rate },
    { timestamp: (start + frames) / rate, duration: packet / rate },
    rate,
  )
}

test('only a verified extra interval after the first AAC frame is restored', () => {
  for (const n of [1349, 2207, 4539]) {
    assert.deepEqual(gapAt(n), { rate, first: 0, missing: n - 1024 })
  }
  assert.deepEqual(gapAt(1356, 384, 1025), { rate, first: 384, missing: 332 })
  for (const bad of [
    gapAt(1024),
    gapAt(1040),
    gapAt(1072),
    gapAt(4539, -2112),
    gapAt(4539, 0, 2048),
    gapAt(4539, 0, 1024, 1024),
    gapAt(1356, 0, NaN),
    gapAt(1356, 0, 1024, NaN),
    gapAt(NaN),
    gapAt(Infinity),
    firstAacGap(null, null, rate),
    firstAacGap({ timestamp: 0, duration: 0.04 }, null, rate),
  ]) {
    assert.equal(bad, undefined)
  }
})

// A metadata cursor is local to a decode window. The browser may produce
// continuous PCM, already aligned samples, or restart at a packet after a seek.
function packets(times: number[]) {
  const list = times.map((n, index) => ({ timestamp: n / rate, index }))
  return {
    async getPacket(time: number, options: { metadataOnly: boolean }) {
      assert.equal(options.metadataOnly, true)
      return [...list].reverse().find((p) => p.timestamp <= time) ?? null
    },
    async getNextPacket(packet: (typeof list)[number], options: { metadataOnly: boolean }) {
      assert.equal(options.metadataOnly, true)
      return list[packet.index + 1] ?? null
    },
  }
}
function reader(times: number[]) {
  const stamp = aacClock(rate, packets(times))
  return async (n: number, frames = 1024, sampleRate = rate) =>
    Math.round((await stamp({ timestamp: n / rate, numberOfFrames: frames, sampleRate })) * rate)
}
test('each AAC decode window follows the source clock across priming gaps, jitter and later jumps', async () => {
  const source = [0, 4539, 5564, 6588, 7684, 8708, 9798]
  for (const times of [source, source.map((_, i) => 1024 * i), [0, 1024, 5564, 6588, 7612, 8636, 9660]]) {
    const stamp = reader(source)
    for (const [i, n] of times.entries()) assert.equal(await stamp(n), source[i])
  }
  const preview = reader(source)
  const scan = reader(source)
  assert.equal(await preview(6587), 6588)
  assert.equal(await scan(0), 0)
  assert.equal(await preview(7611), 7684)
  assert.equal(await scan(1024), 4539)
  assert.equal(await preview(8635), 8708)
  const start = reader([384, 1733, 2757])
  assert.equal(await start(384), 384)
  assert.equal(await start(1408), 1733)
  assert.equal(await start(2432), 2757)
})

test('invalid AAC frames or a discontinuous decoder cannot shift unrelated audio', async () => {
  for (const [at, frames, hz] of [
    [1024, 2048, rate],
    [1024, 1024, 44100],
    [3100, 1024, rate],
  ]) {
    const stamp = reader([0, 4539, 5563])
    assert.equal(await stamp(0), 0)
    assert.equal(await stamp(at, frames, hz), at)
    assert.equal(await stamp(at + frames), at + frames)
  }
  const missing = reader([0])
  assert.equal(await missing(0), 0)
  assert.equal(await missing(1024), 1024)
  const after = reader([0, 4539, 5563])
  assert.equal(await after(1024), 1024)
  assert.equal(await after(2048), 2048)
  assert.equal(await reader([])(0), 0)
  assert.equal(await reader([0, 0])(0), 0)
})

test('native AAC fallback inserts only a missing leading interval that accounts for the whole shortfall', () => {
  const gap = gapAt(4539)!
  const input = new Float32Array(3072).fill(0.5, 0, 1024).fill(-0.5, 1024)
  const expected = (input.length + gap.missing) / rate
  const fixed = restoreAacGap(input, gap, rate, [expected, expected])
  assert.equal(fixed.length, 6587)
  assert.ok(fixed.slice(0, 1024).every((x) => x === 0.5))
  assert.ok(fixed.slice(1024, 4539).every((x) => x === 0))
  assert.ok(fixed.slice(4539).every((x) => x === -0.5))
  assert.equal(restoreAacGap(fixed, gap, rate, [expected]), fixed)
  assert.equal(restoreAacGap(input, gap, rate, [expected, 3072 / rate]), input)
  assert.equal(restoreAacGap(input, gap, rate, [expected + 0.01]), input)
  assert.equal(restoreAacGap(input, undefined, rate, [expected]), input)
  const half = new Float32Array(1536).fill(1)
  const padded = restoreAacGap(half, gap, 24000, [expected])
  assert.equal(padded.length, 3294)
  assert.equal(padded[511], 1)
  assert.equal(padded[512], 0)
  assert.equal(padded[2269], 0)
  assert.equal(padded[2270], 1)
})
