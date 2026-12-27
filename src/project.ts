import { validateArrangement } from './sequence'
import { validLabel, initial, tokenize, punctuationOnly, type Word, type Token, type Span } from './edl'
import { tr } from './i18n'
import { digestBlob } from './mediaHash'
import type { AudioSource } from './source'
import { partialTokens, readPartial, type PartialTranscript } from './partial'
import { hashWorker } from './workers'
import {
  correctDuration,
  DECODER_DRIFT,
  extendProtected,
  isMp3,
  recoveredBoundary,
  scriptDuration,
  unsafeRecovery,
} from './mp3Recovery'

export interface Track {
  /** A virtual document can reference the same source multiple times. */
  sequence?: import('./edl').Span[]
  assets?: Track[]
  title: string
  name: string
  duration: number
  hash: string
  pendingHash?: Promise<string>
  mp3?: boolean
  buffer: AudioSource
  demo: boolean
  file: File
  video?: { width: number; height: number; fps: number }
  picture?: { start: number; end: number }
  audio?: { sampleRate: number; numberOfChannels: number }
  demoLang?: 'zh' | 'en'
  partial?: PartialTranscript
}

/** Send the immutable File handle, never the user's file contents as one giant ArrayBuffer. */
export async function fingerprint(
  data: Blob | ArrayBuffer,
  signal?: AbortSignal,
  progress?: (fraction: number) => void,
): Promise<string> {
  signal?.throwIfAborted()
  const file = data instanceof Blob ? data : new Blob([data])
  if (file.size >= 8 * 1024 ** 2 && typeof Worker !== 'undefined') {
    let worker: Worker | undefined
    let stop: (() => void) | undefined
    try {
      const task = (worker = hashWorker())
      return await new Promise<string>((resolve, reject) => {
        stop = () => reject(signal?.reason)
        signal?.addEventListener('abort', stop, { once: true })
        task.onmessage = ({ data }) => {
          if (data.error) reject(new Error('digest'))
          else if (data.result) resolve(data.result)
          else progress?.(data.progress)
        }
        task.onerror = (e) => {
          e.preventDefault()
          reject(new Error('worker'))
        }
        task.onmessageerror = () => reject(new Error('worker'))
        task.postMessage(file)
      })
    } catch {
      signal?.throwIfAborted()
      // A restrictive CSP may disable module workers. Keep the fallback incremental too.
    } finally {
      if (stop) signal?.removeEventListener('abort', stop)
      worker?.terminate()
    }
  }
  return digestBlob(file, signal, progress)
}

export function validCorrection(text: unknown, maxLength = 120): text is string {
  return (
    typeof text === 'string' &&
    !!text &&
    text === text.trim() &&
    text.length <= maxLength &&
    !/[\r\n]/.test(text)
  )
}

// Opening or serializing edit decisions only requires metadata. The same
// functions can be used in a worker or CLI without constructing a player.
export type ProjectSource = Pick<Track, 'name' | 'duration' | 'hash' | 'title' | 'video' | 'mp3'> & {
  file?: { type: string }
  assets?: ProjectSource[]
  sequence?: Span[]
  partial?: PartialTranscript
}

export function projectData(track: ProjectSource, tokens: Token[]) {
  if (!track.hash)
    throw new Error(
      tr('原片校验尚未完成，暂时无法备份。', 'Wait for media verification before backing up.'),
    )
  if (track.sequence && track.assets) {
    // Extra immutable sources can still be needed by Undo. An export only
    // references the current edit and its base, never unrelated old clips.
    const used = [...new Set([0, ...track.sequence.map((s) => s.asset)])]
    const indices = new Map(used.map((n, i) => [n, i]))
    const assets = used.map((n) => {
      const original = track.assets![n]
      return { name: original.name, sha256: original.hash, duration: original.duration }
    })
    const sequence = track.sequence.map((s) => ({ ...s, asset: indices.get(s.asset)! }))
    validateArrangement(
      { tokens, sequence },
      assets.map((s) => s.duration),
    )
    return JSON.stringify(
      { format: 'wordcut-edl', version: 5, title: track.title, audio: assets[0], assets, sequence, tokens },
      null,
      2,
    )
  }
  const protectedFrom = !track.partial ? recoveredBoundary(tokens) : undefined
  return JSON.stringify(
    {
      format: 'wordcut-edl',
      // Older readers would offer an unprocessed tail as removable silence.
      version: track.partial ? 3 : protectedFrom !== undefined ? 4 : 2,
      partial: readPartial(track.partial, track.duration),
      title: track.title,
      audio: { name: track.name, sha256: track.hash, duration: track.duration, protectedFrom },
      tokens,
    },
    null,
    2,
  )
}
export function openDocument(
  doc: unknown,
  track: ProjectSource,
  extras: ProjectSource[] = [],
): {
  title: string
  tokens: Token[]
  partial?: PartialTranscript
  sequence?: Span[]
  assetDurations?: number[]
} {
  if (Array.isArray(doc)) {
    // Only standalone punctuation can merge into an earlier timed word.
    // Other entries must survive clipping to the actual recording.
    const bad = doc.findIndex(
      (w, i) =>
        typeof w?.text !== 'string' ||
        !w.text.trim() ||
        !Number.isFinite(w.start) ||
        !Number.isFinite(w.end) ||
        w.start < (doc[i - 1]?.start ?? 0) ||
        w.end > track.duration + 0.25 ||
        (Math.min(track.duration, w.end) <= w.start &&
          !(i > 0 && w.start === w.end && w.start <= track.duration && punctuationOnly(w.text.trim()))),
    )
    if (bad !== -1)
      throw new Error(
        tr(
          '逐词时间与录音不符。请检查第 ' +
            (bad + 1) +
            ' 项的文字、顺序和时长，每个词必须在录音内占用一段时间。',
          'Word timestamps do not match the media. Check word ' +
            (bad + 1) +
            ' for text, order and a positive duration within the recording.',
        ),
      )
    return { title: track.title, tokens: tokenize(doc as Word[], track.duration) }
  }
  const d = doc as ReturnType<typeof JSON.parse>
  if (d?.format === 'wordcut-edl' && d.version === 5) {
    const files = [track, ...extras]
    if (
      !Array.isArray(d.assets) ||
      d.assets.length !== files.length ||
      d.partial !== undefined ||
      d.audio?.sha256 !== track.hash ||
      files.some((file, i) => {
        const saved = d.assets[i]
        return (
          !saved ||
          !file.hash ||
          saved.sha256 !== file.hash ||
          !Number.isFinite(saved.duration) ||
          Math.abs(saved.duration - file.duration) > DECODER_DRIFT
        )
      })
    )
      throw new Error(
        tr(
          '请同时选择工程引用的所有原始素材，文件校验需一致。',
          'Select all matching original files referenced by the project.',
        ),
      )
    const { tokens, sequence } = d
    // A different decoder can move EOF by a few samples. Once identity and
    // tolerance have been checked, preserve the original sequence clock.
    const assetDurations = d.assets.map((s: { duration: number }) => s.duration)
    validateArrangement({ tokens, sequence }, assetDurations)
    return {
      title: typeof d.title === 'string' && d.title.trim() ? d.title.trim().slice(0, 120) : track.title,
      tokens,
      sequence,
      assetDurations,
    }
  }
  if (!d || d.format !== 'wordcut-edl' || ![1, 2, 3, 4].includes(d.version) || !Array.isArray(d.tokens))
    throw new Error(
      tr(
        '请选择 WordCut 项目，或带有秒级 start、end 和 text 字段的 JSON 数组。',
        'Choose a WordCut project or a JSON array with text, start and end in seconds.',
      ),
    )
  if (!track.hash || d.audio?.sha256 !== track.hash)
    throw new Error(
      tr(
        '项目与所选媒体不匹配，请使用原始文件。',
        'Media does not match this project. Please select its original file.',
      ),
    )
  const invalid = () =>
    new Error(tr('剪辑区间已损坏或与媒体不匹配。', 'Invalid edit ranges or mismatched media.'))
  // Validate the original edit list against the duration that created it.
  // Regenerating pauses at the new EOF first would shift the saved indices.
  const mp3 = isMp3(track)
  const duration = scriptDuration(
    d.tokens.at(-1),
    d.audio.duration === undefined ? track.duration : d.audio.duration,
    track.duration,
    mp3,
  )
  const partial = readPartial(d.partial, duration)
  if ((d.version === 3) !== !!partial) throw invalid()
  const boundary = d.audio.protectedFrom
  if ((d.version === 4) !== (boundary !== undefined)) throw invalid()
  if (boundary !== undefined && (!Number.isFinite(boundary) || boundary <= 0 || boundary >= duration))
    throw invalid()
  const words = d.tokens.filter((t: Token) => t?.kind === 'word')
  if (partial && words.some((w: Word) => w.end > partial.seconds)) throw invalid()
  if (boundary !== undefined && words.some((w: Word) => w.end > boundary)) throw invalid()
  let tokens = partial
    ? partialTokens(words, duration, partial.seconds)
    : tokenize(words, boundary ?? duration)
  if (boundary !== undefined) tokens = extendProtected(tokens, boundary, duration, mp3)
  if (tokens.length !== d.tokens.length) throw invalid()
  tokens.forEach((t, i) => {
    const saved = d.tokens[i] as Token
    if (
      !saved ||
      saved.kind !== t.kind ||
      !Number.isFinite(saved.start) ||
      !Number.isFinite(saved.end) ||
      Math.abs(saved.start - t.start) > 0.03 ||
      Math.abs(saved.end - t.end) > 0.03 ||
      typeof saved.deleted !== 'boolean'
    )
      throw invalid()
    // Recompute protection from the media length. Never trust a saved deletion on an untranscribed tail.
    if (t.kind === 'pause' && saved.reviewBefore === true) t.reviewBefore = true
    if (t.kind === 'pause' && saved.audible === true) t.audible = t.reviewBefore = true
    if (t.kind === 'word' && saved.originalText !== undefined) {
      if (typeof saved.originalText !== 'string' || !saved.originalText.trim() || !validCorrection(t.text))
        throw invalid()
      t.originalText = saved.originalText
    }
    if(saved.chapter!==undefined){
      if(t.kind!=='word'||!validLabel(saved.chapter))throw invalid()
      t.chapter=saved.chapter
    }
    if (t.protected) return
    t.deleted = saved.deleted
    if (d.version >= 2 && saved.keep !== undefined) {
      if (
        t.kind !== 'pause' ||
        !Number.isFinite(saved.keep) ||
        saved.keep <= 0 ||
        saved.keep >= t.end - t.start
      )
        throw invalid()
      t.keep = saved.keep
    }
  })
  if (duration !== track.duration) {
    if (partial && partial.seconds >= track.duration) throw unsafeRecovery(mp3)
    tokens = correctDuration(initial(tokens), duration, track.duration, mp3).tokens
  }
  return {
    tokens,
    partial,
    title: typeof d.title === 'string' && d.title.trim() ? d.title.trim().slice(0, 120) : track.title,
  }
}
