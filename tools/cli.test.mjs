import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import test from 'node:test'
import { plan, exportEdit, roughCut } from '../build/wordcut/index.js'
import example from '../examples/two-takes.json' with { type: 'json' }
import pkg from '../package.json' with { type: 'json' }

const cli = resolve('build/wordcut/cli.js')
function run(args, job, ok = true, env = process.env) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    env,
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

test('VFR last picture lasts to the video boundary, leaving only the real audio tail black', async (t) => {
  const path = await temporary(t)
  const media = path('tail.mp4')
  const script = path('tail.json')
  const out = path('output.mp4')
  const generated = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=white:size=80x96:rate=30:d=2',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=mono:d=2.2',
    '-vf',
    "select='if(lt(t,1.6),1,not(mod(n,2)))'",
    '-fps_mode',
    'vfr',
    '-c:v',
    'libx264',
    '-bf',
    '0',
    '-c:a',
    'aac',
    media,
  ])
  assert.equal(generated.status, 0, generated.stderr.toString())
  await writeFile(
    script,
    JSON.stringify([
      { text: 'Start', start: 0, end: 0.3 },
      { text: 'Keep', start: 0.3, end: 2.2 },
    ]),
  )
  const job = JSON.parse(run(['init', script, '--media', media]))
  job.edits = [{ op: 'cut', indices: [0] }]
  run(['render', '-', '--media', media, '--out', out, '--fps', '60'], job)
  const frames = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    out,
    '-vf',
    'scale=1:1,format=gray',
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    '-',
  ])
  assert.equal(frames.status, 0, frames.stderr.toString())
  assert.equal(frames.stdout.length, Math.round(plan(job).duration * 60))
  const boundary = Math.round((job.sources[0].picture.end - 0.3) * 60)
  assert.ok(boundary > 90 && boundary < frames.stdout.length)
  assert.equal(
    frames.stdout.findIndex((x) => x < 5),
    boundary,
  )
  assert.ok(frames.stdout.subarray(boundary).every((x) => x < 5))
})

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

test('the room noise continues through every cut and moved paragraph of a render', async (t) => {
  const path = await temporary(t)
  const file = path('room.wav')
  const made = spawnSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'anoisesrc=d=62:a=0.05:c=white:r=48000:seed=4'],
    ...['-ac', '2', file],
  ])
  assert.equal(made.status, 0, String(made.stderr))
  const script = path('words.json')
  const names = ['One', 'two', 'three.']
  await writeFile(
    script,
    JSON.stringify(
      Array.from({ length: 60 }, (_, i) => ({
        text: names[i % 3],
        start: i + 0.1,
        end: i + 0.7,
        speaker: 'Speaker ' + Math.floor(i / 3),
      })),
    ),
  )
  const job = JSON.parse(run(['init', script, '--media', file]))
  const before = plan(job)
  const indices = before.tokens.flatMap((w, i) => (w.text === 'two' ? [i] : []))
  job.edits = [
    { op: 'cut', indices },
    { op: 'reorder', order: before.paragraphs.map((_, i) => i ^ 1) },
  ]
  const { clips, duration } = plan(job)
  assert.ok(clips.length > 30)
  const target = path('result.wav')
  run(['render', '-', '--media', file, '--out', target], job)
  const { stdout } = spawnSync('ffmpeg', ['-v', 'error', '-i', target, '-ac', '1', '-f', 'f32le', '-'], {
    maxBuffer: 1e8,
  })
  const pcm = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length))
  assert.equal(pcm.length, Math.round(duration * 48000))
  const level = (ms) => {
    let sum = 0
    const half = 24
    for (const { offset } of clips.slice(1)) {
      const at = Math.round((offset + ms / 1000) * 48000)
      for (let i = at - half; i < at + half; i++) sum += pcm[i] ** 2
    }
    return 10 * Math.log10(sum / (2 * half * (clips.length - 1)))
  }
  t.diagnostic(`${clips.length - 1} joins, reference ${level(120).toFixed(4)} dBFS`)
  for (const ms of [-8, -2, 0, 2, 8])
    t.diagnostic(`${ms} ms: ${(level(ms) - level(120)).toFixed(4)} dB relative to room tone`)
  for (const ms of [-8, -2, 0, 2, 8]) assert.ok(Math.abs(level(ms) - level(120)) < 1, ms + ': ' + level(ms))
})

/** Loudness and noise level of a finished file, measured by FFmpeg. */
function measured(file, from, to) {
  const { stderr } = spawnSync(
    'ffmpeg',
    [
      ...['-hide_banner', '-nostats', '-i', file],
      ...['-af', `ebur128,atrim=${from}:${to},astats=measure_perchannel=none`, '-f', 'null', '-'],
    ],
    { encoding: 'utf8' },
  )
  return {
    lufs: Number(/I:\s+(-?[\d.]+) LUFS\s+Threshold/.exec(stderr)?.[1]),
    rms: Number(/RMS level dB: (-?[\d.]+)/.exec(stderr)?.[1]),
  }
}

test('render --clean lowers the noise and evens out the loudness in one pass over the recording', async (t) => {
  const path = await temporary(t)
  const file = path('talk.mp3')
  // Three seconds of tone, one second of pause, over steady noise.
  const made = spawnSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=500:d=80:r=48000'],
    ...['-f', 'lavfi', '-i', 'anoisesrc=d=80:a=0.01:c=white:r=48000:seed=4'],
    ...['-filter_complex', "[0]volume='0.4*lt(mod(t,4),3)':eval=frame[a];[a][1]amix=normalize=0"],
    ...['-b:a', '192k', file],
  ])
  assert.equal(made.status, 0, String(made.stderr))
  const script = path('words.json')
  const words = Array.from({ length: 20 }, (_, i) => ({ text: 'Word' + i, start: 4 * i, end: 4 * i + 3 }))
  await writeFile(script, JSON.stringify(words))
  const job = JSON.parse(run(['init', script, '--media', file]))
  // Count how often the recording is opened.
  const log = path('ffmpeg.log')
  const real = spawnSync('which', ['ffmpeg'], { encoding: 'utf8' }).stdout.trim()
  await writeFile(path('ffmpeg'), `#!/bin/sh\necho start >> "${log}"\nexec "${real}" "$@"\n`)
  await chmod(path('ffmpeg'), 0o755)
  const env = { ...process.env, PATH: path('.') + delimiter + process.env.PATH }
  const plain = path('plain.wav')
  const clean = path('clean.wav')
  run(['render', '-', '--media', file, '--out', plain], job)
  const report = JSON.parse(
    run(['render', '-', '--media', file, '--out', clean, '--clean'], job, true, env),
  )
  assert.equal(report.noiseKept, 0)
  const [before, after] = [plain, clean].map((f) => ({
    word: measured(f, 40.5, 42.5),
    gap: measured(f, 43.3, 43.8),
  }))
  assert.ok(Math.abs(after.word.lufs + 16) < 0.6, String(after.word.lufs))
  const lowered = before.gap.rms - before.word.rms - (after.gap.rms - after.word.rms)
  assert.ok(lowered > 9, String(lowered))
  // 20 pauses and 8 windows are measured first. The rest is one pass and the encoder.
  const starts = (await readFile(log, 'utf8')).trim().split('\n').length
  assert.ok(starts < 40, 'FFmpeg was started ' + starts + ' times')
  assert.match(run(['plan', '-', '--clean'], job, false), /--clean/)
})

test('a decoder or encoder that crashes is reported instead of adding silence or waiting forever', async (t) => {
  const path = await temporary(t)
  const file = path('talk.wav')
  const sine = ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=500:d=6:r=48000', file]
  assert.equal(spawnSync('ffmpeg', sine).status, 0)
  const script = path('words.json')
  await writeFile(script, JSON.stringify([{ text: 'Hello.', start: 0, end: 6 }]))
  const job = JSON.parse(run(['init', script, '--media', file]))
  const real = spawnSync('which', ['ffmpeg'], { encoding: 'utf8' }).stdout.trim()
  const env = { ...process.env, PATH: path('.') + delimiter + process.env.PATH }
  for (const [end, crash] of [
    ['pipe:1', `"${real}" "$@" | head -c 800000; kill -SEGV $$`],
    ['pipe:0', 'head -c 800000 > /dev/null; kill -SEGV $$'],
  ]) {
    await writeFile(
      path('ffmpeg'),
      `#!/bin/sh\ncase "$*" in *${end}*) ${crash} ;; esac\nexec "${real}" "$@"\n`,
    )
    await chmod(path('ffmpeg'), 0o755)
    const out = path('out.wav')
    assert.match(run(['render', '-', '--media', file, '--out', out], job, false, env), /wordcut: ./, end)
    assert.equal((await readdir(path('.'))).includes('out.wav'), false)
  }
})

test('rough prints the same job as the SDK', () => {
  assert.deepEqual(JSON.parse(run(['rough', '-'], example)), roughCut(example))
})

test('init --listen marks voices without words, so a rough cut leaves them alone', async (t) => {
  const path = await temporary(t)
  const file = path('talk.wav')
  // Somebody talks from 6 to 8 s, but the transcript has no words there.
  const speech = 'between(t,0,2)+between(t,4,5)+between(t,6,8)+between(t,9,10)'
  const made = spawnSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=10:r=48000'],
    ...['-af', `volume='${speech}':eval=frame`, file],
  ])
  assert.equal(made.status, 0)
  const script = path('words.json')
  await writeFile(
    script,
    JSON.stringify([
      { text: 'Hello.', start: 0, end: 2 },
      { text: 'Yes.', start: 4, end: 5 },
      { text: 'Bye.', start: 9, end: 10 },
    ]),
  )
  const gaps = (...listen) => {
    const { applied, review } = JSON.parse(
      run(['rough', '-'], JSON.parse(run(['init', script, '--media', file, ...listen]))),
    )
    return [applied, review].map((list) => list.filter((s) => s.kind === 'gap').map((s) => s.start))
  }
  assert.deepEqual(gaps(), [[], [1, 3]])
  assert.deepEqual(gaps('--listen'), [[1], [3]])
  assert.match(run(['plan', script, '--listen'], undefined, false), /--listen/)
})

test('init --listen compares every clip of a rearranged project with its own recording', async (t) => {
  const path = await temporary(t)
  // Only the second recording has a voice in its pause.
  const files = ['a.wav', 'b.wav', 'c.wav', 'd.wav'].map((name, i) => {
    const talk = 'between(t,0,2)+between(t,5,6)' + (i === 1 ? '+between(t,2.8,4.2)' : '')
    const made = spawnSync('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi', '-i', `sine=f=${300 + 50 * i}:d=6:r=48000`],
      ...['-af', `volume='${talk}':eval=frame`, path(name)],
    ])
    assert.equal(made.status, 0)
    return path(name)
  })
  const script = path('words.json')
  await writeFile(
    script,
    JSON.stringify([
      { text: 'Hello.', start: 0, end: 2 },
      { text: 'Bye.', start: 5, end: 6 },
    ]),
  )
  const sources = files.map((f) => JSON.parse(run(['init', script, '--media', f])).sources[0])
  const doc = JSON.parse(exportEdit({ version: 1, sources: sources.slice(0, 3) }, 'edl'))
  // The clips play in the order a, b, c, but the list says a, d, c, b, and d is not used.
  const [a, b, c] = doc.assets
  const { name, sha256, duration } = sources[3]
  doc.assets = [a, { name, sha256, duration }, c, b]
  for (const span of doc.sequence) span.asset = [0, 3, 2][span.asset]
  const project = path('p.wordcut.json')
  await writeFile(project, JSON.stringify(doc))
  const media = files.flatMap((f) => ['--media', f])
  const job = JSON.parse(run(['init', project, ...media, '--listen']))
  const heard = plan(job).tokens.filter((w) => w.audible)
  assert.deepEqual(
    heard.map((w) => w.start),
    [8],
  )
  assert.deepEqual(
    job.sources.map((s) => s.name),
    ['a.wav', 'b.wav', 'c.wav'],
  )
})

test('batch cuts a folder of recordings, leaves doubtful pauses alone and continues after a failure', async (t) => {
  const path = await temporary(t)
  const folder = path('in')
  const out = path('out')
  await mkdir(folder)
  const words = [
    { text: 'Um,', start: 0, end: 0.5 },
    { text: 'hello', start: 0.6, end: 1 },
    { text: 'everyone.', start: 1, end: 2 },
    { text: 'We', start: 5, end: 5.4 },
    { text: 'begin.', start: 5.4, end: 6 },
    { text: 'Bye.', start: 9, end: 10 },
  ]
  // Speech is a tone. Somebody talks from 7 to 8.5 s, but the transcript has no words there.
  const speech = 'between(t,0,2)+between(t,5,6)+between(t,7,8.5)+between(t,9,10)'
  const make = (name) =>
    spawnSync('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=10:r=48000'],
      ...['-af', `volume='${speech}':eval=frame`, join(folder, name)],
    ])
  for (const name of ['one.wav', 'Two 第二集.mp3']) assert.equal(make(name).status, 0)
  await writeFile(join(folder, 'one.json'), JSON.stringify(words))
  await writeFile(join(folder, 'Two 第二集.json'), JSON.stringify(words))
  await writeFile(join(folder, 'three.srt'), '1\n00:00:00,000 --> 00:00:01,000\nNo recording\n')
  await writeFile(join(folder, 'notes.txt'), 'Not a transcript')
  const args = ['batch', folder, '--out', out, '--format', 'srt', '--format', 'fcpxml', '--render', 'mp3']
  const first = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 60000 })
  assert.equal(first.status, 1)
  const { done, failed, items } = JSON.parse(first.stdout)
  assert.deepEqual([done, failed], [2, 1])
  assert.deepEqual(
    items.map((i) => i.name),
    ['Two 第二集', 'one', 'three'],
  )
  assert.match(items[2].error, /recording/i)
  const [, one] = items
  assert.equal(one.before, 10)
  // The filler and the empty pause are cut. The pause with a voice is not.
  assert.ok(one.after < 7.6 && one.after > 6.5, String(one.after))
  assert.equal(one.review, 1)
  assert.deepEqual((await readdir(out)).sort(), [
    'Two 第二集.fcpxml',
    'Two 第二集.mp3',
    'Two 第二集.srt',
    'Two 第二集.wordcut.json',
    'one.fcpxml',
    'one.mp3',
    'one.srt',
    'one.wordcut.json',
  ])
  assert.doesNotMatch(await readFile(join(out, 'one.srt'), 'utf8'), /Um/)
  assert.match(await readFile(join(out, 'one.fcpxml'), 'utf8'), /one\.wav/)
  // The project keeps the warning for the person who checks it in Studio.
  const project = await readFile(join(out, 'one.wordcut.json'), 'utf8')
  const flagged = JSON.parse(project).tokens.filter((w) => w.audible)
  assert.deepEqual(
    flagged.map((w) => [w.start, w.deleted, w.keep]),
    [[6, false, undefined]],
  )
  const reopened = JSON.parse(
    run(['init', join(out, 'one.wordcut.json'), '--media', join(folder, 'one.wav')]),
  )
  assert.equal(plan(reopened).duration, one.after)
  // Running it again only does what is missing, and never replaces a file.
  await writeFile(join(out, 'one.srt'), 'edited by hand')
  await rm(join(out, 'Two 第二集.wordcut.json'))
  const second = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 60000 })
  const again = JSON.parse(second.stdout)
  assert.equal(again.items[1].skipped, true)
  assert.match(again.items[0].error, /exist/i)
  assert.equal(await readFile(join(out, 'one.srt'), 'utf8'), 'edited by hand')
  assert.ok((await readdir(out)).includes('Two 第二集.mp3'))
  assert.match(run(['batch', folder, '--out', folder], undefined, false), /another folder/i)
  assert.match(run(['batch', folder], undefined, false), /--out/)
  assert.match(run(['batch', folder, '--out', out, '--format', 'edl'], undefined, false), /--format txt/)
})

test('batch finishes interrupted and extended runs, and never writes into the source folder', async (t) => {
  const path = await temporary(t)
  const folder = path('in')
  const out = path('out')
  await mkdir(folder)
  const sine = ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=4:r=48000', join(folder, 'a.wav')]
  assert.equal(spawnSync('ffmpeg', sine).status, 0)
  await writeFile(join(folder, 'a.json'), JSON.stringify([{ text: 'Hello.', start: 0, end: 4 }]))
  const before = (await readdir(folder)).sort()
  const cut = (...more) => JSON.parse(run(['batch', folder, '--out', out, ...more]))
  // Naming a format twice is harmless.
  assert.equal(cut('--format', 'txt', '--format', 'txt').done, 1)
  assert.equal(cut('--format', 'txt').skipped, 1)
  // Another format for a finished recording comes from its project.
  const project = join(out, 'a.wordcut.json')
  const edited = JSON.parse(await readFile(project, 'utf8'))
  edited.tokens[0].text = 'Goodbye.'
  await writeFile(project, JSON.stringify(edited))
  await writeFile(join(out, 'a.txt'), 'edited by hand')
  const more = cut('--format', 'txt', '--format', 'srt', '--render', 'wav')
  assert.equal(more.done, 1)
  assert.deepEqual(more.items[0].files.map((f) => f.slice(out.length + 1)).sort(), ['a.srt', 'a.wav'])
  assert.match(await readFile(join(out, 'a.srt'), 'utf8'), /Goodbye/)
  assert.equal(await readFile(join(out, 'a.txt'), 'utf8'), 'edited by hand')
  assert.equal(cut('--format', 'srt', '--render', 'wav').skipped, 1)
  // Stopped while the sound is being rendered, then started again.
  await rm(out, { recursive: true })
  const real = spawnSync('which', ['ffmpeg'], { encoding: 'utf8' }).stdout.trim()
  await writeFile(
    path('ffmpeg'),
    `#!/bin/sh\ncase "$*" in *pipe:0*) kill -KILL $PPID ;; esac\nexec "${real}" "$@"\n`,
  )
  await chmod(path('ffmpeg'), 0o755)
  const args = [cli, 'batch', folder, '--out', out, '--format', 'txt', '--render', 'wav']
  const env = { ...process.env, PATH: path('.') + delimiter + process.env.PATH }
  assert.equal(spawnSync(process.execPath, args, { env, timeout: 60000 }).signal, 'SIGKILL')
  assert.equal(cut('--format', 'txt', '--render', 'wav').done, 1)
  assert.ok(['a.txt', 'a.wav', 'a.wordcut.json'].every((f) => existsSync(join(out, f))))
  // The same folder under another name.
  await symlink(folder, path('link'))
  assert.match(run(['batch', folder, '--out', path('link')], undefined, false), /another folder/i)
  assert.deepEqual((await readdir(folder)).sort(), before)
})

test('a fractional seek keeps the last visible picture without borrowing a frame after the cut', async (t) => {
  const path = await temporary(t)
  const media = path('flash.mp4')
  const script = path('flash.json')
  const out = path('ending.mp4')
  // At 30 fps, the final retained frame starts 5 ms before the flash.
  // Its midpoint belongs to that flash. The white frame after it is cut.
  const generated = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=black:size=80x96:rate=30:d=1.2',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=mono:d=1.2',
    '-vf',
    "drawbox=c=gray:t=fill:enable='eq(n,29)',drawbox=c=white:t=fill:enable='gte(n,30)'",
    '-c:v',
    'libx264',
    '-bf',
    '0',
    '-c:a',
    'aac',
    media,
  ])
  assert.equal(generated.status, 0, generated.stderr.toString())
  await writeFile(
    script,
    JSON.stringify([
      { text: 'Skip', start: 0, end: 0.028333 },
      { text: 'Keep', start: 0.028333, end: 1 },
      { text: 'Gone', start: 1, end: 1.2 },
    ]),
  )
  const job = JSON.parse(run(['init', script, '--media', media]))
  job.edits = [{ op: 'cut', indices: [0, 2] }]
  run(['render', '-', '--media', media, '--out', out, '--fps', '30'], job)
  const frames = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    out,
    '-vf',
    'scale=1:1,format=gray',
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    '-',
  ])
  assert.equal(frames.status, 0, frames.stderr.toString())
  assert.equal(frames.stdout.length, 29)
  assert.ok(frames.stdout.subarray(0, -1).every((x) => x < 5))
  const last = frames.stdout.at(-1)
  assert.ok(last > 105 && last < 150, 'Expected a gray last frame. Luma was ' + last)
})

test('a retained sliver with no picture cannot reveal the first excluded frame during decoder preroll', async (t) => {
  const path = await temporary(t)
  const media = path('sparse.mp4')
  const script = path('sparse.json')
  const out = path('sliver.mp4')
  const generated = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=black:size=80x96:rate=10:d=1',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=mono:d=1',
    '-vf',
    "drawbox=c=white:t=fill:enable='gte(n,1)'",
    '-c:v',
    'libx264',
    '-bf',
    '0',
    '-c:a',
    'aac',
    media,
  ])
  assert.equal(generated.status, 0, generated.stderr.toString())
  await writeFile(
    script,
    JSON.stringify([
      { text: 'Skip', start: 0, end: 0.04 },
      { text: 'Keep', start: 0.04, end: 0.08 },
      { text: 'Private', start: 0.08, end: 1 },
    ]),
  )
  const job = JSON.parse(run(['init', script, '--media', media]))
  job.edits = [{ op: 'cut', indices: [0, 2] }]
  run(['render', '-', '--media', media, '--out', out, '--fps', '30'], job)
  const frames = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    out,
    '-vf',
    'scale=1:1,format=gray',
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    '-',
  ])
  assert.equal(frames.status, 0, frames.stderr.toString())
  assert.equal(frames.stdout.length, 1)
  assert.ok(frames.stdout[0] < 5, 'A frame after the cut was visible')
})

test('MP4 and XML exclude source frames centered on a deleted word, also between two cuts', async (t) => {
  const path = await temporary(t)
  for (const [id, times, remove, painted, frames] of [
    ['half', [0, 1.86, 3.28, 11.28], [1], 'between(n,46,81)', 246],
    ['two', [0, 1, 1.424, 2.02, 3, 4], [1, 3], 'between(n,25,35)+between(n,50,74)', 65],
  ]) {
    const media = path(id + '.mp4'),
      words = path(id + '.json'),
      cut = path(id + '-edit.mp4')
    const generated = spawnSync('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:size=96x64:rate=25:d=' + times.at(-1),
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=mono:d=' + times.at(-1),
      '-vf',
      "drawbox=color=white:t=fill:enable='" + painted + "'",
      '-c:v',
      'libx264',
      '-bf',
      '0',
      '-c:a',
      'aac',
      media,
    ])
    assert.equal(generated.status, 0, generated.stderr.toString())
    await writeFile(
      words,
      JSON.stringify(times.slice(1).map((end, i) => ({ text: 'W' + i, start: times[i], end }))),
    )
    const job = JSON.parse(run(['init', words, '--media', media]))
    job.edits = [{ op: 'cut', indices: remove }]
    run(['render', '-', '--media', media, '--out', cut], job)
    const raw = (file) =>
      spawnSync('ffmpeg', [
        '-v',
        'error',
        '-i',
        file,
        '-an',
        '-vf',
        'scale=1:1,format=gray',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        '-',
      ])
    const reference = raw(media)
    assert.equal(reference.status, 0, reference.stderr.toString())
    assert.ok(reference.stdout.some((v) => v > 200))
    const output = raw(cut)
    assert.equal(output.status, 0, output.stderr.toString())
    const xml = run(['export', '-', '--format', 'xml'], job)
    assert.equal(Number(xml.match(/<duration>(\d+)<\/duration>/)?.[1]), frames)
    assert.equal(output.stdout.length, frames)
    assert.ok(
      output.stdout.every((v) => v < 40),
      'a deleted frame flashed in ' + id,
    )
    if (id === 'half') {
      // Changing the output clock cannot reinstate frame 46 from the 25 fps source.
      for (const fps of ['30', '50']) {
        const converted = path('converted-' + fps + '.mp4')
        run(['render', '-', '--media', media, '--out', converted, '--fps', fps], job)
        const decoded = raw(converted)
        assert.equal(decoded.status, 0, decoded.stderr.toString())
        assert.equal(decoded.stdout.length, Math.round(9.86 * Number(fps)))
        assert.equal(
          decoded.stdout.findIndex((v) => v > 40),
          -1,
          'a deleted source frame flashed at ' + fps + ' fps',
        )
      }
    }
  }
})

test('a VFR rounding hold repeats the displayed picture without seeking past its last packet', async (t) => {
  const { makeSource, readFrames } = await import('../scripts/video-clock.mjs')
  const path = await temporary(t)
  const file = makeSource(path('.'), 'vfr')
  const script = path('hold.json')
  await writeFile(
    script,
    JSON.stringify([
      { text: 'First', start: 0, end: 2.02 },
      { text: 'Cut', start: 2.02, end: 3.03 },
      { text: 'Last', start: 3.03, end: 12.012 },
    ]),
  )
  const job = JSON.parse(run(['init', script, '--media', file]))
  job.edits = [{ op: 'cut', indices: [1] }]
  const output = path('hold.mp4')
  // At 20 fps, the last of 220 frames repeats source position 239.
  // Its 11.95 s seek point is just after the final real packet at 11.945 s.
  run(['render', '-', '--media', file, '--out', output, '--fps', '20'], job)
  const frames = readFrames(output)
  assert.equal(frames.length, 220)
  assert.deepEqual(
    frames.slice(-2).map((x) => x.source),
    [358, 358],
  )
})

test('VFR, shifted picture and an audio tail keep their own packet times across edits', async (t) => {
  const path = await temporary(t)
  for (const [name, sourceRate, fps, start, end, mark, drop, shift, tail] of [
    ['left', 25, 30, 0.218, 0.52, 'between(n,5,12)', 20, 0, 0],
    ['right', 48, 25, 0.2, 0.537, 'between(n,10,25)', 40, 0, 0],
    ['delay', 25, 25, 0.225, 0.53, 'between(n,5,12)', -1, 0.01, 0],
    ['early', 25, 30, 0.21, 0.521, '0', 20, 0, 0.15],
    ['short', 25, 30, 0.22, 0.515, '0', -1, 0, 0.025],
    ['late', 25, 30, 0.22, 0.515, '0', -1, 0, 0.15],
    // Matroska may report only a container duration, including extra sound.
    ['mkv', 25, 30, 0.22, 0.515, '0', -1, 0, 0.15],
  ]) {
    const raw = path(name + (name === 'mkv' ? '-raw.mkv' : '-raw.mp4'))
    const encode = (...args) => {
      const r = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', ...args])
      assert.equal(r.status, 0, r.stderr.toString())
    }
    encode(
      '-f',
      'lavfi',
      '-i',
      'color=c=gray:size=96x64:rate=' + sourceRate + ':d=1',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=mono:d=' + (1 + tail),
      '-vf',
      "drawbox=color=white:t=fill:enable='" + mark + "',select='not(eq(n," + drop + "))'",
      '-c:v',
      'libx264',
      '-bf',
      '0',
      '-fps_mode',
      'vfr',
      '-c:a',
      name === 'mkv' ? 'pcm_s16le' : 'aac',
      raw,
    )
    const file = shift ? path(name + '-shift.mp4') : raw
    if (shift)
      encode(
        '-itsoffset',
        String(shift),
        '-i',
        raw,
        '-i',
        raw,
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-c',
        'copy',
        file,
      )
    const words = path(name + '.json')
    await writeFile(
      words,
      JSON.stringify([
        { text: 'Keep', start: 0, end: start },
        { text: 'Remove', start, end },
        { text: 'End', start: end, end: 1 + tail },
      ]),
    )
    const job = JSON.parse(run(['init', words, '--media', file]))
    job.edits = [{ op: 'cut', indices: [1] }]
    const out = path(name + '-out.mp4')
    run(['render', '-', '--media', file, '--out', out, '--fps', String(fps)], job)
    const decoded = spawnSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      out,
      '-vf',
      'scale=1:1,format=gray',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      '-',
    ])
    assert.equal(decoded.status, 0, decoded.stderr.toString())
    const pixels = decoded.stdout
    assert.equal(pixels.length, Math.round(plan(job).duration * fps), name)
    assert.equal(
      pixels.findIndex((v) => v > 200),
      -1,
      'excluded picture in ' + name,
    )
    const stop = tail && name !== 'short' ? Math.round((1 + start - end) * fps) : pixels.length
    assert.ok(
      pixels.subarray(0, stop).every((v) => v > 70),
      'early black in ' + name,
    )
    assert.ok(
      pixels.subarray(stop).every((v) => v < 10),
      'late picture in ' + name,
    )
  }
})
