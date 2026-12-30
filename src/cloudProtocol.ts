import { MIN_PAUSE, needsSpace, TIME_EPSILON } from './edl'
import { peakCount } from './source'
import type { Chunk } from './localAsrAudio'
import type { Framing, Shape } from './framing'
import type { Cleanup } from './cleanTrack'
import type { CaptionStyle } from './captionStyle'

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
export type CloudCaptionStyle = Omit<CaptionStyle, 'names'> & { names: false }
export type RenderJob = {
  task: 'render'
  format: RenderType
  files: CloudFile[]
  resolution: 480 | 720 | 1080
  framing?: Framing
  cleanup?: Cleanup
  burn?: CloudCaptionStyle
}
export type JobRequest =
  | { task: 'transcribe'; lang: 'zh' | 'en' | 'auto'; files: CloudFile[] }
  | RenderJob
const media = /^(mp3|wav|mp4|m4a|m4v|mov|webm|ogg|oga|flac|aac|mkv|opus|aif|aiff)$/
const shapes: readonly Shape[] = ['source', '9:16', '4:5', '1:1', '16:9']
const themes: readonly CaptionStyle['theme'][] = ['ink', 'outline', 'gold']
const sizes: readonly CaptionStyle['size'][] = ['small', 'medium', 'large']
const positions: readonly CaptionStyle['position'][] = ['top', 'middle', 'bottom']

function plainObject(value: unknown, allowed: readonly string[], code = 'media'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(code)
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) throw new Error(code)
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(code)
  }
  return value as Record<string, unknown>
}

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

function fileEntry(item: unknown, document = false): CloudFile {
  const f = plainObject(item, ['ext', 'bytes'])
  return spec(f.ext, f.bytes, document)
}

export function fileSpec(file: File): CloudFile {
  return spec(/\.([^.]+)$/.exec(file.name.toLowerCase())?.[1], file.size)
}

function parseFraming(raw: unknown): Framing {
  const obj = plainObject(raw, ['shape', 'focus'])
  const { shape, focus } = obj
  if (
    typeof shape !== 'string' ||
    !shapes.includes(shape as Shape) ||
    typeof focus !== 'number' ||
    !Number.isFinite(focus) ||
    focus < 0 ||
    focus > 1
  )
    throw new Error('media')
  return { shape: shape as Shape, focus }
}

function parseCleanup(raw: unknown): Cleanup {
  const obj = plainObject(raw, ['noise', 'loudness'])
  if (typeof obj.noise !== 'boolean' || typeof obj.loudness !== 'boolean') throw new Error('media')
  return { noise: obj.noise, loudness: obj.loudness }
}

function parseBurn(raw: unknown): CloudCaptionStyle {
  const obj = plainObject(raw, ['theme', 'size', 'position', 'names', 'safe'])
  const { theme, size, position, names, safe } = obj
  if (
    typeof theme !== 'string' ||
    !themes.includes(theme as CaptionStyle['theme']) ||
    typeof size !== 'string' ||
    !sizes.includes(size as CaptionStyle['size']) ||
    typeof position !== 'string' ||
    !positions.includes(position as CaptionStyle['position']) ||
    names !== false ||
    (safe !== undefined && typeof safe !== 'boolean')
  )
    throw new Error('media')
  return {
    theme: theme as CaptionStyle['theme'],
    size: size as CaptionStyle['size'],
    position: position as CaptionStyle['position'],
    names: false,
    ...(safe !== undefined ? { safe } : {}),
  }
}

export function jobRequest(input: unknown): JobRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('media')
  const task = (input as Record<string, unknown>).task
  if (task === 'transcribe') {
    const obj = plainObject(input, ['task', 'lang', 'files'])
    if (!Array.isArray(obj.files) || obj.files.length !== 1) throw new Error('media')
    const files = obj.files.map((f) => fileEntry(f, false))
    if (files.reduce((n, f) => n + f.bytes, 0) > LIMIT) throw new Error('limit')
    const { lang } = obj
    if (lang === 'auto' || lang === 'zh' || lang === 'en') return { task: 'transcribe', lang, files }
    throw new Error('media')
  }
  if (task === 'render') {
    const obj = plainObject(input, ['task', 'format', 'files', 'resolution', 'framing', 'cleanup', 'burn'])
    if (!Array.isArray(obj.files) || obj.files.length < 2 || obj.files.length > MAX_SOURCES + 1)
      throw new Error('media')
    const files = obj.files.map((f, i) => fileEntry(f, i === 0))
    if (files.reduce((n, f) => n + f.bytes, 0) > LIMIT) throw new Error('limit')
    const { format, resolution = 720 } = obj
    if (
      (format !== 'mp4' && format !== 'mp3' && format !== 'wav') ||
      (resolution !== 480 && resolution !== 720 && resolution !== 1080)
    )
      throw new Error('media')
    if ((obj.framing !== undefined || obj.burn !== undefined) && format !== 'mp4') throw new Error('media')
    const framing = obj.framing !== undefined ? parseFraming(obj.framing) : undefined
    const cleanup = obj.cleanup !== undefined ? parseCleanup(obj.cleanup) : undefined
    const burn = obj.burn !== undefined ? parseBurn(obj.burn) : undefined
    return {
      task: 'render',
      format,
      files,
      resolution,
      ...(framing ? { framing } : {}),
      ...(cleanup ? { cleanup } : {}),
      ...(burn ? { burn } : {}),
    }
  }
  throw new Error('media')
}

const allowedTokenKeys = [
  'kind',
  'text',
  'speaker',
  'deleted',
  'start',
  'end',
  'protected',
  'reviewBefore',
  'audible',
  'keep',
  'keepSide',
  'breakBefore',
  'leadIn',
  'mediaOnly',
  'waveCut',
  'trim',
  'spaceBefore',
  'captionBreak',
] as const

export function validateRenderDocument(doc: unknown, burn = false, maxSeconds = MEDIA_SECONDS): void {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || (doc as { format?: unknown }).format !== 'wordcut-edl')
    throw new Error('source')
  const root = plainObject(doc, ['format', 'version', 'title', 'audio', 'assets', 'sequence', 'tokens'], 'protocol')
  if (
    root.version !== 5 ||
    root.title !== '' ||
    !Array.isArray(root.assets) ||
    !root.assets.length ||
    root.assets.length > MAX_SOURCES ||
    !Array.isArray(root.sequence) ||
    !root.sequence.length ||
    !Array.isArray(root.tokens) ||
    !root.tokens.length
  )
    throw new Error('protocol')
  const checkAsset = (item: unknown) => {
    const a = plainObject(item, ['name', 'sha256', 'duration'], 'protocol')
    if (
      a.name !== 'source' ||
      typeof a.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(a.sha256) ||
      typeof a.duration !== 'number' ||
      !Number.isFinite(a.duration) ||
      a.duration <= 0 ||
      a.duration > maxSeconds
    )
      throw new Error('protocol')
    return a
  }
  const audio = checkAsset(root.audio)
  const assets = root.assets.map(checkAsset)
  if (audio.sha256 !== assets[0].sha256 || audio.duration !== assets[0].duration) throw new Error('protocol')
  for (const span of root.sequence) {
    plainObject(span, ['asset', 'start', 'end', 'noBorrow'], 'protocol')
  }
  for (const item of root.tokens) {
    const t = plainObject(item, allowedTokenKeys, 'protocol')
    if (t.trim !== undefined) plainObject(t.trim, ['left', 'right', 'keep'], 'protocol')
    if (t.captionBreak !== undefined &&
        (!burn || t.kind !== 'word' || t.deleted || t.mediaOnly || t.captionBreak !== true))
      throw new Error('protocol')
    if (t.speaker !== '1' || typeof t.deleted !== 'boolean') throw new Error('protocol')
    if (t.kind === 'pause') {
      if (t.text !== '' || t.spaceBefore !== undefined) throw new Error('protocol')
    } else if (t.kind === 'word') {
      if (!burn || t.deleted || t.mediaOnly) {
        if (t.text !== 'x' || t.spaceBefore !== undefined) throw new Error('protocol')
      } else if (
        typeof t.text !== 'string' ||
        !t.text.trim() ||
        t.text.length > MAX_DOCUMENT ||
        /[\r\n]/.test(t.text) ||
        (t.spaceBefore !== undefined && typeof t.spaceBefore !== 'boolean')
      ) {
        throw new Error('protocol')
      }
    } else throw new Error('protocol')
  }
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

const MAX_OMISSION_GAP = MIN_PAUSE * 2

function isolatedHan(text: string) {
  if (!/^\p{Script=Han}+$/u.test(text)) return false
  if (/^\p{Script=Han}$/u.test(text)) return true
  if (typeof Intl.Segmenter !== 'function' || /^(.+)\1+$/u.test(text)) return false
  const words = new Intl.Segmenter('zh-Hans', { granularity: 'word' })
  return words.segment(text).containing(0)?.segment === text
}

function isolatedOmission(gap: string) {
  return /^\s+\p{Script=Latin}+\s+$/u.test(gap) || isolatedHan(gap.trim())
}

function isolatedWord(text: string) {
  return /^\p{Script=Latin}+$/u.test(text) || isolatedHan(text)
}

export function parseAsr(result: unknown): Chunk[] {
  const raw = result as {
    segments?: { words?: { word: string; start?: number | null; end?: number | null }[]; text?: string }[]
    text?: string
  }
  const resultWords: Chunk[] = []
  if (!Array.isArray(raw?.segments)) throw new Error('timing')
  const speech = (text: string) =>
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '')
  // Compare earliest and latest placements. Only a unique pair of anchors
  // can identify missing source text. Collect proposals before changing any
  // words so a segment and the full response can corroborate or disagree.
  const additions = new Map<Chunk, string | null>()
  const attached = new Map<Chunk, { rejected: boolean; kept: boolean }>()
  let trailingRejected = false
  let trailingKept = false
  function markOmissions(text: string | undefined, chunks: Chunk[], final = false) {
    if (!text) return false
    const transcript = speech(text)
    if (!transcript) return false
    let cursor = 0
    const placements = []
    for (const chunk of chunks) {
      const key = speech(chunk.timedText ?? chunk.text)
      const at = transcript.indexOf(key, cursor)
      if (at < 0) {
        for (const item of chunks) {
          item.reviewBefore = true
          additions.set(item, null)
          const info = attached.get(item)
          if (info) info.kept = true
        }
        if (final) trailingKept = true
        return true
      }
      placements.push({ chunk, key, at, before: cursor })
      cursor = at + key.length
    }
    let end = transcript.length
    let unique = true
    for (let i = placements.length - 1; i >= 0; i--) {
      const { chunk, key, at, before } = placements[i]
      end = transcript.lastIndexOf(key, end - key.length)
      if (end !== at) unique = false
      if (end > before) chunk.reviewBefore = true
    }
    if (!unique || placements[0]?.at || cursor !== transcript.length) {
      for (const { chunk } of placements) {
        additions.set(chunk, null)
        const info = attached.get(chunk)
        if (info) info.kept = true
      }
      if (final) trailingKept = true
      return cursor < transcript.length
    }
    if (final) trailingRejected = true
    // An explicit reading with no gap between the same two anchors
    // conflicts with an insertion proposed by the other transcript.
    for (let i = 0; i < placements.length; i++) {
      const { chunk, at, before } = placements[i]
      const info = attached.get(chunk)
      if (at === before) {
        if (i > 0) additions.set(chunk, null)
        if (info) info.rejected = true
      } else if (info) {
        info.kept = true
      }
    }
    // Map normalized offsets back to the original spelling. Avoid guessing
    // inside a normalization expansion or across a punctuation boundary.
    if (placements.some(({ at, before }) => at > before)) {
      const offsets: number[] = []
      let offset = 0
      for (const character of text) {
        for (let n = speech(character).length; n > 0; n--) offsets.push(offset)
        offset += character.length
      }
      for (let i = 1; i < placements.length; i++) {
        const { chunk, at, before } = placements[i]
        if (at === before || chunk.timedText !== undefined) continue
        const left = placements[i - 1].chunk
        const [start, finish] = chunk.timestamp
        const [begin, last] = left.timestamp
        if (
          last === null ||
          last <= begin ||
          finish === null ||
          finish <= start ||
          start < last - TIME_EPSILON ||
          start - last > MAX_OMISSION_GAP + TIME_EPSILON ||
          offsets.length !== transcript.length
        )
          continue
        const previous = text.codePointAt(offsets[before - 1])!
        const from = offsets[before - 1] + (previous > 0xffff ? 2 : 1)
        const gap = text.slice(from, offsets[at])
        const fragment = gap.trim()
        const valid =
          isolatedOmission(gap) &&
          speech(fragment) === transcript.slice(before, at) &&
          /[\p{L}\p{N}]$/u.test(left.text) &&
          /^[\p{L}\p{N}]/u.test(chunk.text)
        const prior = additions.get(chunk)
        additions.set(chunk, valid && (prior === undefined || prior === fragment) ? fragment : null)
      }
    }
    return cursor < transcript.length
  }
  let missing = false
  let prefix = ''
  let untimed = ''
  let hasClock = false
  const join = (a: string, b: string) => a + (needsSpace(a, b) ? ' ' : '') + b
  let count = 0
  for (let segIndex = 0; segIndex < raw.segments.length; segIndex++) {
    const s = raw.segments[segIndex]
    if (!s || (s.words !== undefined && !Array.isArray(s.words))) throw new Error('timing')
    const first = resultWords.length
    for (const w of s.words ?? []) {
      if (
        !w ||
        typeof w.word !== 'string' ||
        w.word.length > 1024 ||
        ++count > 2000 ||
        (w.start != null && (!Number.isFinite(w.start) || w.start < 0 || w.start > 31)) ||
        (w.end != null && (!Number.isFinite(w.end) || w.end < 0 || w.end > 31)) ||
        (w.start != null && w.end != null && w.end < w.start)
      )
        throw new Error('timing')
      const text = w.word.trim()
      if (!text) continue
      const key = speech(text)
      if (!key) {
        // Punctuation belongs to text, never to the clock or a review boundary.
        const previous = resultWords.at(-1)
        if (untimed) untimed += text
        else if (previous) previous.text += text
        else prefix += text
        continue
      }
      if (w.start == null || w.end == null) {
        untimed = join(untimed, prefix + text)
        prefix = ''
        missing = true
        continue
      }
      // A point is an alignment hint for alignedWords, never a clock on
      // its own. With no hint, preserve the spelling in the next selectable
      // unit only if there is no intervening pause to review instead.
      const point = w.start === w.end
      const last = resultWords.at(-1)?.timestamp[1] ?? 0
      const gap = w.start - last
      const attach =
        !!untimed &&
        (gap <= MIN_PAUSE + TIME_EPSILON ||
          (gap <= MAX_OMISSION_GAP + TIME_EPSILON && isolatedWord(untimed)))
      const chunk: Chunk = {
        text: attach ? join(untimed, prefix + text) : prefix + text,
        timestamp: [w.start, w.end],
        ...(missing ? { reviewBefore: true } : {}),
        ...(point || attach ? { unsure: true } : {}),
        ...(attach ? { timedText: prefix + text } : {}),
      }
      if (attach) attached.set(chunk, { rejected: false, kept: false })
      hasClock ||= !point
      untimed = ''
      resultWords.push(chunk)
      prefix = ''
      missing = false
    }
    if (markOmissions(s.text, resultWords.slice(first), segIndex === raw.segments.length - 1)) missing = true
  }
  if (markOmissions(raw.text, resultWords, true)) missing = true
  for (const [chunk, info] of attached) {
    if (!info.rejected || info.kept || chunk.timedText === undefined) continue
    chunk.text = chunk.timedText
    delete chunk.timedText
  }
  for (const [chunk, fragment] of additions) {
    if (!fragment) continue
    chunk.timedText = chunk.text
    chunk.text = join(fragment, chunk.text)
    chunk.unsure = true
  }
  if (!hasClock && (resultWords.length || missing || speech(raw.text ?? ''))) throw new Error('timing')
  if (untimed) {
    const last = resultWords.at(-1)!
    if (!trailingRejected || trailingKept) last.text = join(last.text, untimed)
    last.unsure = true
  }
  if (missing) resultWords.at(-1)!.reviewAfter = true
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
