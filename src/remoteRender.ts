import { makeTrack as defaultMakeTrack } from './media'
import { buildPlan, MIN_PAUSE, TIME_EPSILON, type Word } from './edl'
import { openDocument, type Track } from './project'
import { renderTrack } from './sequence'
import { renderAudio } from './exportAudio'
import { cleanTrack } from './cleanTrack'
import { wholePicture } from './framing'
import { cues } from './exports'
import { encodeWav } from './wav'
import {
  windows,
  readMono,
  whisperSamples,
  alignedWords,
  mergeWindow,
  markUnread,
  type AsrWindow,
  type Chunk,
} from './localAsrAudio'
import {
  encodeOverview,
  toBase64 as tag,
  fromBase64 as untag,
  BLOCK,
  MEDIA_SECONDS,
  MAX_OUTPUT,
  jobRequest,
  validateRenderDocument,
  type JobRequest,
} from './cloudProtocol'
import { recognitionText } from './recognitionText'
import { tr } from './i18n'

type RenderDeps = {
  encodeMp4?: typeof import('./videoExport').encodeMp4
  makeTrack?: typeof defaultMakeTrack
}

// Only the dedicated cloud page runs this module. It has no account state, persistent storage,
// user-supplied URLs or model credentials. Close the whole renderer after a single job.
export function createRenderEngine(deps?: RenderDeps) {
  const decodeTrack = deps?.makeTrack ?? defaultMakeTrack
  let job: JobRequest,
    tracks: Track[] = [],
    documentData: unknown
  let incoming: Uint8Array<ArrayBuffer>[] = [],
    ranges: AsrWindow[] = [],
    words: Word[] = []
  const unread: [number, number][] = []
  let output: Blob | undefined,
    offset = 0
  const protect =
    <A, T>(fn: (input: A) => T | Promise<T>, fallback = 'media') =>
    async (input: A) => {
      try {
        return { data: (await fn(input)) ?? null }
      } catch (e) {
        const reason = e instanceof Error ? e.message : ''
        return {
          error: ['limit', 'duration', 'source', 'timing', 'empty', 'codec', 'protocol'].includes(reason)
            ? reason
            : fallback,
        }
      }
    }

  return {
    init: protect((input: unknown) => {
      for (const t of tracks) t.buffer.dispose?.()
      job = jobRequest(input)
      incoming = []
      tracks = []
      ranges = []
      words = []
      unread.length = 0
      documentData = undefined
      output = undefined
      offset = 0
    }),
    write: protect((block: string) => {
      const data = untag(block)
      if (data.byteLength > BLOCK) throw Error('limit')
      incoming.push(data)
    }),
    prepare: protect(async () => {
      const content = new Blob(incoming)
      incoming = []
      let start = 0
      for (const { bytes, ext } of job.files) {
        const part = content.slice(start, start + bytes)
        if (part.size !== bytes) throw Error('source')
        start += bytes
        if (ext === 'json') {
          documentData = JSON.parse(await part.text())
          continue
        }
        const file = new File([part], 'recording.' + ext)
        const next = await decodeTrack(file)
        tracks.push(next)
        if (next.duration > MEDIA_SECONDS) throw Error('duration')
      }
      if (start !== content.size) throw Error('source')
      if (job.task === 'transcribe') {
        ranges = [...windows(0, tracks[0].duration)]
        return ranges.length
      }
      validateRenderDocument(documentData, !!job.burn)
      let opened
      try {
        opened = openDocument(documentData, tracks[0], tracks.slice(1))
      } catch {
        throw Error('source')
      }
      if (opened.partial) throw Error('source')
      tracks = tracks.map((t, i) => ({ ...t, duration: opened.assetDurations?.[i] ?? t.duration }))
      const track = renderTrack(tracks, opened.sequence)
      const plan = buildPlan(opened.tokens, track.duration)
      if (!plan.total) throw Error('empty')
      if (plan.total > MEDIA_SECONDS) throw Error('duration')
      const audio = renderAudio(track)
      try {
        const buffer =
          job.cleanup && (job.cleanup.noise || job.cleanup.loudness)
            ? (
                await cleanTrack(
                  audio.tracks,
                  { tokens: opened.tokens, sequence: opened.sequence, plan },
                  job.cleanup,
                )
              ).buffer
            : audio.buffer
        if (job.format === 'mp4') {
          if (!track.video) throw Error('codec')
          const encodeMp4 = deps?.encodeMp4 ?? (await import('./videoExport')).encodeMp4
          // Apply anonymous turns to captions only. A media break would
          // also change pre-roll and the edit clock.
          const rows = job.burn
            ? cues(
                opened.tokens.map((t) =>
                  'captionBreak' in t && t.captionBreak ? { ...t, breakBefore: true } : t,
                ),
                plan,
              )
            : []
          const burn = job.burn && rows.length ? { rows, style: { ...job.burn, names: false } } : undefined
          output = await encodeMp4(
            { ...track, buffer },
            plan,
            undefined,
            undefined,
            undefined,
            job.resolution,
            burn,
            undefined,
            job.framing ?? wholePicture,
            MAX_OUTPUT,
          )
        } else if (job.format === 'wav') {
          output = await encodeWav(
            buffer,
            plan.clips,
            undefined,
            undefined,
            undefined,
            undefined,
            MAX_OUTPUT,
          )
        } else output = await (await import('./mp3')).encodeMp3(buffer, plan.clips)
        if (!output.size || output.size > MAX_OUTPUT) throw Error('limit')
      } finally {
        audio.close()
      }
      return 0
    }, 'render'),
    samples: protect(async (i: number) => {
      const src = tracks[0].buffer
      const samples = whisperSamples(await readMono(src, ranges[i]), src.sampleRate)
      const duration = samples.length / 16000
      const wave = await encodeWav(
        {
          sampleRate: 16000,
          numberOfChannels: 1,
          duration,
          length: samples.length,
          peaks: new Float32Array(0),
          read: async (a, b) => [samples.slice(a, b)],
        },
        [{ start: 0, end: duration }],
      )
      return tag(new Uint8Array(await wave.arrayBuffer()))
    }),
    align: protect(({ i, chunks }: { i: number; chunks: Chunk[] }) => {
      const current = ranges[i]
      let last = current.start
      let point = false
      for (const chunk of chunks) {
        const [start, end] = chunk.timestamp
        // A zero-length piece can merge with either neighbour, but must
        // never split a real pause into two apparently safe short gaps.
        if (start === end) {
          point = true
          continue
        }
        if (point || chunk.reviewBefore) {
          if (current.start + start - last > MIN_PAUSE + TIME_EPSILON)
            unread.push([last, current.start + start])
          else chunk.unsure = true
        }
        point = false
        last = current.start + (end ?? start)
        if (chunk.reviewAfter) {
          if (current.end - last > MIN_PAUSE + TIME_EPSILON) unread.push([last, current.end])
          else chunk.unsure = true
        }
      }
      if (point && current.end - last > MIN_PAUSE + TIME_EPSILON) unread.push([last, current.end])
      const lost: number[] = []
      const block = alignedWords(chunks, current, tr('说话人 1', 'Speaker 1'), lost)
      for (const at of lost) unread.push([at, at])
      mergeWindow(words, block, current.from)
    }, 'timing'),
    finish: protect(async () => {
      if (job.task === 'render') return output?.size
      if (!words.length) throw Error('empty')
      const { hash, duration, buffer } = tracks[0]
      if (unread.length) markUnread(words, unread, 0, duration)
      return {
        hash,
        duration,
        overview: encodeOverview(buffer.peaks),
        words: await recognitionText(words, job.lang),
      }
    }),
    read: protect(async () => {
      if (!output || offset >= output.size) throw Error('source')
      const data = await output.slice(offset, offset + BLOCK).arrayBuffer()
      offset += data.byteLength
      return tag(new Uint8Array(data))
    }),
  }
}

Object.defineProperty(globalThis, 'wordcutRender', { value: createRenderEngine() })
