// Optional real recordings, kept outside this repository. See docs/benchmarks.md.
// node --import tsx scripts/check-phones.mjs /path/to/test-assets/videos [--landscape] [--cli-only]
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

const portrait = [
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
const landscape = [
  {
    file: 'galaxy-a3.mp4',
    nativeAudio: true,
    end: 10.773,
    width: 1920,
    hdr: false,
    sha256: '42d68cd86a6be3add2fa235e56d044ce58032e39def072a4c407066f328ae2af',
  },
  {
    file: 'redmi-s2.mp4',
    end: 10.9617,
    width: 1920,
    hdr: false,
    sha256: '1ef65a51931658bf815352f94d2a7dbe0b18dff5dbb1be1a4715ec531c8143ca',
  },
  {
    file: 'redmi-s2-4k.mp4',
    end: 10.9103,
    width: 3840,
    hdr: false,
    sha256: '7c05c5eeb9803883f7f1e99e2e6797338897f8082a6062289826d340da9863eb',
  },
]
const rate = 16000,
  pixels = 36 * 64

// Build the reference independently of both decoders' gap handling. A raw
// PCM pipe alone concatenates frames and loses the gaps in phone footage.
function timedPcm(probe, raw, sound) {
  const { frames } = probe('-select_streams', 'a:0', '-show_entries', 'frame=pts,nb_samples')
  const pcm = raw('-map', '0:a:0', '-ac', '1', '-f', 's16le')
  assert.equal(sound.time_base, '1/' + sound.sample_rate)
  const last = frames.at(-1)
  const track = Buffer.alloc(2 * (last.pts + last.nb_samples))
  let offset = 0
  for (const { pts, nb_samples } of frames) {
    assert.ok(pts >= 0 && nb_samples > 0)
    const bytes = 2 * nb_samples
    assert.equal(pcm.copy(track, 2 * pts, offset, offset + bytes), bytes)
    offset += bytes
  }
  assert.equal(offset, pcm.length)
  return execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      's16le',
      '-ar',
      sound.sample_rate,
      '-ac',
      '1',
      '-i',
      'pipe:0',
      '-ar',
      String(rate),
      '-f',
      's16le',
      'pipe:1',
    ],
    { input: track, maxBuffer: 20e6 },
  )
}

// Keep the VFR timestamps. Resampling the source to 30 fps here would
// obscure dropped frames and introduce artificial sync errors at the cuts.
function decode(file, wide) {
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
    wide ? 'scale=64:36:flags=area,format=gray' : 'scale=36:64:flags=area,format=gray',
    '-fps_mode',
    'passthrough',
    '-enc_time_base',
    video.time_base,
    '-f',
    'rawvideo',
  )
  const samples = timedPcm(probe, raw, sound)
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

function compare(source, output, expected, kind, width, wide) {
  const { video: v, sound, format, pictures } = output
  assert.deepEqual(
    [v.codec_name, sound.codec_name, v.width, v.height],
    ['h264', 'aac', width, wide ? (width * 9) / 16 : (width * 16) / 9],
  )
  assert.ok(!v.side_data_list?.some((d) => d.rotation))
  assert.ok(!Object.keys(format.tags ?? {}).some((k) => /location|model|make|gps/i.test(k)))
  assert.ok(!['smpte2084', 'arib-std-b67'].includes(v.color_transfer))
  if (
    kind.startsWith('cli') &&
    (!wide ||
      [source.video.color_space, source.video.color_primaries, source.video.color_transfer].every(
        (x) => x === 'bt709',
      ))
  )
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
  // The Galaxy A3 audio continues for about 0.2 s beyond the last
  // picture. Check real pictures to their end and black thereafter.
  const end = Number(source.video.duration)
  // The output frame count is rounded. A frame straddling the end
  // belongs to the picture if its midpoint is still inside that span.
  const halfFrame = Number(v.duration) / pictures.length / 2
  const covered = (frame) => originalTime(frame.at + halfFrame) < end
  const last = pictures.findLast(covered)
  const black = pictures.filter((frame) => !covered(frame))
  for (const frame of black) assert.ok(Math.max(...frame.data) < 12, 'Unexpected picture after video ended')
  if (Number(source.format.duration) - end > 0.15) {
    assert.equal(black.length, 6)
    probes[probes.length - 1] -= 0.2
    // In this moving shot, a frozen last picture must not pass as five
    // distinct final frames just because neighboring images look similar.
    const tail = source.pictures.slice(-5)
    const actual = pictures.slice(-black.length - 5, -black.length)
    for (const [i, frame] of actual.entries()) {
      const scores = tail.map((f) => correlation(f.data, frame.data))
      assert.equal(scores.indexOf(Math.max(...scores)), i)
    }
  }
  const luma = [0, ...probes, last.at].map((point) => {
    const frame = pictures.find((f) => f.at >= point)
    const at = originalTime(frame.at)
    const candidates = source.pictures.filter((f) => Math.abs(f.at - at) <= 1 / 30 + 0.001)
    return Math.max(...candidates.map((f) => correlation(f.data, frame.data)))
  })
  assert.ok(Math.min(...luma) > 0.85, 'Unexpected picture or orientation')
  // A silent reference has no correlation. Check silence directly and
  // use an additional sounding window in the same retained clip.
  if (source.audio.subarray(rate * 0.1, rate * 0.3).every((x) => x === 0)) {
    assert.ok(output.audio.subarray(rate * 0.1, rate * 0.3).every((x) => Math.abs(x) <= 4))
    probes[0] = 0.6
  }
  const scores = []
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
    scores.push(score)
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
      minAudioCorrelation: Math.min(...scores),
      blackFramesChecked: black.length,
    }),
  )
}

async function check(c, dir, browser, wide) {
  const path = resolve(process.argv[2], c.file)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  assert.equal(hash.digest('hex'), c.sha256, 'Expected the documented phone fixture')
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
  const source = decode(path, wide)
  const paths = ['cli']
  // The iPhone switches rates at the end. Exercise its measured rate as
  // well as the requested 30 fps. Both must retain the last picture.
  if (c.file === 'train.mov') paths.push('cli-native-rate')
  if (browser) paths.push('studio')
  if (browser && c.nativeAudio) paths.push('studio-native')
  for (const kind of paths) {
    const file = join(dir, c.file + '-' + kind + '.mp4')
    const cli = kind.startsWith('cli')
    if (cli) await render(job, [path], file, kind === 'cli' ? { fps: 30 } : {})
    else
      await studio(browser, path, file, words, {
        resolution: '720',
        hdr: c.hdr,
        nativeAudio: kind === 'studio-native',
      })
    const output = decode(file, wide)
    if (cli) {
      const [num, den] = source.video.avg_frame_rate.split('/').map(Number)
      const fps = kind === 'cli' ? 30 : num / den
      assert.equal(output.pictures.length, Math.round(expected.duration * fps))
    }
    compare(source, output, expected, kind, cli ? c.width : wide ? 1280 : 720, wide)
  }
}

const [, , folder, ...flags] = process.argv
if (!folder || folder.startsWith('--') || flags.some((f) => !['--landscape', '--cli-only'].includes(f)))
  throw Error('Supply a local directory with phone samples, optionally --landscape and --cli-only')
const wide = flags.includes('--landscape')
const dir = await mkdtemp(join(tmpdir(), 'wordcut-phones-'))
let server, browser
try {
  if (!flags.includes('--cli-only')) {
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
  for (const c of wide ? landscape : portrait) await check(c, dir, browser, wide)
} finally {
  await browser?.close()
  await server?.close()
  await rm(dir, { recursive: true, force: true })
}
