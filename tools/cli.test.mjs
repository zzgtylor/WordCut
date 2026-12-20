import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { plan, exportEdit } from '../build/wordcut/index.js'
import example from '../examples/two-takes.json' with { type: 'json' }
import pkg from '../package.json' with { type: 'json' }

const cli = resolve('build/wordcut/cli.js')
function run(args, job, ok = true) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    input: job ? JSON.stringify(job) : '',
    encoding: 'utf8',
    timeout: 60000,
  })
  assert.ifError(r.error)
  if (ok) {
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  assert.equal(r.status, 1)
  assert.equal(r.stdout, '')
  return r.stderr
}
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'wordcut-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return (name) => join(dir, name)
}

test('CLI and SDK agree on plans, captions and input errors, existing files are never replaced', async (t) => {
  const path = await temporary(t)
  assert.equal(run(['--version']).trim(), pkg.version)
  assert.match(run(['--help']), /wordcut export/)
  assert.deepEqual(JSON.parse(run(['plan', 'examples/two-takes.json'])), plan(example))
  assert.equal(JSON.parse(run(['validate', '-'], example)).duration, 3)
  assert.equal(run(['export', '-', '--format', 'srt'], example), exportEdit(example, 'srt'))
  const output = path('字幕.vtt')
  run(['export', '-', '--format', 'vtt', '--out', output], example)
  assert.match(run(['export', '-', '--format', 'txt', '--out', output], example, false), /exist/i)
  assert.equal(await readFile(output, 'utf8'), exportEdit(example, 'vtt'))
  for (const args of [
    ['plan'],
    ['validate', '-', 'x'],
    ['export', '-', '--format', 'zip'],
    ['render', '-'],
    ['export', '-'],
    ['plan', '-', '--fps', '30'],
  ]) {
    assert.match(run(args, example, false), /wordcut/i)
  }
  assert.match(
    run(['validate', '-'], { ...example, edits: [{ op: 'cut', indices: [9] }] }, false),
    /edits\[0\]/,
  )
})

test('FFmpeg import hashes original bytes, reopens JSON, exports WAV and rejects unrelated source files', async (t) => {
  const path = await temporary(t)
  const job = JSON.parse(run(['init', 'src/demo-en.json', '--media', 'public/demo-en.mp3']))
  assert.equal(job.sources.length, 1)
  assert.match(job.sources[0].sha256, /^[0-9a-f]{64}$/)
  const filler = plan(job).suggestions.find((s) => s.kind === 'filler')
  job.edits = [{ op: 'cut', indices: [filler.start] }]
  const project = path('take.wordcut.json')
  run(['export', '-', '--format', 'edl', '--out', project], job)
  const reopened = JSON.parse(run(['init', project, '--media', 'public/demo-en.mp3']))
  assert.deepEqual(plan(reopened).clips, plan(job).clips)
  const wav = path('剪辑 result.wav')
  const args = ['render', '-', '--media', 'public/demo-en.mp3', '--out', wav]
  assert.match(
    run(['render', '-', '--media', 'public/demo.mp3', '--out', wav], job, false),
    /matching original/i,
  )
  const done = JSON.parse(run(args, job))
  assert.ok(Math.abs(done.duration - plan(job).duration) < 0.015)
  assert.equal((await readFile(wav)).toString('ascii', 0, 4), 'RIFF')
  assert.match(run(args, job, false), /exist/i)
})

test('a real MP4 and WebVTT produce a shorter synced H.264/AAC export', async (t) => {
  const path = await temporary(t)
  const script = path('two.vtt')
  await writeFile(
    script,
    'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nFirst\n\n00:00:01.000 --> 00:00:28.000\nMiddle\n\n00:00:28.000 --> 00:00:30.000\nLast\n',
  )
  const media = 'public/examples/before.mp4'
  const job = JSON.parse(run(['init', script, '--media', media]))
  assert.deepEqual(job.sources[0].video, { width: 960, height: 540, fps: 25 })
  job.edits = [{ op: 'cut', indices: [1] }]
  const out = path('result.mp4')
  run(['render', '-', '--media', media, '--out', out], job)
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out], {
    encoding: 'utf8',
  })
  const streams = JSON.parse(probe.stdout).streams
  assert.deepEqual(streams.map((s) => s.codec_name).sort(), ['aac', 'h264'])
  for (const s of streams) assert.ok(Math.abs(Number(s.duration) - 3) < 0.05, s.duration)
})

test('standalone and batched audio renders remove source tags and chapters in every format', async (t) => {
  const path = await temporary(t)
  const words = path('script.json')
  const chapters = path('chapters.txt')
  await writeFile(
    words,
    JSON.stringify(
      Array.from({ length: 25 }, (_, i) => ({ text: 'Hi ' + i, start: i / 25, end: (i + 1) / 25 })),
    ),
  )
  await writeFile(
    chapters,
    ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=400\ntitle=Private chapter\n',
  )
  const probe = (file) => {
    const out = spawnSync(
      'ffprobe',
      ['-v', 'error', '-show_streams', '-show_format', '-show_chapters', '-of', 'json', file],
      { encoding: 'utf8' },
    )
    assert.equal(out.status, 0, out.stderr)
    return JSON.parse(out.stdout)
  }
  for (const input of ['wav', 'm4a']) {
    const source = path('take.' + input)
    const init = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=330:duration=1:sample_rate=48000',
        '-f',
        'ffmetadata',
        '-i',
        chapters,
        '-map',
        '0:a',
        '-map_chapters',
        input === 'wav' ? '-1' : '1',
        '-metadata',
        'title=Private conversation',
        '-metadata',
        'artist=Private author',
        '-metadata',
        'comment=Private note',
        '-metadata:s:a:0',
        'handler_name=Private recorder',
        source,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(init.status, 0, init.stderr)
    const original = probe(source)
    assert.equal(original.format.tags.title, 'Private conversation')
    if (input === 'm4a') assert.equal(original.chapters.length, 1)
    const job = JSON.parse(run(['init', words, '--media', source]))
    for (const split of [false, true]) {
      job.edits = split ? [{ op: 'cut', indices: Array.from({ length: 12 }, (_, k) => k * 2 + 1) }] : []
      assert.equal(plan(job).clips.length, split ? 13 : 1)
      for (const ext of ['m4a', 'wav', 'mp3']) {
        const target = path(input + '-' + Number(split) + '.' + ext)
        run(['render', '-', '--media', source, '--out', target], job)
        const actual = probe(target)
        assert.equal(actual.streams.filter((s) => s.codec_type === 'audio').length, 1)
        assert.equal(actual.chapters.length, 0)
        assert.doesNotMatch(JSON.stringify(actual), /Private (conversation|author|note|chapter|recorder)/i)
      }
    }
  }
})

test('CLI MP4 and timeline XML round the same side of a near-integer half-frame', async (t) => {
  const path = await temporary(t)
  const media = 'public/examples/before.mp4'
  const job = JSON.parse(run(['init', 'src/demo-en.json', '--media', media]))
  job.sources[0].words = [
    { text: 'keep', start: 0, end: 1.0166 },
    { text: 'cut', start: 1.0166, end: 30 },
  ]
  job.edits = [{ op: 'cut', indices: [1] }]
  const target = path('rounding.mp4')
  const fps = ['--fps', '30.003']
  run(['render', '-', '--media', media, '--out', target, ...fps], job)
  const xml = run(['export', '-', '--format', 'xml', ...fps], job)
  const probe = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-count_frames',
      '-show_entries',
      'stream=nb_read_frames,avg_frame_rate',
      '-of',
      'json',
      target,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(probe.status, 0, probe.stderr)
  const info = JSON.parse(probe.stdout).streams[0]
  assert.equal(Number(info.nb_read_frames), Number(xml.match(/<duration>(\d+)<\/duration>/)?.[1]))
  assert.equal(info.avg_frame_rate, '30/1')
})
test('fractional edits stay on the speech clock across multiple batches and preserve decoded picture', async (t) => {
  const path = await temporary(t)
  const media = 'public/examples/before.mp4'
  const job = JSON.parse(run(['init', 'src/demo-en.json', '--media', media]))
  const times = Array.from({ length: 41 }, (_, i) => i * 0.217)
  times.push(30)
  job.sources[0].words = times.slice(1).map((end, i) => ({ start: times[i], end, text: 'Word ' + i }))
  job.edits = [{ op: 'cut', indices: Array.from({ length: 20 }, (_, i) => 2 * i + 1) }]
  const expected = plan(job)
  const out = path('batch.mp4')
  assert.equal(expected.clips.length, 21)
  const actual = JSON.parse(run(['render', '-', '--media', media, '--out', out], job))
  assert.ok(Math.abs(actual.duration - expected.duration) < 0.05)
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out], {
    encoding: 'utf8',
  })
  const streams = JSON.parse(probe.stdout).streams
  const video = streams.find((s) => s.codec_type === 'video')
  assert.equal(video.avg_frame_rate, '25/1')
  assert.equal(Number(video.nb_frames), Math.round(expected.duration * 25))
  for (const s of streams) assert.ok(Math.abs(Number(s.duration) - expected.duration) < 0.05, s.duration)
  const luma = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    out,
    '-vf',
    'scale=1:1',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    '-',
  ])
  assert.equal(luma.stdout.length, Number(video.nb_frames))
  assert.equal(luma.stdout.filter((x) => x <= 5).length, 0, 'This fixture has no black frames at any cut')
})

test('the last batch may contain less than one video frame, without losing the last audio samples', async (t) => {
  const path = await temporary(t)
  const media = 'public/examples/before.mp4'
  const job = JSON.parse(run(['init', 'src/demo-en.json', '--media', media]))
  const times = Array.from({ length: 24 }, (_, i) => i * 0.2).concat([29.995, 30])
  job.sources[0].words = times.slice(1).map((end, i) => ({ start: times[i], end, text: 'Word ' + i }))
  job.edits = [{ op: 'cut', indices: Array.from({ length: 12 }, (_, i) => 2 * i + 1) }]
  const out = path('tail.mp4')
  const result = JSON.parse(run(['render', '-', '--media', media, '--out', out], job))
  assert.equal(result.clips, 13)
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out], {
    encoding: 'utf8',
  })
  const streams = JSON.parse(probe.stdout).streams
  assert.equal(Number(streams.find((s) => s.codec_type === 'video').nb_frames), 60)
  assert.ok(Math.abs(Number(streams.find((s) => s.codec_type === 'audio').duration) - 2.405) < 0.002)
})

test('init and SDK agree on the inclusive 100ms metadata tolerance', async (t) => {
  const path = await temporary(t)
  const media = 'public/examples/before.mp4'
  const base = JSON.parse(run(['init', 'src/demo-en.json', '--media', media]))
  for (const delta of [-0.1, 0.1, -0.101, 0.101]) {
    const job = structuredClone(base)
    const source = job.sources[0]
    source.duration = 30 + delta
    delete source.picture
    source.words = [
      { text: 'First', start: 0, end: 1 },
      { text: 'Last', start: 28, end: 29 },
    ]
    const script = path('clock' + delta + '.wordcut.json')
    const project = JSON.parse(exportEdit(job, 'edl'))
    await writeFile(script, JSON.stringify(project))
    const args = ['init', script, '--media', media]
    if (Math.abs(delta) <= 0.1) assert.equal(plan(JSON.parse(run(args))).duration, 30 + delta)
    else assert.match(run(args, undefined, false), /matching original/)
  }
})

for (const mode of ['vfr', 'aac-gap']) {
  test(mode + ' cuts keep flashes and tones within one frame', async (t) => {
    const { words, makeSource, measure } = await import('../scripts/video-clock.mjs')
    const path = await temporary(t)
    const file = makeSource(path('.'), mode)
    const script = path('clock.json')
    await writeFile(script, JSON.stringify(words))
    const job = JSON.parse(run(['init', script, '--media', file]))
    job.edits = [{ op: 'cut', indices: [1, 3] }]
    const output = path('out.mp4')
    run(['render', '-', '--media', file, '--out', output], job)
    measure(output, plan(job), 'cli', mode)
  })
}

test('HDR phone transfers become tagged SDR and exclude source metadata and chapters', async (t) => {
  const path = await temporary(t)
  const script = path('portrait.json')
  await writeFile(
    script,
    JSON.stringify([
      { text: 'First.', start: 0, end: 0.6, speaker: 'A' },
      { text: 'Middle.', start: 0.6, end: 1.2, speaker: 'A' },
      { text: 'Last.', start: 1.2, end: 2, speaker: 'A' },
    ]),
  )
  const chapters = path('chapters.txt')
  await writeFile(
    chapters,
    ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1200\ntitle=Private chapter\n',
  )
  for (const transfer of ['arib-std-b67', 'smpte2084']) {
    const source = path(transfer + '.mov'),
      target = path(transfer + '-sdr.mp4')
    const input = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-f',
        'lavfi',
        '-i',
        `testsrc2=size=96x160:rate=24:duration=2,setparams=color_trc=${transfer}:color_primaries=bt2020:colorspace=bt2020nc`,
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=380:duration=2',
        '-f',
        'ffmetadata',
        '-i',
        chapters,
        '-map_chapters',
        '2',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        'libx264',
        '-threads',
        '1',
        '-color_trc',
        transfer,
        '-color_primaries',
        'bt2020',
        '-colorspace',
        'bt2020nc',
        '-metadata',
        'title=Private title',
        '-metadata',
        'comment=Private comment',
        '-c:a',
        'aac',
        source,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(input.status, 0, input.stderr)
    const probe = spawnSync(
      'ffprobe',
      ['-v', 'error', '-show_streams', '-show_chapters', '-of', 'json', source],
      { encoding: 'utf8' },
    )
    assert.equal(probe.status, 0, probe.stderr)
    const original = JSON.parse(probe.stdout)
    assert.equal(original.streams.find((s) => s.codec_type === 'video').color_transfer, transfer)
    assert.equal(original.chapters.length, 1)
    const job = JSON.parse(run(['init', script, '--media', source]))
    job.edits = [{ op: 'cut', indices: [1] }]
    run(['render', '-', '--media', source, '--out', target], job)
    const info = spawnSync(
      'ffprobe',
      ['-v', 'error', '-show_streams', '-show_format', '-show_chapters', '-of', 'json', target],
      { encoding: 'utf8' },
    )
    assert.equal(info.status, 0, info.stderr)
    const file = JSON.parse(info.stdout),
      v = file.streams.find((s) => s.codec_type === 'video')
    assert.deepEqual(
      [v.width, v.height, v.color_space, v.color_transfer, v.color_primaries],
      [96, 160, 'bt709', 'bt709', 'bt709'],
    )
    assert.equal(v.pix_fmt, 'yuv420p')
    assert.ok(Math.abs(Number(file.format.duration) - plan(job).duration) < 1 / 24)
    assert.doesNotMatch(info.stdout, /Private (title|comment|chapter)/)
    assert.equal(file.chapters.length, 0)
  }
})

test('sub-sample edits report empty audio and never append an empty render batch', async (t) => {
  const path = await temporary(t)
  const wav = path('one.wav')
  const generated = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1:sample_rate=48000',
    wav,
  ])
  assert.equal(generated.status, 0, generated.stderr.toString())
  const script = path('words.json')
  await writeFile(script, JSON.stringify([{ text: 'Hi', start: 0, end: 1 }]))
  const job = JSON.parse(run(['init', script, '--media', wav]))
  const project = JSON.parse(exportEdit(job, 'edl'))
  const { words, ...source } = job.sources[0]
  function sliced(lengths) {
    let offset = 0
    const sequence = lengths.map((end) => ({ asset: 0, start: 0, end }))
    const tokens = lengths.map((length) => {
      const start = offset
      offset += length
      return { ...project.tokens[0], start, end: offset }
    })
    return { version: 1, sources: [source], project: { ...project, sequence, tokens } }
  }
  const out = path('short.wav')
  const args = ['render', '-', '--media', wav, '--out', out]
  const tiny = sliced([0.000005])
  assert.equal(plan(tiny).clips.length, 1)
  assert.match(run(args, tiny, false), /at least one audio sample/i)
  await assert.rejects(readFile(out), { code: 'ENOENT' })
  const mixed = sliced([...Array(12).fill(0.05), 0.000005])
  assert.equal(plan(mixed).clips.length, 13)
  assert.equal(JSON.parse(run(args, mixed)).duration, 0.6)
})

test('export help lists every format including plan and explains fps', () => {
  assert.match(run(['--help']), /--format [^\n]*\bplan\b/)
  assert.deepEqual(JSON.parse(run(['export', '-', '--format', 'plan'], example)), plan(example))
  assert.match(run(['export', '-', '--format', 'srt', '--fps', '25'], example, false), /fps/)
})
