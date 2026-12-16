// Synthetic calibration target with encoded frame numbers and matching flash/tone bursts.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

export const step = 1001 / 30000
const pulses = [27, 75, 168, 225, 324]
export const words = ['Start.', 'Drop one.', 'Middle.', 'Drop two.', 'End.'].map((text, i) => ({
  text,
  speaker: 'Clock',
  start: [0, 60, 105, 210, 255][i] * step,
  end: [60, 105, 210, 255, 360][i] * step,
}))
const ff = (...args) =>
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1', ...args], {
    maxBuffer: 40 * 1024 * 1024,
  })
export function makeSource(dir, mode) {
  const path = join(dir, mode + '.mp4')
  const rotated = mode === 'rotated'
  // A phone can timestamp the second AAC packet much later than the end
  // of the first 1024 decoded samples. Place it at sample 4539 here. Move
  // the tones earlier in the input so they still coincide with the flashes
  // on the container clock, accounting for the encoder's priming packet.
  const lead = mode === 'aac-gap' ? 4539 : 0
  const delay = lead / 48000
  const flashes = pulses.map((f) => 'between(n,' + f + ',' + (f + 5) + ')').join('+')
  const sounds = pulses
    .map((f) => 'between(t,' + (f * step - delay) + ',' + ((f + 6) * step - delay) + ')')
    .join('+')
  // Binary index at the top and a permanent white strip at the bottom reveal
  // cuts, repeated frames, flips and rotation. The centre flashes with the tone.
  const filter = [
    ...Array.from(
      { length: 9 },
      (_, i) => 'drawbox=' + i * 20 + ":0:20:40:white:fill:enable='mod(floor(n/" + 2 ** i + "),2)'",
    ),
    'drawbox=0:280:180:40:white:fill',
    "drawbox=0:100:180:120:white:fill:enable='" + flashes + "'",
    ...(mode === 'vfr' ? ["select='if(lt(mod(n,60),30),1,not(mod(n,2)))'"] : []),
    ...(rotated ? ['transpose=clock'] : []),
  ]
  const input = rotated ? join(dir, 'landscape.mp4') : path
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=black:s=180x320:r=30000/1001:d=12.012',
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0.6*sin(2*PI*800*t)*(" + sounds + ")':s=48000:d=" + (12.012 - delay),
    '-vf',
    filter.join(','),
    '-fps_mode',
    'vfr',
    '-c:v',
    'libx264',
    '-crf',
    '13',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '1',
    '-g',
    '30',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    ...(lead ? ['-bsf:a', "setts=ts='if(eq(N,0),0,TS+" + lead + ")'"] : []),
    input,
  )
  if (lead) {
    const probe = execFileSync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'a:0',
      '-show_entries',
      'packet=pts',
      '-of',
      'json',
      input,
    ])
    const { packets } = JSON.parse(probe)
    assert.deepEqual(
      packets.slice(0, 3).map((p) => p.pts),
      [0, lead, lead + 1024],
    )
  }
  if (rotated) ff('-display_rotation', '90', '-i', input, '-c', 'copy', path)
  return path
}
export function readFrames(file) {
  const probed = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'frame=best_effort_timestamp_time:stream=width,height,avg_frame_rate:stream_side_data=rotation',
      '-of',
      'json',
      file,
    ]),
  )
  const { width, height, side_data_list = [] } = probed.streams[0]
  const rotated = side_data_list.some((d) => Math.abs(d.rotation) === 90)
  assert.deepEqual(rotated ? [height, width] : [width, height], [180, 320])
  const raw = ff(
    '-i',
    file,
    '-vf',
    'scale=18:32',
    '-fps_mode',
    'passthrough',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    'pipe:1',
  )
  assert.equal(raw.length, probed.frames.length * 18 * 32)
  return probed.frames.map((f, i) => {
    const index = i * 18 * 32
    assert.ok(raw[index + 30 * 18 + 9] > 180, 'orientation reference missing on frame ' + i)
    let source = 0
    for (let bit = 0; bit < 9; bit++) if (raw[index + 18 + bit * 2] > 128) source += 2 ** bit
    return { source, at: Number(f.best_effort_timestamp_time), flash: raw[index + 16 * 18 + 9] > 128 }
  })
}
export function measure(file, expected, kind, mode) {
  const rows = readFrames(file)
  const pulsesAt = rows.filter((f, i) => f.flash && !rows[i - 1]?.flash).map((f) => f.at)
  const audio = ff('-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1')
  const tones = []
  for (let i = 0; i < audio.length; i += 2) {
    const t = i / 96000
    if (Math.abs(audio.readInt16LE(i)) > 6000 && (!tones.length || t - tones.at(-1) > 0.4)) tones.push(t)
  }
  const fps = (rows.length - 1) / rows.at(-1).at
  const clocks = expected.clips.map(({ offset, start }, i) => offset + [27, 168, 324][i] * step - start)
  const skew = pulsesAt.map((v, i) => Math.abs(v - tones[i]) * 1000)
  const drift = tones.map((v, i) => Math.abs(v - clocks[i]) * 1000)
  const centres = expected.clips.map(({ start, end, offset }) => {
    const mid = rows[Math.round((offset + (end - start) / 2) * fps)]
    return mid.source
  })
  const report = {
    mode,
    kind,
    frames: rows.length,
    fps: +fps.toFixed(3),
    first: rows[0].source,
    centres,
    last: rows.at(-1).source,
    flashes: pulsesAt,
    tones,
    maxSkewMs: +Math.max(...skew).toFixed(2),
    audioDriftMs: +Math.max(...drift).toFixed(2),
  }
  console.log(JSON.stringify(report))
  assert.equal(tones.length, 3)
  assert.equal(pulsesAt.length, 3)
  assert.ok(Math.max(...drift) < 25, 'audio onset drift')
  assert.ok(Math.max(...skew) < 1000 / fps + 1, 'A/V skew exceeds one output frame')
  assert.ok(Math.abs(audio.length / 96000 - expected.duration) < 0.03)
  assert.ok(Math.abs(rows.length / fps - expected.duration) < 1 / fps + 0.001)
  assert.ok(rows[0].source <= 1 && rows.at(-1).source >= 357 && rows.at(-1).source <= 359)
  for (const [i, clip] of expected.clips.entries())
    assert.ok(Math.abs(centres[i] - (clip.start + clip.end) / step / 2) <= 2)
}
