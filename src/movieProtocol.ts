import { MAX_DOCUMENT, validateRenderDocument } from './cloudProtocol'
import type { Token } from './edl'

export const MOVIE_PART = 4 * 1024 * 1024
export const MOVIE_BYTES = 8 * 1024 ** 3
export const MOVIE_SECONDS = 3 * 3600
export const MOVIE_CLIPS = 4096
export const MOVIE_OUTPUT = 750 * 1024 ** 2
export const MOVIE_JSON = MAX_DOCUMENT + 1024
export type MovieResolution = 480 | 720
export type MovieAction = 'create' | 'push' | 'finish' | 'status' | 'read' | 'cancel'
export type MovieState = {
  phase: 'uploading' | 'rendering' | 'ready' | 'failed'
  offset: number
  progress?: number
  size?: number
  sha256?: string
  error?: string
}

type MovieDoc = {
  title: ''
  assets: { duration: number; sha256: string }[]
  sequence: { asset: number; start: number; end: number }[]
  tokens: Token[]
}
// One-based position among tracks of that kind. Never transmit labels or languages.
export type MovieTracks = { audio: number; video: number; audioCount: number; videoCount: number }
export type MovieManifest = {
  tracks?: MovieTracks
  version: 1
  bytes: number
  expected: number
  resolution: MovieResolution
  doc: MovieDoc
}

export function movieManifest(raw: unknown): MovieManifest {
  const job = raw as MovieManifest
  if (
    !job ||
    job.version !== 1 ||
    Object.keys(job).some(
      (k) => !['version', 'bytes', 'expected', 'resolution', 'doc', 'tracks'].includes(k),
    )
  )
    throw Error('protocol')
  const { bytes, expected, resolution, doc } = job
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MOVIE_BYTES) throw Error('movie-size')
  if (!Number.isFinite(expected) || expected <= 0 || expected > MOVIE_SECONDS) throw Error('movie-duration')
  if (resolution !== 480 && resolution !== 720) throw Error('protocol')
  const t = job.tracks
  if (
    t !== undefined &&
    (!t ||
      typeof t !== 'object' ||
      Object.keys(t).length !== 4 ||
      ![t.audio, t.video, t.audioCount, t.videoCount].every(
        (n) => Number.isInteger(n) && n >= 1 && n <= 16,
      ) ||
      t.audio > t.audioCount ||
      t.video > t.videoCount)
  )
    throw Error('protocol')
  validateRenderDocument(doc, false, MOVIE_SECONDS)
  if (doc.assets.length !== 1) throw Error('sources')
  if (doc.sequence.length > MOVIE_CLIPS || doc.tokens.length > 80000) throw Error('movie-clips')
  let duration = 0
  for (const s of doc.sequence) {
    if (
      s.asset !== 0 ||
      !Number.isFinite(s.start) ||
      !Number.isFinite(s.end) ||
      s.start < 0 ||
      s.start >= s.end ||
      s.end > doc.assets[0].duration + 1e-6
    )
      throw Error('protocol')
    duration += s.end - s.start
  }
  if (duration > MOVIE_SECONDS + 1e-6 || expected > duration + 1e-6) throw Error('movie-duration')
  return job
}

export type MovieCommand = { action: MovieAction; id: string; offset: number }
export function movieCommand(headers: Pick<Headers, 'get'>): MovieCommand {
  const action = headers.get('x-wordcut-action') as MovieAction
  const id = headers.get('x-wordcut-id') ?? ''
  const value = headers.get('x-wordcut-offset')
  const offset = Number(value)
  if (
    !['create', 'push', 'finish', 'status', 'read', 'cancel'].includes(action) ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) ||
    !Number.isSafeInteger(offset) ||
    String(offset) !== value ||
    offset < 0 ||
    offset > MOVIE_BYTES ||
    (offset !== 0 && action !== 'read' && action !== 'push')
  )
    throw Error('protocol')
  return { action, id, offset }
}
export function movieProof({ action, id, offset }: MovieCommand, stamp: string) {
  return ['wordcut-movie-v1', action, id, offset, stamp].join('\n')
}
