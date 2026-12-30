import { MOVIE_OUTPUT } from '../src/movieProtocol'
import type { Readable } from 'node:stream'
import type { MovieTracks } from '../src/movieProtocol'
import { DECODER_DRIFT } from '../src/mp3Recovery'
import { frameAt, recordingRate, subFrameTail, type Rate } from '../src/frameRate'
import { pictureRuns } from '../src/exports'
import { picturePackets } from './picturePackets'
import { createReadStream } from 'node:fs'
import { lstat, link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { inputOptions, isStaged, savePart, type StagedSource, type MovieFormat } from './ffmpegInput'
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
  sample_aspect_ratio?: string
  avg_frame_rate: string
  time_base: string
  duration: string
  sample_rate: string
  channels: number
  start_time: string
  disposition?: { attached_pic?: number }
  side_data_list?: { rotation?: number }[]
}
export async function probe(file: string, format?: MovieFormat, tracks?: MovieTracks) {
  const { stdout } = await execute('ffprobe', [
    '-v',
    'error',
    ...inputOptions(format, file),
    '-show_entries',
    'stream=index,codec_type,width,height,sample_aspect_ratio,color_transfer,color_primaries,color_space,avg_frame_rate,time_base,start_time,duration,sample_rate,channels:stream_disposition=attached_pic:stream_side_data=rotation:format=start_time,duration',
    '-of',
    'json',
    file,
  ])
  const raw = JSON.parse(stdout) as { streams: Stream[]; format: { duration: string; start_time: string } }
  const sounds = raw.streams.filter((s) => s.codec_type === 'audio')
  const pictures = raw.streams.filter((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  if (format && (sounds.length !== (tracks?.audioCount ?? 1) || pictures.length !== (tracks?.videoCount ?? 1)))
    throw Error('source')
  const audio = sounds[(tracks?.audio ?? 1) - 1]
  if (!audio) throw new Error('An audio stream is required in ' + basename(file))
  const picture = pictures[(tracks?.video ?? 1) - 1]
  const duration = Number(raw.format.duration ?? audio.duration)
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Cannot determine media duration')
  const rotation = picture?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0
  const swap = Math.abs(rotation) % 180 === 90
  const [num, den] = picture?.avg_frame_rate.split('/').map(Number) ?? [0, 1]
  const [sw, sh] = picture?.sample_aspect_ratio?.split(':').map(Number) ?? []
  const ratio = format && sw > 0 && sh > 0 ? sw / sh : 1
  const display = Math.round((picture?.width ?? 0) * ratio)
  if (format && (!picture || !display || !picture.height || !Number.isFinite(ratio) ||
    picture.width * picture.height > 2304 * 1296 || Math.max(display, picture.height) > 4096 ||
    raw.streams.length > 16 || audio.channels > 8 || num / den > 120)) throw Error('codec')
  const video = picture
    ? {
        width: swap ? picture.height : display,
        height: swap ? display : picture.height,
        fps: num / den || 30,
      }
    : undefined
  const start = Math.max(0, (Number(picture?.start_time) || 0) - (Number(raw.format.start_time) || 0))
  return {
    file,
    audio,
    picture,
    zero: Number(raw.format.start_time) || 0,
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
async function identify(path: string, format?: MovieFormat, tracks?: MovieTracks, stage?: StagedSource) {
  const file = stage ? path : resolve(path)
  let sha256: string
  if (stage) {
    if (!format || !isStaged(path) || path !== stage.base + 'source.bin') throw Error('source')
    sha256 = stage.sha256
  } else {
    const h = createHash('sha256')
    for await (const chunk of createReadStream(file)) h.update(chunk)
    sha256 = h.digest('hex')
  }
  const result = await probe(file, format, tracks)
  return { ...result, format, metadata: { ...result.metadata, sha256 } }
}
type Original = Awaited<ReturnType<typeof identify>>
async function originals(paths: string[], refs?: { sha256?: string; duration?: number }[], format?: MovieFormat, tracks?: MovieTracks, stage?: StagedSource) {
  const files: Original[] = []
  for (const path of paths) files.push(await identify(path, format, tracks, stage))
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
  const sources = files.map((f) => decodeSound(f.file, f.audio.index, f.metadata.duration, f.format))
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
type Clip = {
  asset: number
  start: number
  offset: number
  kept: { start: number; end: number; offset: number }
  lead: number
  stop: number
  seek: number
  until: number
  frames: number
  hold: number
}
type Picture = { width: number; height: number; fps: number; rate: Rate; rec709: boolean }
const hdr = (s?: Stream) => s?.color_transfer === 'arib-std-b67' || s?.color_transfer === 'smpte2084'
// Convert HLG/PQ in linear light. Relabelling BT.2020 pixels as SDR would
// change their appearance without actually converting the transfer function.
const toSDR =
  'zscale=transfer=linear:npl=100,format=gbrpf32le,zscale=primaries=bt709,tonemap=tonemap=mobius:desat=2,zscale=transfer=bt709:matrix=bt709:range=tv,format=yuv420p,'

// The output clock assigns frame counts. Use the source packets to
// constrain both ends of each decoder, even when the rates seem equal.
async function constrainPictures(files: Original[], clips: Clip[], video: Picture, cut: boolean) {
  const groups = new Map<number, Clip[]>()
  for (const clip of clips) {
    const group = groups.get(clip.asset)
    if (group) group.push(clip)
    else groups.set(clip.asset, [clip])
  }
  const sample = (clip: Clip) => clip.start + 0.5 / video.fps
  for (const [index, group] of groups) {
    const source = files[index]
    const picture = source.metadata.picture
    if (!source.picture || !picture) continue
    const clock = await picturePackets(
      source.file,
      source.picture.index,
      source.zero,
      source.picture.time_base,
      picture.end,
      group.flatMap((c) => [c.kept.start, c.kept.end, sample(c)]),
      source.format,
    )
    for (const clip of group) {
      const { kept, offset, frames } = clip
      const first = clock.at(kept.start).edge
      const end = clock.at(kept.end).edge
      const active = clock.at(sample(clip)).active
      const seek = active >= first && active < end ? active : first
      clip.seek = Math.max(0, seek)
      clip.until = Math.min(clip.until, end)
      // Picture gaps are measured on the audio edit's cumulative clock.
      // Subtracting two independently rounded source times can be a frame off.
      const position = (t: number) => frameAt(kept.offset + t - kept.start, video.rate, cut) - offset
      clip.lead = picture.start <= kept.start ? 0 : Math.max(0, position(picture.start))
      // Preserve the last packet for a sub-frame tail only if the source
      // sample is inside it. The container duration may omit reordered frames.
      let stop = position(clock.last)
      const at = sample(clip) + stop / video.fps
      if (
        stop >= 0 &&
        stop < frames &&
        subFrameTail(source.metadata.duration, clock.last, video.fps) &&
        at >= clock.lastStart &&
        at < clock.last
      )
        stop++
      clip.stop = clock.last >= kept.end - 1e-7 ? frames : Math.min(frames, stop)
    }
  }
}

// Picture runs count frames. FFmpeg reports seconds within this batch.
export function videoProgress(firstFrame: number, fps: number, elapsed: number, total: number) {
  return .05 + .73 * Math.min(1, (firstFrame / fps + Math.max(0, elapsed)) / total)
}

// Decode bounded batches. Every input seeks independently, so a late cut does
// not require buffering the preceding hours or decoding intervening speech.
async function renderPictures(files: Original[], clips: Clip[], video: Picture, output: string, profile?: MovieProfile, firstFrame = 0, total = 1) {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-filter_complex_threads', profile ? '1' : '2']
  const filters: string[] = [],
    labels: string[] = []
  for (const [i, clip] of clips.entries()) {
    const file = files[clip.asset]
    args.push(
      '-threads',
      '1',
      ...inputOptions(file.format, file.file),
      '-ss',
      seconds(clip.seek),
      '-t',
      seconds(Math.max(0, clip.until - clip.seek) + 0.1),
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
    if (file.picture && picture && clip.until > clip.seek && clip.stop > clip.lead) {
      // Seek timestamps retain the time between the cut and the next real
      // frame. Cover that leading fraction only. Resetting all PTS to the
      // first packet can advance an entire VFR take by a missing frame.
      const delay = seconds(clip.lead / fps)
      // Sample at the centre of each output frame, as Studio does. Looking
      // only at the leading edge can lose an entire picture after a seek
      // that misses the next source frame by a few milliseconds.
      const phase = seconds(clip.seek - clip.start - 0.5 / fps)
      // Input seeks read ahead. Trim in source time before pinning the
      // first decoded frame, including clips shorter than one input frame.
      const until = seconds(clip.until - clip.seek)
      const pts = `if(eq(N,0),${delay}/TB,max(${delay}/TB,PTS+${phase}/TB))`
      const fit = profile ? '' : ':force_original_aspect_ratio=decrease:force_divisible_by=2'
      const tone = hdr(file.picture) ? toSDR : ''
      const color = video.rec709 ? ':out_color_matrix=bt709:out_range=tv' : ''
      filters.push(
        `[${i}:${file.picture.index}]trim=end=${until},setpts='${pts}',${tone}scale=${width}:${height}${fit}${color},setsar=1,format=yuv420p[fg${i}]`,
      )
      // The last packet can outlive the decoder. Hold only until the
      // measured picture end. Keep uncovered audio on the black background.
      const enabled =
        clip.lead || clip.stop < clip.frames ? `:enable='between(n,${clip.lead},${clip.stop - 1})'` : ''
      v += `[fg${i}]overlay=eof_action=repeat:repeatlast=1:x=(W-w)/2:y=(H-h)/2${enabled},`
    }
    // Clone the sampled output after the trim. This cannot read past the
    // retained interval or introduce a real picture in an audio-only tail.
    const hold = clip.hold ? `tpad=stop_mode=clone:stop=${clip.hold},` : ''
    filters.push(v + `trim=end_frame=${clip.frames},${hold}setpts=N/(${fps}*TB)[v${i}]`)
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
    profile ? '1' : '2',
    '-preset',
    profile ? 'ultrafast' : 'veryfast',
    '-crf',
    profile ? '25' : '18',
    ...(profile ? ['-maxrate', movieRate(profile.resolution, total) + 'k', '-bufsize', '1800k'] : []),
    '-pix_fmt',
    'yuv420p',
    ...(video.rec709
      ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv']
      : []),
    ...stripTags,
    ...(profile?.stage ? ['-f', 'matroska', 'pipe:3'] : [output]),
  )
  try {
    if (profile) {
      const task = spawn('ffmpeg', ['-nostats', '-stats_period', '2', '-progress', 'pipe:1', ...args], {
        stdio: ['ignore', 'pipe', 'pipe', profile.stage ? 'pipe' : 'ignore'],
      })
      let issue = ''
      task.stderr!.on('data', (text) => { issue = (issue + text).slice(-2000) })
      createInterface({ input: task.stdout! }).on('line', (line) => {
        if (!line.startsWith('out_time_us=')) return
        const at = Number(line.slice(12)) / 1e6
        if (Number.isFinite(at)) profile.progress(videoProgress(firstFrame, video.fps, at, total))
      })
      const done = new Promise<void>((ok, reject) => {
        task.once('error', reject)
        task.once('close', code => code === 0 ? ok() : reject(Error(issue || 'render')))
      })
      try {
        await Promise.all([done, profile.stage ? savePart(task.stdio[3] as Readable, output) : undefined])
      } catch (e) {
        task.kill('SIGKILL')
        throw e
      }
    } else await execute('ffmpeg', args)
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
  const sources = files.map((f) => decodeSound(f.file, f.audio.index, f.metadata.duration, f.format))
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

// Reserve room for continuous AAC, container tables and encoder variance.
// On the smallest worker only the verified final MP4 lives on local disk.
export function movieRate(resolution: 480 | 720, seconds: number) {
  return Math.min(resolution === 480 ? 900 : 1500, Math.floor(700 * 1024 ** 2 / 125 / seconds) - 128)
}

type MovieProfile = { stage?: StagedSource; tracks?: MovieTracks; format: MovieFormat; resolution: 480 | 720; progress: (fraction: number) => void }
export async function render(
  job: Job,
  paths: string[],
  out: string,
  { fps, clean = false, movie }: { fps?: number; clean?: boolean; movie?: MovieProfile } = {},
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
  const files = await originals(paths, job.sources, movie?.format, movie?.tracks, movie?.stage)
  const picture = files.find((f) => f.metadata.video)?.metadata.video
  const pictures = new Set(result.clips.map((c) => files[c.asset].picture).filter(Boolean))
  const rec709 =
    [...pictures].some(hdr) ||
    (pictures.size > 0 &&
      [...pictures].every(
        (p) => p?.color_transfer === 'bt709' && p.color_primaries === 'bt709' && p.color_space === 'bt709',
      ))
  if (ext === '.mp4' && !picture) throw new Error('MP4 needs a video source')
  const requested = movie ? Math.min(picture?.fps ?? 30, 30) : fps ?? picture?.fps ?? 30
  const scale = movie && picture
    ? Math.min(1, movie.resolution / Math.min(picture.width, picture.height),
        Math.floor(movie.resolution * 16 / 9 / 2) * 2 / Math.max(picture.width, picture.height))
    : 1
  if (ext === '.mp4' && !(requested >= 1 && requested <= 240))
    throw new Error('Choose a frame rate between 1 and 240')
  const rate = recordingRate(requested)
  const video =
    ext === '.mp4' && picture
      ? {
          rec709,
          width: even(picture.width * scale),
          height: even(picture.height * scale),
          rate,
          fps: rate.numerator / rate.denominator,
        }
      : undefined
  const dir = await mkdtemp(join(dirname(target), '.wordcut-'))
  try {
    const output = join(dir, 'result' + ext)
    if (!Math.round(result.duration * 48000)) throw new Error('Keep at least one audio sample at 48 kHz')
    const parts: string[] = []
    // Use Studio's cumulative picture clock, including explicit held frames.
    // The soundtrack remains sample-accurate and never repeats a picture's audio.
    const visible: Clip[] = []
    if (video) {
      const cuts = buildPlan(result.tokens, sequenceLength(result.sequence)).cuts
      const { runs, windows } = pictureRuns(
        result.clips,
        files.map((f) => f.metadata),
        result.duration,
        rate,
        cuts.length > 0,
      )
      if (!runs.length) throw new Error('Keep at least one video frame')
      for (const [i, { asset, source, length, offset }] of runs.entries()) {
        const prev = runs[i - 1]
        // The last packet may already have started at the seek point of a
        // repeated frame. Seeking again can yield an empty decoder and black.
        if (length === 1 && prev?.asset === asset && source === prev.source + prev.length - 1) {
          visible[visible.length - 1].hold++
          continue
        }
        const start = source / video.fps
        visible.push({
          asset,
          start,
          offset,
          kept: windows[i],
          frames: length,
          hold: 0,
          seek: start,
          until: (source + length) / video.fps,
          lead: 0,
          stop: length,
        })
      }
      await constrainPictures(files, visible, video, cuts.length > 0)
    }
    const batch = movie ? 1 : 12
    movie?.progress(.05)
    for (let start = 0; start < visible.length; start += batch) {
      const name = 'part' + start + '.mkv'
      const frame = visible[start]
      const path = movie?.stage ? movie.stage.base + name : join(dir, name)
      await renderPictures(files, visible.slice(start, start + batch), video!, path, movie, frame.offset, result.duration)
      // Pipe-written MKVs have no final index. Carry the exact run clocks
      // into the generated, server-only list. Never accept client URLs.
      parts.push(movie?.stage ? `file ${path}\nduration ${seconds((frame.frames + frame.hold) / video!.fps)}` : 'file ' + name)
    }
    const args: string[] = []
    if (video) {
      const list = join(dir, 'picture.txt')
      await writeFile(list, ['ffconcat version 1.0', ...parts, ''].join('\n'))
      // No B-frames in the intermediates. Restore a single frame clock.
      args.push(
        ...(movie?.stage ? ['-protocol_whitelist', 'file,http,tcp'] : []),
        ...['-f', 'concat', '-safe', movie?.stage ? '0' : '1', '-i', list, '-map', '1:v', '-c:v', 'copy', '-bsf:v'],
        `setts=ts=N/(${video.fps}*TB):duration=1/(${video.fps}*TB)`,
        // FFmpeg 5.1 evaluates setts in the Matroska input clock but can
        // mux at 16,000 Hz. Pin both sides to milliseconds on the worker.
        ...(movie ? ['-video_track_timescale', '1000'] : []),
      )
    }
    args.push('-map', '0:a', ...encoding(output).map(x => movie && x === '192k' ? '128k' : x), ...stripTags, ...(movie ? ['-fs', String(MOVIE_OUTPUT)] : []), output)
    const { mix, noisy, close } = await soundtrack(files, result, clean)
    try {
      await encodeSound(mix, args, movie ? n => movie.progress(.78 + .2 * n) : undefined)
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
        movie ? 'timing' : `Expected ${result.duration}s, decoded ${durations.join(' / ')}s. Audio/video duration check failed.`,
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
