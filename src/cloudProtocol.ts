import { peakCount } from './source'
import type { Chunk } from './localAsrAudio'

export const MAX_SOURCES = 8
export const MAX_DOCUMENT = 8 * 1024 * 1024
export const LIMIT = 64 * 1024 * 1024
export const BLOCK = 256 * 1024
export const JOB_SECONDS = 120
export const MEDIA_SECONDS = 300
export const MAX_OUTPUT = 96 * 1024 * 1024
export type Allowance = {
  state: 'available' | 'occupied' | 'cooldown' | 'budget' | 'unknown'
  remaining: number | null
  reserve: number
}

export type CloudFile = { ext: string; bytes: number }
export type RenderType = 'mp4' | 'wav' | 'mp3'
export type JobRequest =
  | { task: 'transcribe'; lang: 'zh' | 'en' | 'auto'; files: CloudFile[] }
  | { task: 'render'; format: RenderType; files: CloudFile[]; resolution: 480 | 720 | 1080 }
const media = /^(mp3|wav|mp4|m4a|m4v|mov|webm|ogg|oga|flac|aac|mkv|opus|aif|aiff)$/
function spec(ext: unknown, bytes: unknown, document = false): CloudFile {
  if (
    typeof ext !== 'string' ||
    !(document ? ext === 'json' : media.test(ext)) ||
    typeof bytes !== 'number' ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    bytes > (document ? MAX_DOCUMENT : LIMIT)
  )
    throw new Error('media')
  return { ext, bytes }
}

export function fileSpec(file: File): CloudFile {
  return spec(/\.([^.]+)$/.exec(file.name.toLowerCase())?.[1], file.size)
}

export function jobRequest(input: unknown): JobRequest {
  const obj = input as Record<string, unknown>
  if (!obj || !Array.isArray(obj.files) || !obj.files.length || obj.files.length > MAX_SOURCES + 1)
    throw new Error('media')
  const { task, lang, format, resolution = 720 } = obj
  const files = obj.files.map((f, i) => spec(f?.ext, f?.bytes, task === 'render' && i === 0))
  if (files.reduce((n, f) => n + f.bytes, 0) > LIMIT) throw new Error('limit')
  if (task === 'transcribe' && files.length === 1 && (lang === 'auto' || lang === 'zh' || lang === 'en'))
    return { task, lang, files }
  if (
    task === 'render' &&
    files.length >= 2 &&
    (format === 'mp4' || format === 'mp3' || format === 'wav') &&
    (resolution === 480 || resolution === 720 || resolution === 1080)
  )
    return { task, format, files, resolution }
  throw new Error('media')
}

export async function sendBlocks(
  blob: Blob,
  send: (chunk: ArrayBuffer) => Promise<void>,
  signal: AbortSignal,
) {
  for (let at = 0; at < blob.size; at += BLOCK) {
    signal.throwIfAborted()
    const chunk = await blob.slice(at, at + BLOCK).arrayBuffer()
    signal.throwIfAborted()
    await send(chunk)
  }
  signal.throwIfAborted()
}

export function parseAsr(result: unknown): Chunk[] {
  const raw = result as {
    segments?: { words?: { word: string; start: number; end: number }[]; text?: string }[]
    text?: string
  }
  const resultWords: Chunk[] = []
  if (!Array.isArray(raw?.segments)) throw new Error('timing')
  for (const s of raw.segments) {
    if (!Array.isArray(s?.words) || (!s.words.length && s.text?.trim())) throw new Error('timing')
    for (const w of s.words) {
      if (
        !w ||
        typeof w.word !== 'string' ||
        !Number.isFinite(w.start) ||
        !Number.isFinite(w.end) ||
        w.start < 0 ||
        w.end < w.start ||
        w.end > 31 ||
        w.word.length > 1024 ||
        resultWords.length >= 2000
      )
        throw new Error('timing')
      if (w.word.trim()) resultWords.push({ text: w.word.trim(), timestamp: [w.start, w.end] })
    }
  }
  if (!resultWords.length && raw.text?.trim()) throw new Error('timing')
  return resultWords
}

/** Workers can use native base64. Node 22/24 and older browsers require the bounded fallback. */
export function toBase64(bytes: Uint8Array) {
  const native = bytes as Uint8Array & { toBase64?: () => string }
  if (typeof native.toBase64 === 'function') return native.toBase64()
  let binary = ''
  for (let i = 0; i < bytes.length; i += 16384)
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(binary)
}
export function fromBase64(data: string) {
  const array = Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }
  if (typeof array.fromBase64 === 'function') return array.fromBase64(data)
  const binary = atob(data)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** Compact Float32 bins. The waveform is optional across versions and never used as media. */
export function encodeOverview(peaks: Float32Array) {
  return toBase64(new Uint8Array(peaks.buffer, peaks.byteOffset, peaks.byteLength))
}
export function readOverview(raw: unknown, duration: number) {
  if (typeof raw !== 'string' || !Number.isFinite(duration) || duration <= 0 || duration > MEDIA_SECONDS)
    return
  const size = peakCount(duration) * Float32Array.BYTES_PER_ELEMENT
  if (raw.length !== Math.ceil(size / 3) * 4) return
  try {
    const bytes = fromBase64(raw)
    if (bytes.byteLength !== size) return
    const peaks = new Float32Array(bytes.buffer, bytes.byteOffset, peakCount(duration))
    if (peaks.every((n) => Number.isFinite(n) && n >= 0 && n <= 64)) return peaks
  } catch {
    /* A local scan is still available even if an optional preview is malformed. */
  }
}
