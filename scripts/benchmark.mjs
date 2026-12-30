// node --import tsx scripts/benchmark.mjs [1|3|8]
// Uses real disk-backed PCM files, never network access or a speech service.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  closeSync,
  mkdtempSync,
  openAsBlob,
  openSync,
  readSync,
  rmSync,
  statfsSync,
  statSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPlan, edit, initial, tokenize } from '../src/edl.ts'
import { makeTrack } from '../src/media.ts'
import { openDocument, projectData } from '../src/project.ts'
import { encodeWav } from '../src/wav.ts'

const hours = Number(process.argv[2] ?? 1)
assert.ok([1, 3, 8].includes(hours), 'Choose 1, 3 or 8 hours')
const duration = 3600 * hours
const rate = hours === 3 ? 44100 : 48000
const channels = hours === 8 ? 1 : 2 // Keep even the largest input below the RIFF limit.
const hz = 24000
const bytes = duration * rate * channels * 2
const fs = statfsSync(tmpdir())
assert.ok(fs.bavail * fs.bsize > bytes + duration * hz * 2 + 128 * 2 ** 20, 'Choose a larger TMPDIR')
const started = performance.now()
const result = { hours, rate, channels, node: process.version }
function elapsed() {
  return Math.round((performance.now() - started) / 10) / 100
}

// A repeating bank of one-second tones. Frequencies change at zero crossings.
// Each channel differs to catch dropped channels or missing downmix gain.
function tone(second, t, channel) {
  return 0.25 * Math.sin(2 * Math.PI * (211 + 8 * (second % 17) + 170 * channel) * t)
}
function reference(frame) {
  const second = Math.floor(frame / hz)
  const t = (frame % hz) / hz
  const a = tone(second, t, 0)
  return channels === 1 ? a : (a + tone(second, t, 1)) / 2
}
function generate(path) {
  const header = Buffer.alloc(44)
  header.write('RIFF')
  header.writeUInt32LE(bytes + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * channels * 2, 28)
  header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(bytes, 40)
  const chunks = Array.from({ length: 17 }, (_, second) => {
    const b = Buffer.alloc(rate * channels * 2)
    for (let i = 0; i < rate; i++) {
      for (let c = 0; c < channels; c++) {
        b.writeInt16LE(Math.round(32768 * tone(second, i / rate, c)), 2 * (i * channels + c))
      }
    }
    return b
  })
  const digest = createHash('sha256')
  const fd = openSync(path, 'wx')
  try {
    for (let i = -1; i < duration; i++) {
      const buf = i === -1 ? header : chunks[i % chunks.length]
      assert.equal(writeSync(fd, buf), buf.length)
      digest.update(buf)
    }
  } finally {
    closeSync(fd)
  }
  return digest.digest('hex')
}

// 27 words per ten seconds. Remove one word and shorten one gap per cycle.
function fixture(track) {
  const words = Array.from({ length: (duration / 10) * 27 }, (_, i) => {
    const start = Math.floor(i / 27) * 10 + (i % 27) / 3
    return { start, end: start + 0.25, text: i % 27 === 12 ? 'um' : 'sample', speaker: 'A' }
  })
  const tokens = tokenize(words, duration)
  const cuts = tokens.flatMap((t, i) => (t.text === 'um' ? [i] : []))
  const gaps = tokens.flatMap((t, i) => (t.kind === 'pause' ? [i] : []))
  assert.equal(cuts.length, duration / 10)
  assert.equal(gaps.length, duration / 10)
  const h = edit(initial(tokens), { type: 'toggle', indices: cuts })
  const edited = edit(h, { type: 'shorten', indices: gaps, keep: 0.3 })
  const { tokens: reopened } = openDocument(JSON.parse(projectData(track, edited.tokens)), track)
  assert.deepEqual(reopened, edited.tokens)
  result.words = words.length
  const plan = buildPlan(reopened, duration)
  assert.equal(plan.cuts.length, duration / 5)
  // Each ten-second unit loses (1/3 - .03) plus (10 - 26/3 - .25 - .30) seconds.
  assert.equal(Math.round(plan.total * hz), (duration / 10) * 213920)
  return plan
}

function verify(path, plan) {
  const frames = Math.round(plan.total * hz)
  result.outputBytes = statSync(path).size
  assert.equal(result.outputBytes, 44 + frames * 2)
  const fd = openSync(path, 'r')
  try {
    const h = Buffer.alloc(44)
    assert.equal(readSync(fd, h), 44)
    assert.equal(h.toString('ascii', 0, 4), 'RIFF')
    assert.equal(h.readUInt16LE(22), 1)
    assert.equal(h.readUInt32LE(24), hz)
    assert.equal(h.readUInt32LE(40), frames * 2)

    // Each cycle removes one word at 4 s and shortens the last pause.
    // The last shortened pause trims the program end, so it has no join.
    const cycles = duration / 10
    const cycleFrames = 213920
    assert.equal(plan.clips.length, 2 * cycles)
    assert.equal(frames, cycles * cycleFrames)
    const fade = Math.round(0.0025 * hz)
    const soft = Math.round(0.08 * hz)
    const span = Buffer.alloc(4 * soft)
    let maxError = 0
    for (let i = 1; i < plan.clips.length; i++) {
      const word = i % 2 === 1
      const cycle = Math.floor((i - 1) / 2)
      const seam = cycle * cycleFrames + (word ? 96000 : 210320)
      const left = cycle * 10 * hz + (word ? 96000 : 217600)
      const right = cycle * 10 * hz + (word ? 103280 : 236400)
      assert.equal(Math.round(plan.clips[i].offset * hz), seam)
      assert.equal(Math.round(plan.clips[i - 1].end * hz), left)
      assert.equal(Math.round(plan.clips[i].start * hz), right)
      assert.equal(plan.clips[i].noBorrow, word ? true : undefined)
      assert.equal(plan.clips[i].soft, word ? undefined : 0.08)
      // Include the original 15 ms inspection radius even for a 2.5 ms fade.
      const radius = word ? Math.round(0.015 * hz) : soft
      const size = 4 * radius
      assert.equal(readSync(fd, span, 0, size, 44 + 2 * (seam - radius)), size)
      for (let k = -radius; k < radius; k++) {
        let target
        if (word) {
          // Integral of a trapezoid with quarter-length ramps, sampled
          // strictly inside the endpoints on each retained side.
          const u = Math.min(1, (k < 0 ? -k : k + 1) / (fade + 1))
          const gain = u < 0.25 ? (8 * u ** 2) / 3 : u > 0.75 ? 1 - (8 * (1 - u) ** 2) / 3 : (8 * u - 1) / 6
          target = reference((k < 0 ? left : right) + k) * gain
        } else {
          const angle = (Math.PI * (k + soft)) / (2 * (2 * soft - 1))
          target = reference(left + k) * Math.cos(angle) + reference(right + k) * Math.sin(angle)
        }
        const sample = span.readInt16LE(2 * (k + radius)) / 32768
        maxError = Math.max(maxError, Math.abs(sample - target))
      }
    }
    result.protectedJoins = cycles
    result.softJoins = cycles - 1
    result.joins = plan.clips.length - 1
    result.maxAbsError = Number(maxError.toPrecision(5))
    assert.ok(maxError < 0.005, 'Splice mismatch: ' + maxError)
  } finally {
    closeSync(fd)
  }
}

async function run(dir) {
  const input = join(dir, 'in.wav')
  const output = join(dir, 'out.wav')
  const hash = generate(input)
  result.inputBytes = statSync(input).size
  result.fixtureSeconds = elapsed()
  const blob = await openAsBlob(input, { type: 'audio/wav' })
  Object.defineProperty(blob, 'name', { value: 'in.wav' })
  const track = await makeTrack(blob)
  const src = track.buffer
  try {
    assert.equal(track.hash, hash)
    assert.equal(src.duration, duration)
    assert.equal(src.sampleRate, hz)
    assert.equal(src.numberOfChannels, 1)
    for (const second of [duration - 1, 8, duration / 2, 1, duration - 8]) {
      const start = second * hz - 512
      const [data] = await src.read(start, start + 1024)
      for (const [i, x] of data.entries()) {
        assert.ok(Math.abs(x - reference(start + i)) < 0.005, 'Unexpected PCM near ' + second)
      }
    }
    const plan = fixture(track)
    result.outputSeconds = Number(plan.total.toFixed(4))
    const prepared = elapsed()
    result.prepareSeconds = Number((prepared - result.fixtureSeconds).toFixed(2))
    const fd = openSync(output, 'wx')
    try {
      const sink = new WritableStream({
        write(chunk) {
          assert.equal(writeSync(fd, chunk), chunk.byteLength)
        },
      })
      const wav = await encodeWav(src, plan.clips, undefined, undefined, sink)
      assert.equal(wav.size, 0, 'Streaming export retained a second WAV')
    } finally {
      closeSync(fd)
    }
    result.renderSeconds = Number((elapsed() - prepared).toFixed(2))
    verify(output, plan)
  } finally {
    src.dispose?.()
  }
}

const dir = mkdtempSync(join(tmpdir(), 'wordcut-bench-'))
try {
  await run(dir)
  result.totalSeconds = elapsed()
  result.peakRssMiB = Math.ceil(process.resourceUsage().maxRSS / 1024)
  console.log(JSON.stringify(result, null, 2))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
