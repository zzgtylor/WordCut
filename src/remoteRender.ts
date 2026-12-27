import { makeTrack } from './media'
import { buildPlan, type Word } from './edl'
import { openDocument, type Track } from './project'
import { renderTrack } from './sequence'
import { renderAudio } from './exportAudio'
import { encodeWav } from './wav'
import {
  windows,
  readMono,
  whisperSamples,
  alignedWords,
  mergeWindow,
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
  type JobRequest,
} from './cloudProtocol'
import { recognitionText } from './recognitionText'
import { tr } from './i18n'

// Only the dedicated cloud page runs this module. It has no account state, persistent storage,
// user-supplied URLs or model credentials. Close the whole renderer after a single job.
let job: JobRequest,
  tracks: Track[] = [],
  documentData: unknown
let incoming: Uint8Array<ArrayBuffer>[] = [],
  ranges: AsrWindow[] = [],
  words: Word[] = []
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
        error: ['limit', 'duration', 'source', 'timing', 'empty', 'codec'].includes(reason)
          ? reason
          : fallback,
      }
    }
  }

const engine = {
  init: protect((input: unknown) => {
    for (const t of tracks) t.buffer.dispose?.()
    job = jobRequest(input)
    incoming = []
    tracks = []
    ranges = []
    words = []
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
      const next = await makeTrack(file)
      tracks.push(next)
      if (next.duration > MEDIA_SECONDS) throw Error('duration')
    }
    if (start !== content.size) throw Error('source')
    if (job.task === 'transcribe') {
      ranges = [...windows(0, tracks[0].duration)]
      return ranges.length
    }
    if (!documentData || (documentData as { format?: string }).format !== 'wordcut-edl')
      throw Error('source')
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
    const { buffer, close } = renderAudio(track)
    try {
      if (job.format === 'mp4') {
        if (!track.video) throw Error('codec')
        const { encodeMp4 } = await import('./videoExport')
        output = await encodeMp4(
          { ...track, buffer },
          plan,
          undefined,
          undefined,
          undefined,
          job.resolution,
          undefined,
          undefined,
          undefined,
          MAX_OUTPUT,
        )
      } else if (job.format === 'wav') {
        output = await encodeWav(buffer, plan.clips, undefined, undefined, undefined, undefined, MAX_OUTPUT)
      } else output = await (await import('./mp3')).encodeMp3(buffer, plan.clips)
      if (!output.size || output.size > MAX_OUTPUT) throw Error('limit')
    } finally {
      close()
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
    const block = alignedWords(chunks, current, tr('说话人 1', 'Speaker 1'))
    mergeWindow(words, block, current.from)
  }, 'timing'),
  finish: protect(async () => {
    if (job.task === 'render') return output?.size
    if (!words.length) throw Error('empty')
    const { hash, duration, buffer } = tracks[0]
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
Object.defineProperty(globalThis, 'wordcutRender', { value: engine })
