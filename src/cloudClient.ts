import {
  BLOCK,
  MAX_OUTPUT,
  MAX_DOCUMENT,
  MAX_SOURCES,
  LIMIT,
  JOB_SECONDS,
  MEDIA_SECONDS,
  fileSpec,
  jobRequest,
  sendBlocks,
  readOverview,
  validateRenderDocument,
  type CloudCaptionStyle,
  type JobRequest,
  type RenderType,
} from './cloudProtocol'
import type { Framing } from './framing'
import type { Cleanup } from './cleanTrack'
import { cleanCaptionText } from './captionWrap'
import type { CaptionStyle } from './captionStyle'
import { type Token, type Word } from './edl'
import { activeSources, canArchive } from './cloudProject'
import { inspectGaps } from './intake'
import { DECODER_DRIFT } from './mp3Recovery'
import { openDocument, projectData, type Track } from './project'

export type VoiceLanguage = 'zh' | 'en' | 'auto'
export type CloudRenderOptions = {
  framing?: Framing
  cleanup?: Cleanup
  burn?: CaptionStyle
  captionConsent?: boolean
}
export type CloudProgress = {
  stage: 'connecting' | 'waiting' | 'uploading' | 'processing' | 'downloading'
  fraction?: number
  seconds?: number
}
export type CloudResult =
  { file: Blob } | { transcript: { hash: string; words: Word[]; duration: number; peaks?: Float32Array } }
type Input = { request: JobRequest; files: Blob[] }
export function cloudInput(file: File, lang: VoiceLanguage): Input {
  if (file.size > LIMIT) throw Error('limit')
  const request = jobRequest({ task: 'transcribe', lang, files: [fileSpec(file)] })
  return { request, files: [file] }
}

export function renderDocument(track: Track, tokens: Token[], wantCaptions: boolean, maxSeconds: number) {
  const { assets: originals, sequence: spans } = activeSources(track)
  if (originals.length > MAX_SOURCES) throw Error('sources')
  if (!canArchive(track, originals)) throw Error('source')
  if (originals.some((t) => t.duration > maxSeconds)) throw Error('duration')
  let previousSpeaker: string | undefined
  const clean = tokens.map((t): Token => {
    const keepCaption = wantCaptions && t.kind === 'word' && !t.deleted && !t.mediaOnly
    // A turn boundary is sufficient. Keep speaker identity and even the
    // relationship between nonadjacent turns out of the render document.
    const speaker = keepCaption ? cleanCaptionText(t.speaker) : undefined
    const newTurn = keepCaption && previousSpeaker !== undefined && previousSpeaker !== speaker
    if (keepCaption) previousSpeaker = speaker
    const text =
      t.kind !== 'word'
        ? ''
        : keepCaption
          ? t.text.replace(/[\r\n]+/g, ' ').trim() || 'x'
          : 'x'
    return {
      kind: t.kind,
      text,
      speaker: '1',
      deleted: t.deleted,
      start: t.start,
      end: t.end,
      protected: t.protected,
      reviewBefore: t.reviewBefore,
      audible: t.audible,
      keep: t.keep,
      keepSide: t.keepSide,
      breakBefore: t.breakBefore,
      leadIn: t.leadIn,
      mediaOnly: t.mediaOnly,
      waveCut: t.waveCut,
      trim: t.trim && { left: t.trim.left, right: t.trim.right, keep: t.trim.keep },
      ...(newTurn ? { captionBreak: true } : {}),
      ...(keepCaption && t.spaceBefore !== undefined ? { spaceBefore: t.spaceBefore } : {}),
    }
  })
  const assets = originals.map((t) => ({
    title: '',
    name: 'source',
    hash: t.hash,
    duration: t.duration,
  }))
  const sequence = spans ?? [{ asset: 0, start: 0, end: track.duration }]
  const docText = projectData({ ...assets[0], assets, sequence }, clean)
  validateRenderDocument(JSON.parse(docText), wantCaptions, maxSeconds)
  const media = originals.map((t) => t.file)
  return { docText, media }
}

// By default, the renderer only receives file hashes, timings and cuts with all text redacted.
// Only an explicit informed opt-in for MP4 burned-in captions includes retained non-deleted words;
// deleted words, speaker names, chapters, corrections, filenames and history are never sent.
export function remoteEdit(
  track: Track,
  tokens: Token[],
  format: RenderType,
  resolution: 480 | 720 | 1080,
  options?: CloudRenderOptions,
): Input {
  if (options?.burn) {
    if (format !== 'mp4') throw Error('media')
    if (options.captionConsent !== true) throw Error('consent')
  }
  if (options?.framing && format !== 'mp4') throw Error('media')
  const wantCaptions = format === 'mp4' && !!options?.burn && options.captionConsent === true
  const { docText, media } = renderDocument(track, tokens, wantCaptions, MEDIA_SECONDS)
  const doc = new Blob([docText])
  if (doc.size > MAX_DOCUMENT) throw Error('document')
  if (media.reduce((n, f) => n + f.size, doc.size) > LIMIT) throw Error('limit')
  const burn: CloudCaptionStyle | undefined =
    wantCaptions && options?.burn
      ? {
          theme: options.burn.theme,
          size: options.burn.size,
          position: options.burn.position,
          names: false,
          ...(options.burn.safe !== undefined ? { safe: options.burn.safe } : {}),
        }
      : undefined
  const request = jobRequest({
    task: 'render',
    files: [{ ext: 'json', bytes: doc.size }, ...media.map(fileSpec)],
    format,
    resolution,
    ...(options?.framing ? { framing: options.framing } : {}),
    ...(options?.cleanup ? { cleanup: options.cleanup } : {}),
    ...(burn ? { burn } : {}),
  })
  return { request, files: [doc, ...media] }
}

const types = { mp4: 'video/mp4', wav: 'audio/wav', mp3: 'audio/mpeg' }
function connect() {
  const url = new URL('/api/cloud/run', location.href)
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1')
    throw Error('network')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return new WebSocket(url)
}

// One outstanding frame per acknowledgement. Never reconnect or replay a media upload.
export async function runCloud(
  { request, files }: Input,
  signal: AbortSignal,
  report: (s: CloudProgress) => void,
  open = connect,
) {
  signal.throwIfAborted()
  report({ stage: 'connecting' })
  const socket = open()
  socket.binaryType = 'arraybuffer'
  return new Promise<CloudResult>((resolve, reject) => {
    const parts: ArrayBuffer[] = []
    let size = 0,
      received = 0
    let closed = false
    let phase: 'start' | 'upload' | 'prepare' | 'work' | 'download' = 'start'
    let ack: (() => void) | undefined
    const stop = (error?: unknown, result?: CloudResult) => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      ack?.()
      ack = undefined
      try {
        if (error && socket.readyState === 1) socket.send('cancel')
        socket.close()
      } catch {
        /* the transport already closed */
      }
      if (result) resolve(result)
      else reject(error)
    }
    const cancel = () => stop(signal.reason)
    const timer = setTimeout(() => stop(Error('timeout')), (JOB_SECONDS + 40) * 1000)
    signal.addEventListener('abort', cancel, { once: true })
    socket.addEventListener('open', () => {
      if (!closed)
        try {
          socket.send(JSON.stringify(request))
        } catch {
          stop(Error('network'))
        }
    })
    socket.addEventListener('close', () => stop(Error('network')))
    socket.addEventListener('error', () => stop(Error('network')))
    async function upload() {
      const total = files.reduce((n, f) => n + f.size, 0)
      let sent = 0
      for (const file of files) {
        await sendBlocks(
          file,
          async (chunk) => {
            if (closed) throw Error('network')
            await new Promise<void>((ok) => {
              ack = ok
              socket.send(chunk)
            })
            if (closed) throw Error('network')
            sent += chunk.byteLength
            report({ stage: 'uploading', fraction: sent / total })
          },
          signal,
        )
      }
      if (closed) return
      phase = 'prepare'
      socket.send('finish')
    }
    socket.addEventListener('message', (event) => {
      if (closed) return
      try {
        if (event.data instanceof ArrayBuffer) {
          const n = event.data.byteLength
          if (phase !== 'download' || !n || n > BLOCK || received + n > size) throw Error()
          received += n
          parts.push(event.data)
          report({ stage: 'downloading', fraction: received / size })
          if (received < size) socket.send('read')
          return
        }
        if (typeof event.data !== 'string' || event.data.length > 4 * 1024 * 1024) throw Error()
        const message = JSON.parse(event.data)
        if (message.kind === 'error')
          return stop(Error(typeof message.code === 'string' ? message.code : 'protocol'))
        if (
          phase === 'start' &&
          message.kind === 'waiting' &&
          Number.isInteger(message.seconds) &&
          message.seconds > 0 &&
          message.seconds <= 25
        ) {
          report({ stage: 'waiting', seconds: message.seconds })
        } else if (phase === 'start' && message.kind === 'ready') {
          phase = 'upload'
          report({ stage: 'uploading', fraction: 0 })
          void upload().catch(() => stop(signal.aborted ? signal.reason : Error('network')))
        } else if (phase === 'upload' && message.kind === 'ack' && ack) {
          ack()
          ack = undefined
        } else if (phase === 'prepare' && message.kind === 'processing') {
          phase = 'work'
          report({ stage: 'processing' })
        } else if (
          phase === 'work' &&
          message.kind === 'progress' &&
          Number.isFinite(message.fraction) &&
          message.fraction >= 0 &&
          message.fraction <= 1
        ) {
          report({ stage: 'processing', fraction: message.fraction })
        } else if (phase === 'work' && message.kind === 'output' && request.task === 'render') {
          size = message.size
          if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_OUTPUT) throw Error()
          phase = 'download'
          socket.send('read')
        } else if (
          phase === 'download' &&
          message.kind === 'done' &&
          received === size &&
          request.task === 'render'
        ) {
          stop(undefined, { file: new Blob(parts, { type: types[request.format] }) })
        } else if (phase === 'work' && message.kind === 'transcript' && request.task === 'transcribe') {
          const { hash, duration, words } = message.transcript
          if (
            typeof hash !== 'string' ||
            !/^[a-f0-9]{64}$/.test(hash) ||
            !Array.isArray(words) ||
            !words.length ||
            !Number.isFinite(duration) ||
            duration <= 0 ||
            duration > MEDIA_SECONDS
          )
            throw Error()
          const peaks = readOverview(message.transcript.overview, duration)
          stop(undefined, { transcript: { hash, duration, words, ...(peaks ? { peaks } : {}) } })
        } else throw Error()
      } catch {
        stop(Error('protocol'))
      }
    })
  })
}

export async function openCloudTranscript(
  file: File,
  transcript: Extract<CloudResult, { transcript: unknown }>['transcript'],
  signal: AbortSignal,
  decode?: typeof import('./media').makeTrack,
): Promise<{ track: Track; tokens: Token[]; unsaved: true }> {
  signal.throwIfAborted()
  const makeTrack = decode ?? (await import('./media')).makeTrack
  const { hash, duration, words, peaks } = transcript
  const media = await makeTrack(
    file,
    false,
    signal,
    undefined,
    undefined,
    false,
    peaks ? { duration, peaks } : undefined,
  )
  try {
    signal.throwIfAborted()
    if (hash !== media.hash || Math.abs(duration - media.duration) > DECODER_DRIFT) throw Error('source')
    const { tokens: raw } = openDocument(words, media)
    const tokens = await inspectGaps(raw, media.buffer, signal)
    signal.throwIfAborted()
    return { track: media, tokens, unsaved: true }
  } catch (error) {
    media.buffer.dispose?.()
    throw error
  }
}
