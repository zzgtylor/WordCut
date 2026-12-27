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
  type JobRequest,
  type RenderType,
} from './cloudProtocol'
import { type Token, type Word } from './edl'
import { projectData, type Track } from './project'

export type VoiceLanguage = 'zh' | 'en' | 'auto'
export type CloudProgress = {
  stage: 'connecting' | 'waiting' | 'uploading' | 'processing' | 'downloading'
  fraction?: number
  seconds?: number
}
export type CloudResult = { file: Blob } | { transcript: { hash: string; words: Word[]; duration: number } }
type Input = { request: JobRequest; files: Blob[] }
export function cloudInput(file: File, lang: VoiceLanguage): Input {
  if (file.size > LIMIT) throw Error('limit')
  const request = jobRequest({ task: 'transcribe', lang, files: [fileSpec(file)] })
  return { request, files: [file] }
}

// The renderer only needs file hashes, timings and cuts. Never send names, chapters,
// corrections, unused undo sources or transcript text as part of the edit list.
export function remoteEdit(
  track: Track,
  tokens: Token[],
  format: RenderType,
  resolution: 480 | 720 | 1080,
): Input {
  // A restorable backup needs the base. A render only needs spans on the timeline.
  const order = track.sequence ? [...new Set(track.sequence.map((s) => s.asset))] : [0]
  if (order.length > MAX_SOURCES) throw Error('sources')
  const index = new Map(order.map((asset, i) => [asset, i]))
  const originals = track.sequence ? order.map((i) => track.assets?.[i]) : [track]
  if (
    !originals.length ||
    track.partial ||
    !originals.every((t): t is Track => !!t && !t.pendingHash && !!t.hash)
  )
    throw Error('source')
  if (originals.some((t) => t.duration > MEDIA_SECONDS)) throw Error('duration')
  const clean = tokens.map((t): Token => ({
    kind: t.kind,
    text: t.kind === 'word' ? 'x' : '',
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
  }))
  const assets = originals.map((t) => ({
    title: '',
    name: 'source',
    hash: t.hash,
    duration: t.duration,
  }))
  const sequence = track.sequence?.map(({ start, end, asset, noBorrow }) => ({
    start,
    end,
    asset: index.get(asset)!,
    noBorrow,
  })) ?? [{ asset: 0, start: 0, end: track.duration }]
  const doc = new Blob([projectData({ ...assets[0], assets, sequence }, clean)])
  if (doc.size > MAX_DOCUMENT) throw Error('document')
  const media = originals.map((t) => t.file)
  if (media.reduce((n, f) => n + f.size, doc.size) > LIMIT) throw Error('limit')
  const request = jobRequest({
    task: 'render',
    files: [{ ext: 'json', bytes: doc.size }, ...media.map(fileSpec)],
    format,
    resolution,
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
          stop(undefined, { transcript: { hash, duration, words } })
        } else throw Error()
      } catch {
        stop(Error('protocol'))
      }
    })
  })
}
