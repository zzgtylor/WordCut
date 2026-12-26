import { DECODER_DRIFT } from '../src/mp3Recovery'
import { frameAt, recordingRate, type Rate } from '../src/frameRate'
import { createReadStream } from 'node:fs'
import { lstat, link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createMixer } from '../src/mix'
import type { Track } from '../src/project'
import { renderTrack, sequenceLength } from '../src/sequence'
import { buildPlan, exportEdit, plan, type CutPlan, type Job } from '../src/sdk'
import { cleanTrack } from '../src/cleanTrack'
import { inspectGaps } from '../src/intake'
import { decodeSound, encodeSound, remembered } from './sound'

const execute = promisify(execFile)
// FFmpeg scopes these options to the next output. Strip private tags from
// each track and container, including intermediate batches and the final mux.
const stripTags = ['-map_metadata', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1']
type Stream = {
  index: number
  codec_type: string
  width: number
  height: number
  color_transfer?: string
  color_primaries?: string
  color_space?: string
  avg_frame_rate: string
  duration: string
  sample_rate: string
  channels: number
  start_time: string
  disposition?: { attached_pic?: number }
  side_data_list?: { rotation?: number }[]
}
async function probe(file: string) {
  const { stdout } = await execute('ffprobe', [
    '-v',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-show_entries',
    'stream=index,codec_type,width,height,color_transfer,color_primaries,color_space,avg_frame_rate,start_time,duration,sample_rate,channels:stream_disposition=attached_pic:stream_side_data=rotation:format=start_time,duration',
    '-of',
    'json',
    file,
  ])
  const raw = JSON.parse(stdout) as { streams: Stream[]; format: { duration: string; start_time: string } }
  const audio = raw.streams.find((s) => s.codec_type === 'audio')
  if (!audio) throw new Error('An audio stream is required in ' + basename(file))
  const picture = raw.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const duration = Number(raw.format.duration ?? audio.duration)
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Cannot determine media duration')
  const rotation = picture?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0
  const swap = Math.abs(rotation) % 180 === 90
  const [num, den] = picture?.avg_frame_rate.split('/').map(Number) ?? [0, 1]
  const video = picture
    ? {
        width: swap ? picture.height : picture.width,
        height: swap ? picture.width : picture.height,
        fps: num / den || 30,
      }
    : undefined
  const start = Math.max(0, (Number(picture?.start_time) || 0) - (Number(raw.format.start_time) || 0))
  return {
    file,
    audio,
    picture,
    metadata: {
      name: basename(file),
      duration,
      audio: { sampleRate: Number(audio.sample_rate), numberOfChannels: audio.channels },
      ...(video
        ? {
            video,
            picture: { start, end: Math.min(duration, start + (Number(picture?.duration) || duration)) },
          }
        : {}),
    },
  }
}
async function identify(path: string) {
  const file = resolve(path)
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk)
  const sha256 = h.digest('hex')
  const result = await probe(file)
  return { ...result, metadata: { ...result.metadata, sha256 } }
}
type Original = Awaited<ReturnType<typeof identify>>
async function originals(paths: string[], refs?: { sha256?: string; duration?: number }[]) {
  const files: Original[] = []
  for (const path of paths) files.push(await identify(path))
  if (!refs) return files
  const used = new Set<string>()
  const matching = refs.map((ref) => {
    const source = files.find((f) => f.metadata.sha256 === ref?.sha256)
    if (
      !source ||
      (ref.duration !== undefined && Math.abs(source.metadata.duration - ref.duration) > DECODER_DRIFT)
    )
      throw new Error('Provide matching original media for every source. Check SHA-256 and duration.')
    used.add(source.metadata.sha256)
    return source
  })
  if (files.some((f) => !used.has(f.metadata.sha256))) throw new Error('Unexpected media file')
  return matching
}

export async function initialize(script: string, paths: string[]): Promise<Job> {
  const text = (await readFile(script, 'utf8')).replace(/^\uFEFF/, '')
  const captions = /\.(srt|vtt)$/i.test(script)
  const data = captions ? undefined : JSON.parse(text)
  if (data?.format === 'wordcut-edl') {
    const files = await originals(paths, data.version === 5 ? data.assets : [data.audio])
    const job: Job = { version: 1, sources: files.map((f) => f.metadata), project: data }
    plan(job)
    return job
  }
  if (paths.length !== 1) throw new Error('Supply one --media for the word array or captions')
  const [file] = await originals(paths)
  const job: Job = {
    version: 1,
    sources: [{ ...file.metadata, ...(captions ? { captions: text } : { words: data }) }],
  }
  plan(job)
  return job
}

/** Listen for voices in pauses, as Studio does when it opens a recording.
 * The result is a project, because a word list has no place for the marks. */
export async function markVoices(job: Job, paths: string[]): Promise<Job> {
  const project = JSON.parse(exportEdit(job, 'edl'))
  // The project lists the recordings in the order of its clips, without unused ones.
  const all = await originals(paths, job.sources)
  const files = (project.assets as { sha256: string }[]).map((asset) =>
    all.find((f) => f.metadata.sha256 === asset.sha256)!,
  )
  const sources = files.map((f) => decodeSound(f.file, f.audio.index, f.metadata.duration))
  try {
    const tracks = sources.map((s) => ({ buffer: remembered(s), duration: s.duration }) as Track)
    project.tokens = await inspectGaps(project.tokens, renderTrack(tracks, project.sequence).buffer)
  } finally {
    sources.forEach((s) => s.dispose?.())
  }
  return { version: 1, listened: true, sources: files.map((f) => f.metadata), project }
}

const seconds = (time: number) => time.toFixed(9)
const even = (n: number) => Math.ceil(n / 2) * 2
type Clip = CutPlan['clips'][number] & { frames: number; samples: number }
type Picture = { width: number; height: number; fps: number; rate: Rate; rec709: boolean }
const hdr = (s?: Stream) => s?.color_transfer === 'arib-std-b67' || s?.color_transfer === 'smpte2084'
// Convert HLG/PQ in linear light. Relabelling BT.2020 pixels as SDR would
// change their appearance without actually converting the transfer function.
const toSDR =
  'zscale=transfer=linear:npl=100,format=gbrpf32le,zscale=primaries=bt709,tonemap=tonemap=mobius:desat=2,zscale=transfer=bt709:matrix=bt709:range=tv,format=yuv420p,'

// Decode bounded batches. Every input seeks independently, so a late cut does
// not require buffering the preceding hours or decoding intervening speech.
async function renderPictures(files: Original[], clips: Clip[], video: Picture, output: string) {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-filter_complex_threads', '2']
  const filters: string[] = [],
    labels: string[] = []
  for (const [i, clip] of clips.entries()) {
    const file = files[clip.asset]
    args.push(
      '-threads',
      '1',
      '-protocol_whitelist',
      'file,pipe',
      '-ss',
      seconds(clip.start),
      '-t',
      seconds(clip.samples / 48000 + 0.1),
      '-i',
      file.file,
    )
    // Preserve the speech clock and synthesize only the uncovered picture.
    const { width, height, fps } = video
    const frame = 'black' + i
    const duration = seconds((clip.frames + 1) / fps)
    filters.push(`color=c=black:s=${width}x${height}:r=${fps}:d=${duration},format=yuv420p[${frame}]`)
    let v = `[${frame}]`
    const picture = file.metadata.picture
    if (file.picture && picture && clip.end > picture.start && clip.start < picture.end) {
      // Seek timestamps retain the time between the cut and the next real
      // frame. Cover that leading fraction only. Resetting all PTS to the
      // first packet can advance an entire VFR take by a missing frame.
      const delay = seconds(Math.max(0, picture.start - clip.start))
      // Sample at the centre of each output frame, as Studio does. Looking
      // only at the leading edge can lose an entire picture after a seek
      // that misses the next source frame by a few milliseconds.
      const phase = seconds(clip.offset - (frameAt(clip.offset, video.rate) + 0.5) / fps)
      // Input seeks read ahead. Trim in source time before pinning the
      // first decoded frame, including clips shorter than one input frame.
      const until = seconds(clip.end - clip.start)
      const pts = `if(eq(N,0),${delay}/TB,max(${delay}/TB,PTS+${phase}/TB))`
      const tone = hdr(file.picture) ? toSDR : ''
      const color = video.rec709 ? ':out_color_matrix=bt709:out_range=tv' : ''
      filters.push(
        `[${i}:${file.picture.index}]trim=end=${until},setpts='${pts}',${tone}scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2${color},setsar=1,format=yuv420p[fg${i}]`,
      )
      // A VFR stream can signal EOF before its last picture has finished
      // displaying. Hold it only through the measured picture interval.
      // Quantize on the global clock so an audio-only tail stays black.
      const pictureEnd = clip.offset + (Math.min(picture.end, clip.end) - clip.start)
      const stop = frameAt(pictureEnd, video.rate) - frameAt(clip.offset, video.rate)
      const center = 'x=(W-w)/2:y=(H-h)/2'
      if (stop >= clip.frames) {
        v += `[fg${i}]overlay=eof_action=repeat:repeatlast=1:${center},`
      } else {
        // With reordered frames the declared track may end before the
        // last decoded picture. After stop, pass through only real frames,
        // never the synthetic hold. Both branches share the same decoder.
        // Beyond the declared end, accept a real frame that still covers
        // the leading edge. Its midpoint may already be outside the track.
        filters.push(`[fg${i}]split[hold${i}][edge${i}]`)
        filters.push(`[edge${i}]setpts=PTS+${seconds(0.5 / fps)}/TB[live${i}]`)
        filters.push(
          `${v}[hold${i}]overlay=eof_action=repeat:repeatlast=1:enable='lt(n,${stop})':${center}[base${i}]`,
        )
        v = `[base${i}][live${i}]overlay=eof_action=pass:repeatlast=0:enable='gte(n,${stop})':${center},`
      }
    }
    filters.push(v + `trim=end_frame=${clip.frames},setpts=N/(${fps}*TB)[v${i}]`)
    labels.push(`[v${i}]`)
  }
  // The black overlay base has no transfer or primaries. Attach those to
  // the converted frames as well as the encoder, including after concat.
  const color = video.rec709
    ? ',setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=limited'
    : ''
  filters.push(
    labels.join('') + `concat=n=${labels.length}:v=1:a=0,settb=expr=1/${video.fps},setpts=N${color}[video]`,
  )
  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[video]',
    '-r',
    String(video.fps),
    '-bf',
    '0',
    '-c:v',
    'libx264',
    '-threads',
    '2',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    ...(video.rec709
      ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv']
      : []),
    ...stripTags,
    output,
  )
  try {
    await execute('ffmpeg', args)
  } catch (error) {
    if (
      clips.some((c) => hdr(files[c.asset].picture)) &&
      error instanceof Error &&
      /No such filter.*(?:zscale|tonemap)/i.test(error.message)
    )
      throw new Error(
        'HDR to SDR requires FFmpeg with zscale and tonemap. Export an XML timeline to keep the HDR originals.',
      )
    throw error
  }
}
/** The same mixer as in Studio. FFmpeg only decodes and encodes. */
async function soundtrack(files: Original[], { sequence, tokens }: CutPlan, clean: boolean) {
  const sources = files.map((f) => decodeSound(f.file, f.audio.index, f.metadata.duration))
  const close = () => sources.forEach((s) => s.dispose?.())
  const tracks = sources.map(
    (source) => ({ buffer: clean ? remembered(source) : source, duration: source.duration }) as Track,
  )
  const cuts = buildPlan(tokens, sequenceLength(sequence))
  let { buffer } = renderTrack(tracks, sequence)
  let noisy = 0
  if (clean) {
    try {
      // Somebody who talks in a pause without words is not background noise.
      const all = tokens.map((t) => ({ ...t, deleted: false }))
      const checked = await inspectGaps(all, buffer)
      const how = { noise: true, loudness: true }
      ;({ buffer, noisy } = await cleanTrack(tracks, { tokens: checked, sequence, plan: cuts }, how))
    } catch (error) {
      close()
      throw error
    }
  }
  return { mix: createMixer(buffer, cuts.clips), noisy, close }
}
function encoding(out: string) {
  switch (extname(out).toLowerCase()) {
    case '.wav':
      return ['-c:a', 'pcm_s16le', '-rf64', 'auto']
    case '.mp3':
      return ['-c:a', 'libmp3lame', '-b:a', '192k']
    default:
      return ['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart']
  }
}

export async function render(
  job: Job,
  paths: string[],
  out: string,
  { fps, clean = false }: { fps?: number; clean?: boolean } = {},
) {
  const target = resolve(out),
    ext = extname(out).toLowerCase()
  if (!['.wav', '.mp3', '.m4a', '.mp4'].includes(ext)) throw new Error('Choose WAV, MP3, M4A or MP4')
  if (
    await lstat(target).then(
      () => true,
      (e) => {
        if (e.code === 'ENOENT') return false
        throw e
      },
    )
  )
    throw new Error('Output already exists')
  const result = plan(job)
  const files = await originals(paths, job.sources)
  const picture = files.find((f) => f.metadata.video)?.metadata.video
  const pictures = new Set(result.clips.map((c) => files[c.asset].picture).filter(Boolean))
  const rec709 =
    [...pictures].some(hdr) ||
    (pictures.size > 0 &&
      [...pictures].every(
        (p) => p?.color_transfer === 'bt709' && p.color_primaries === 'bt709' && p.color_space === 'bt709',
      ))
  if (ext === '.mp4' && !picture) throw new Error('MP4 needs a video source')
  const requested = fps ?? picture?.fps ?? 30
  if (ext === '.mp4' && !(requested >= 1 && requested <= 240))
    throw new Error('Choose a frame rate between 1 and 240')
  const rate = recordingRate(requested)
  const video =
    ext === '.mp4' && picture
      ? {
          rec709,
          width: even(picture.width),
          height: even(picture.height),
          rate,
          fps: rate.numerator / rate.denominator,
        }
      : undefined
  const dir = await mkdtemp(join(dirname(target), '.wordcut-'))
  try {
    const output = join(dir, 'result' + ext)
    // Round the running output clock once at each boundary. Never round
    // each clip's duration separately, even across intermediate files.
    const clips = result.clips.map((clip, i) => {
      const end = result.clips[i + 1]?.offset ?? result.duration
      const samples = Math.round(end * 48000) - Math.round(clip.offset * 48000)
      return { ...clip, frames: video ? frameAt(end, rate) - frameAt(clip.offset, rate) : 0, samples }
    })
    if (!clips.some((c) => c.samples)) throw new Error('Keep at least one audio sample at 48 kHz')
    if (video && !clips.some((c) => c.frames)) throw new Error('Keep at least one video frame')
    const parts: string[] = []
    const visible = video ? clips.filter((c) => c.frames) : []
    for (let start = 0; start < visible.length; start += 12) {
      const name = 'part' + start + '.mkv'
      await renderPictures(files, visible.slice(start, start + 12), video!, join(dir, name))
      parts.push(name)
    }
    const args: string[] = []
    if (video) {
      const list = join(dir, 'picture.txt')
      await writeFile(list, ['ffconcat version 1.0', ...parts.map((p) => 'file ' + p), ''].join('\n'))
      // No B-frames in the intermediates. Restore a single frame clock.
      args.push(
        ...['-f', 'concat', '-safe', '1', '-i', list, '-map', '1:v', '-c:v', 'copy', '-bsf:v'],
        `setts=ts=N/(${video.fps}*TB):duration=1/(${video.fps}*TB)`,
      )
    }
    args.push('-map', '0:a', ...encoding(output), ...stripTags, output)
    const { mix, noisy, close } = await soundtrack(files, result, clean)
    try {
      await encodeSound(mix, args)
    } finally {
      close()
    }
    const decoded = await probe(output)
    const durations = [Number(decoded.audio.duration ?? decoded.metadata.duration)]
    if (video) durations.push(Number(decoded.picture?.duration))
    if (
      durations.some(
        (d) =>
          !Number.isFinite(d) ||
          Math.abs(d - result.duration) > Math.max(0.05, video ? 1.5 / video.fps : 0),
      )
    )
      throw new Error(
        `Expected ${result.duration}s, decoded ${durations.join(' / ')}s. Audio/video duration check failed.`,
      )
    // Link in the destination directory so an interrupted render cannot publish
    // a partial file, or replace an existing output created during rendering.
    await link(output, target)
    return {
      file: target,
      duration: decoded.metadata.duration,
      clips: result.clips.length,
      // Recordings without enough silence to measure their background.
      ...(clean ? { noiseKept: noisy } : {}),
    }
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
