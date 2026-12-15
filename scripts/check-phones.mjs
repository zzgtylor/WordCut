// Optional real recordings, kept outside this repository. See docs/benchmarks.md.
// node --import tsx scripts/check-phones.mjs /path/to/test-assets/videos [--cli-only]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from '@playwright/test'
import { initialize, render } from '../tools/media.ts'
import { plan } from '../src/sdk.ts'
import { studio } from './render-studio.mjs'

const cases = [
  {
    file: 'train.mov',
    end: 21.7,
    width: 1080,
    hdr: true,
    sha256: '41cc5f00b7318627f83a67ef8be08aca65a26e6d39d265a6079717e520d6e096',
  },
  {
    file: 'waterfall.mp4',
    end: 10.34,
    width: 2160,
    hdr: false,
    sha256: 'c75ae1775964d2e4844a640aff03246c4c971aed96ecb8970bed222966139ba7',
  },
]
const rate = 16000,
  pixels = 36 * 64

// Keep the VFR timestamps. Resampling the source to 30 fps here would
// obscure dropped frames and introduce artificial sync errors at the cuts.
function decode(file) {
  const run = (program, args) =>
    execFileSync(program, ['-v', 'error', '-threads', '2', ...args], { maxBuffer: 20e6 })
  const probe = (...fields) => JSON.parse(run('ffprobe', [...fields, '-of', 'json', file]))
  const raw = (...options) =>
    run('ffmpeg', ['-nostdin', '-filter_threads', '1', '-i', file, ...options, 'pipe:1'])
  const { streams, format } = probe('-show_streams', '-show_format')
  const video = streams.find((s) => s.codec_type === 'video')
  const sound = streams.find((s) => s.codec_type === 'audio')
  const { frames } = probe('-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp_time')
  const gray = raw(
    '-map',
    '0:v:0',
    '-vf',
    'scale=36:64:flags=area,format=gray',
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
  )
  const samples = raw('-map', '0:a:0', '-ac', '1', '-ar', String(rate), '-f', 's16le')
  assert.equal(gray.length, frames.length * pixels)
  const pictures = frames.map((f, i) => ({
    at: Number(f.best_effort_timestamp_time),
    data: gray.subarray(i * pixels, (i + 1) * pixels),
  }))
  assert.ok(pictures.every((f, i) => !i || pictures[i - 1].at < f.at))
  return {
    video,
    sound,
    format,
    pictures,
    audio: new Int16Array(samples.buffer, samples.byteOffset, samples.length / 2),
  }
}

// Normalized correlation tolerates level changes and HDR to SDR conversion.
// It does not certify color accuracy or perceptual quality.
function correlation(a, b, from = 0, to = 0, count = a.length, stride = 1) {
  let ab = 0,
    aa = 0,
    bb = 0,
    sumA = 0,
    sumB = 0,
    n = 0
  for (let i = 0; i < count; i += stride) {
    const x = a[from + i],
      y = b[to + i]
    ab += x * y
    aa += x * x
    bb += y * y
    sumA += x
    sumB += y
    n++
  }
  return (ab - (sumA * sumB) / n) / Math.sqrt((aa - sumA ** 2 / n) * (bb - sumB ** 2 / n))
}

function compare(source, output, expected, kind, width) {
  const { video: v, sound, format, pictures } = output
  assert.deepEqual(
    [v.codec_name, sound.codec_name, v.width, v.height],
    ['h264', 'aac', width, (width * 16) / 9],
  )
  assert.ok(!v.side_data_list?.some((d) => d.rotation))
  assert.ok(!Object.keys(format.tags ?? {}).some((k) => /location|model|make|gps/i.test(k)))
  assert.ok(!['smpte2084', 'arib-std-b67'].includes(v.color_transfer))
  if (kind === 'cli')
    assert.deepEqual([v.color_space, v.color_primaries, v.color_transfer], ['bt709', 'bt709', 'bt709'])
  const driftMs = Math.max(
    ...[v, sound, format].map((s) => Math.abs(Number(s.duration) - expected.duration) * 1000),
  )
  assert.ok(driftMs < 1000 / 30, 'A media track differs by more than a 30 fps frame')
  const probes = expected.clips.flatMap((c) => [c.offset + 0.2, c.offset + c.end - c.start - 0.2])
  const originalTime = (time) => {
    const clip = expected.clips.findLast((c) => c.offset <= time)
    return time + clip.start - clip.offset
  }
  const luma = [0, ...probes, pictures.at(-1).at].map((point) => {
    const frame = pictures.find((f) => f.at >= point)
    const at = originalTime(frame.at)
    const candidates = source.pictures.filter((f) => Math.abs(f.at - at) <= 1 / 30 + 0.001)
    return Math.max(...candidates.map((f) => correlation(f.data, frame.data)))
  })
  assert.ok(Math.min(...luma) > 0.85, 'Unexpected picture or orientation')
  const matches = probes.map((point) => {
    const a = Math.round(originalTime(point - 0.1) * rate),
      b = Math.round((point - 0.1) * rate)
    let score = -1,
      lag = 0
    for (let shift = -rate * 0.09; shift <= rate * 0.09; shift++) {
      const c = correlation(source.audio, output.audio, a, b + shift, rate * 0.2, 4)
      if (c > score) {
        score = c
        lag = (shift * 1000) / rate
      }
    }
    assert.ok(score > 0.85 && Math.abs(lag) < 20, 'Unexpected audio near ' + point + 's')
    return Math.abs(lag)
  })
  console.log(
    JSON.stringify({
      kind,
      width,
      driftMs,
      minLumaCorrelation: Math.min(...luma),
      maxAudioLagMs: Math.max(...matches),
    }),
  )
}

async function check(c, dir, browser) {
  const path = resolve(process.argv[2], c.file)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  assert.equal(hash.digest('hex'), c.sha256, 'Expected the documented Immich fixture')
  console.log(c.file)
  const times = [0, 1.92, 3.174, 5.91, 7.421, c.end]
  const words = times
    .slice(1)
    .map((end, i) => ({ start: times[i], end, speaker: 'Mark', text: (i % 2 ? 'omit' : 'keep') + i }))
  const script = join(dir, c.file + '.json')
  await writeFile(script, JSON.stringify(words))
  const job = await initialize(script, [path])
  job.edits = [{ op: 'cut', indices: [1, 3] }]
  const expected = plan(job)
  assert.equal(expected.clips.length, 3)
  const source = decode(path)
  for (const kind of browser ? ['cli', 'studio'] : ['cli']) {
    const file = join(dir, c.file + '-' + kind + '.mp4')
    if (kind === 'cli') await render(job, [path], file, 30)
    else await studio(browser, path, file, words, { resolution: '720', hdr: c.hdr })
    compare(source, decode(file), expected, kind, kind === 'cli' ? c.width : 720)
  }
}

const [, , folder, flag, ...extra] = process.argv
if (!folder || folder.startsWith('--') || (flag && flag !== '--cli-only') || extra.length)
  throw Error('Supply the local test-assets/videos directory and optionally --cli-only')
const dir = await mkdtemp(join(tmpdir(), 'wordcut-phones-'))
let server, browser
try {
  if (!flag) {
    server = await preview({
      base: '/WordCut/',
      preview: { host: '127.0.0.1', port: 4298, strictPort: true },
      logLevel: 'error',
    })
    const executablePath = process.env.WORDCUT_CHROME
    browser = await chromium.launch({
      executablePath,
      channel: executablePath ? undefined : 'chrome',
      args: ['--disable-webgpu'],
    })
  }
  for (const c of cases) await check(c, dir, browser)
} finally {
  await browser?.close()
  await server?.close()
  await rm(dir, { recursive: true, force: true })
}
