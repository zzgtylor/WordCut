import { fromTrack, validateArrangement } from './sequence'
import {
  validLabel,
  initial,
  tokenize,
  punctuationOnly,
  type Word,
  type Token,
  type Span,
  type History,
  type SavedCut,
} from './edl'
import { tr } from './i18n'
import { digestBlob } from './mediaHash'
import type { AudioSource } from './source'
import { checkPartial, partialTokens, readPartial, type PartialTranscript } from './partial'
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
  /** Runtime selection from the immutable original, never the editable document. */
  movieTracks?: import('./movieProtocol').MovieTracks
  /** A virtual document can reference the same source multiple times. */
  sequence?: import('./edl').Span[]
  assets?: Track[]
  versions?: SavedCut[]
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

export type Project = {
  track: Track
  extras?: Track[]
  tokens: Token[]
  history?: History
  draftId?: string
  unsaved?: boolean
  previewRough?: boolean
}

const MAX_PORTABLE_VERSIONS = 10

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
export type ProjectSource = Pick<
  Track,
  'name' | 'duration' | 'hash' | 'pendingHash' | 'title' | 'video' | 'mp3'
> & {
  file?: { type?: string; size?: number }
  assets?: ProjectSource[]
  sequence?: Span[]
  partial?: PartialTranscript
  versions?: SavedCut[]
}

export type EmergencyMedia = {
  name: string
  size: number
  duration: number
  sha256?: string
}

function exportedSources(track: ProjectSource): ProjectSource[] | null {
  if (track.partial || typeof track.hash !== 'string' || !track.hash) return null
  if (track.sequence && track.assets) {
    const used = [...new Set([0, ...track.sequence.map((s) => s.asset)])]
    const list = used.map((n) => track.assets?.[n])
    if (
      !list.length ||
      list.some(
        (a): a is undefined =>
          !a || typeof a.hash !== 'string' || !a.hash || !Number.isFinite(a.duration) || a.duration <= 0,
      )
    )
      return null
    return list as ProjectSource[]
  }
  if (!Number.isFinite(track.duration) || track.duration <= 0) return null
  return [track]
}

export function partitionPortableVersions(
  track: ProjectSource,
  versions?: readonly SavedCut[],
): { portable: SavedCut[]; omitted: SavedCut[] } {
  if (!versions?.length) return { portable: [], omitted: [] }
  const active = exportedSources(track)
  if (!active) return { portable: [], omitted: [...versions] }
  const indexByHash = new Map<string, number>()
  active.forEach((asset, idx) => {
    if (!indexByHash.has(asset.hash)) indexByHash.set(asset.hash, idx)
  })
  const portable: SavedCut[] = []
  const omitted: SavedCut[] = []
  for (const v of versions) {
    if (
      portable.length >= MAX_PORTABLE_VERSIONS ||
      !v ||
      !validLabel(v.name) ||
      !Number.isSafeInteger(v.createdAt) ||
      v.createdAt < 0 ||
      !Array.isArray(v.hashes) ||
      !v.hashes.length ||
      !v.hashes.every((h) => typeof h === 'string' && h.length > 0) ||
      !Array.isArray(v.document?.sequence) ||
      !v.document.sequence.length ||
      !Array.isArray(v.document?.tokens) ||
      !v.document.tokens.length ||
      v.document.sequence.some(
        (s) => !s || !Number.isInteger(s.asset) || s.asset < 0 || s.asset >= v.hashes.length || !indexByHash.has(v.hashes[s.asset]),
      )
    ) {
      omitted.push(v)
      continue
    }
    const sequence: Span[] = v.document.sequence.map(({ start, end, asset, noBorrow }) => ({
      start,
      end,
      asset: indexByHash.get(v.hashes[asset])!,
      ...(noBorrow ? { noBorrow: true as const } : {}),
    }))
    const maxAsset = Math.max(...sequence.map((s) => s.asset))
    const subset = active.slice(0, maxAsset + 1)
    try {
      validateArrangement(
        { tokens: v.document.tokens, sequence },
        subset.map((a) => a.duration),
      )
      portable.push({
        name: v.name,
        createdAt: v.createdAt,
        hashes: subset.map((a) => a.hash),
        document: { tokens: v.document.tokens, sequence },
      })
    } catch {
      omitted.push(v)
    }
  }
  return { portable, omitted }
}

export function versionScopeNote(portableCount: number, omittedCount: number, partial = false): string {
  if (!portableCount && !omittedCount) return ''
  if (partial && omittedCount > 0)
    return tr(
      `试剪尚未完成全文转写，${omittedCount} 个历史版本仅留在本机。`,
      `Partial transcript: ${omittedCount} saved ${omittedCount === 1 ? 'version stays' : 'versions stay'} on this device.`,
    )
  if (portableCount > 0 && omittedCount > 0)
    return tr(
      `包含 ${portableCount} 个历史版本；另有 ${omittedCount} 个版本引用了未打包的其他素材，仅留在本机。`,
      `Includes ${portableCount} saved ${portableCount === 1 ? 'version' : 'versions'}; ${omittedCount} referencing other unbundled media ${omittedCount === 1 ? 'stays' : 'stay'} on this device.`,
    )
  if (portableCount > 0)
    return tr(
      `包含 ${portableCount} 个历史版本（共用当前素材，不额外上传未用原片）。`,
      `Includes ${portableCount} saved ${portableCount === 1 ? 'version' : 'versions'} using the current media.`,
    )
  return tr(
    `${omittedCount} 个历史版本引用了未打包的其他素材，仅留在本机。`,
    `${omittedCount} saved ${omittedCount === 1 ? 'version references' : 'versions reference'} other unbundled media and ${omittedCount === 1 ? 'stays' : 'stay'} on this device.`,
  )
}

function restoreVersions(
  raw: unknown,
  sources: readonly { hash: string; duration: number }[],
  single?: { boundary?: number; actualDuration: number; mp3: boolean },
): SavedCut[] {
  const invalid = () =>
    new Error(tr('历史版本已损坏或与当前素材不匹配。', 'Invalid saved version or mismatched media.'))
  if (!Array.isArray(raw) || raw.length > MAX_PORTABLE_VERSIONS) throw invalid()
  const indexByHash = new Map<string, number>()
  sources.forEach((s, idx) => {
    if (s.hash && !indexByHash.has(s.hash)) indexByHash.set(s.hash, idx)
  })
  return raw.map((entry) => {
    const v = entry as SavedCut
    if (
      !v ||
      typeof v !== 'object' ||
      !validLabel(v.name) ||
      !Number.isSafeInteger(v.createdAt) ||
      v.createdAt < 0 ||
      !Array.isArray(v.hashes) ||
      !v.hashes.length ||
      v.hashes.length > sources.length ||
      !v.hashes.every((h) => typeof h === 'string' && h.length > 0 && indexByHash.has(h)) ||
      !v.document ||
      typeof v.document !== 'object' ||
      !Array.isArray(v.document.sequence) ||
      !v.document.sequence.length ||
      !Array.isArray(v.document.tokens) ||
      !v.document.tokens.length ||
      v.document.sequence.some(
        (s) => !s || !Number.isInteger(s.asset) || s.asset < 0 || s.asset >= v.hashes.length,
      )
    )
      throw invalid()
    let sequence: Span[] = v.document.sequence.map(({ start, end, asset, noBorrow }) => ({
      start,
      end,
      asset: indexByHash.get(v.hashes[asset])!,
      ...(noBorrow ? { noBorrow: true as const } : {}),
    }))
    let tokens = v.document.tokens.map(importedToken)
    const maxAsset = Math.max(...sequence.map((s) => s.asset))
    const subset = sources.slice(0, maxAsset + 1)
    validateArrangement(
      { tokens, sequence },
      subset.map((s) => s.duration),
    )
    if (single) {
      const savedDuration = sources[0].duration
      if (single.boundary !== undefined) {
        if (
          tokens.some(
            (t) =>
              (t.kind === 'word' && t.end > single.boundary! + 1e-7) ||
              (t.end > single.boundary! + 1e-7 &&
                (t.kind !== 'pause' || !t.protected || t.deleted || t.keep !== undefined)),
          )
        )
          throw invalid()
      }
      if (single.actualDuration !== savedDuration) {
        if (
          sequence.length === 1 &&
          sequence[0].asset === 0 &&
          sequence[0].start === 0 &&
          Math.abs(sequence[0].end - savedDuration) <= 1e-7
        ) {
          tokens = correctDuration(initial(tokens), savedDuration, single.actualDuration, single.mp3).tokens
          sequence = [{ ...sequence[0], end: single.actualDuration }]
        }
        validateArrangement({ tokens, sequence }, [single.actualDuration])
      }
    }
    return {
      name: v.name,
      createdAt: v.createdAt,
      hashes: subset.map((s) => s.hash),
      document: { tokens, sequence },
    }
  })
}

export function projectData(
  track: ProjectSource,
  tokens: Token[],
  versions: readonly SavedCut[] | undefined = track.versions,
) {
  if (!track.hash)
    throw new Error(
      tr('原片校验尚未完成，暂时无法备份。', 'Wait for media verification before backing up.'),
    )
  const { portable } = partitionPortableVersions(track, versions)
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
      {
        format: 'wordcut-edl',
        version: 5,
        title: track.title,
        audio: assets[0],
        assets,
        sequence,
        tokens,
        ...(portable.length ? { versions: portable } : {}),
      },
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
      ...(portable.length ? { versions: portable } : {}),
    },
    null,
    2,
  )
}
// v5 uses the validated token clock. Ignore legacy display overrides
// even when reopening named versions, without mutating the supplied JSON.
function importedToken({ clipStart, clipEnd, ...token }: Token & { clipStart?: unknown; clipEnd?: unknown }) {
  return token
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
  versions?: SavedCut[]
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
  if (d?.format === 'wordcut-emergency-backup')
    throw new Error(
      tr(
        '这是未完成校验的紧急备份，不能直接作为普通工程打开。请在导入中同时选择此紧急备份和对应的原始媒体文件以校验并重连。',
        'This is an unverified emergency backup and cannot be opened directly as a standard project. Select it together with the original media file in Import to verify and relink.',
      ),
    )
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
    const versions =
      d.versions !== undefined
        ? restoreVersions(
            d.versions,
            files.map((f, i) => ({ hash: f.hash, duration: assetDurations[i] })),
          )
        : undefined
    return {
      title: typeof d.title === 'string' && d.title.trim() ? d.title.trim().slice(0, 120) : track.title,
      tokens: tokens.map(importedToken),
      sequence,
      assetDurations,
      ...(versions?.length ? { versions } : {}),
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
  if (d.versions !== undefined && (d.version === 1 || partial)) throw invalid()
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
  const versions =
    d.versions !== undefined
      ? restoreVersions(d.versions, [{ hash: track.hash, duration }], {
          boundary,
          actualDuration: track.duration,
          mp3,
        })
      : undefined
  if (duration !== track.duration) {
    if (partial && partial.seconds >= track.duration) throw unsafeRecovery(mp3)
    tokens = correctDuration(initial(tokens), duration, track.duration, mp3).tokens
  }
  return {
    tokens,
    partial,
    title: typeof d.title === 'string' && d.title.trim() ? d.title.trim().slice(0, 120) : track.title,
    ...(versions?.length ? { versions } : {}),
  }
}

type EmergencySource = Pick<Track, 'name' | 'duration' | 'title'> & {
  hash?: string
  mp3?: boolean
  partial?: PartialTranscript
  sequence?: Span[]
  file: { size: number; type?: string }
  assets?: (Pick<Track, 'name' | 'duration'> & { hash?: string; file: { size: number; type?: string } })[]
}

// Bind the backup while the original File is still available. A file
// selected later cannot establish the identity of an unknown source.
export async function fingerprintEmergencyBackup(
  track: Track,
  history: Pick<History, 'tokens' | 'sequence' | 'versions'>,
  signal?: AbortSignal,
) {
  const sequence = history.sequence ?? track.sequence
  const sources = sequence && track.assets ? [...track.assets] : [track]
  for (const i of new Set([0, ...(sequence ?? []).map((s) => s.asset)])) {
    const source = sources[i]
    if (!source.hash || source.pendingHash)
      sources[i] = { ...source, hash: await digestBlob(source.file, signal) }
  }
  return emergencyBackupData(
    sequence && track.assets ? { ...track, assets: sources } : sources[0],
    history,
  )
}

export function emergencyBackupData(
  track: EmergencySource,
  history: Pick<History, 'tokens' | 'sequence' | 'versions'>,
): string {
  const { tokens } = history
  if (!Array.isArray(tokens) || !tokens.length)
    throw new Error(tr('没有可备份的剪辑内容。', 'No edits available to back up.'))
  const rawSequence = history.sequence ?? track.sequence
  const used = rawSequence && track.assets ? [...new Set([0, ...rawSequence.map((s) => s.asset)])] : [0]
  const indices = new Map(used.map((n, i) => [n, i]))
  const sources = rawSequence && track.assets ? used.map((n) => track.assets![n]) : [track]
  if (
    !sources.length ||
    sources.some(
      (s) =>
        !s ||
        typeof s.name !== 'string' ||
        !s.name.trim() ||
        !Number.isSafeInteger(s.file?.size) ||
        s.file.size <= 0 ||
        !Number.isFinite(s.duration) ||
        s.duration <= 0,
    )
  )
    throw new Error(tr('原始媒体信息不完整，无法生成紧急备份。', 'Original media metadata is incomplete.'))
  const assets: EmergencyMedia[] = sources.map((s) => ({
    name: s.name,
    size: s.file.size,
    duration: s.duration,
    ...(typeof s.hash === 'string' && /^[a-f0-9]{64}$/.test(s.hash) ? { sha256: s.hash } : {}),
  }))
  const partial = readPartial(track.partial, assets[0].duration)
  if (track.partial && (!partial || assets.length > 1 || rawSequence))
    throw new Error(tr('试剪备份数据不完整。', 'Incomplete preview backup metadata.'))
  let sequence: Span[] | undefined
  if (partial) {
    checkPartial(tokens, assets[0].duration, partial.seconds)
  } else {
    sequence = rawSequence
      ? rawSequence.map((s) => ({ ...s, asset: indices.get(s.asset)! }))
      : fromTrack(tokens, assets[0].duration).sequence
    validateArrangement(
      { tokens, sequence },
      assets.map((a) => a.duration),
    )
  }
  const { portable } = partitionPortableVersions(
    {
      name: assets[0].name,
      title: track.title,
      duration: assets[0].duration,
      hash: assets[0].sha256 ?? '',
      partial,
      ...(assets.length > 1 || rawSequence
        ? {
            assets: assets.map((a) => ({
              name: a.name,
              title: a.name,
              duration: a.duration,
              hash: a.sha256 ?? '',
            })),
            sequence,
          }
        : {}),
    },
    history.versions,
  )
  const title =
    typeof track.title === 'string' && track.title.trim() ? track.title.trim().slice(0, 120) : assets[0].name
  return JSON.stringify(
    {
      format: 'wordcut-emergency-backup',
      version: 1,
      unverified: true,
      title,
      ...(partial ? { partial } : {}),
      media: assets[0],
      assets,
      ...(sequence ? { sequence } : {}),
      tokens,
      ...(portable.length ? { versions: portable } : {}),
    },
    null,
    2,
  )
}

async function decodeWavFallback(file: File, hash: string, signal?: AbortSignal): Promise<Track> {
  signal?.throwIfAborted()
  const headBytes = await file.slice(0, Math.min(file.size, 4096)).arrayBuffer()
  signal?.throwIfAborted()
  const view = new DataView(headBytes)
  const tag = (at: number) =>
    at + 4 <= view.byteLength
      ? String.fromCharCode(
          view.getUint8(at),
          view.getUint8(at + 1),
          view.getUint8(at + 2),
          view.getUint8(at + 3),
        )
      : ''
  if (view.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE')
    throw new Error(tr('无法解码所选媒体文件。', 'Could not decode the selected media file.'))
  let pos = 12
  let format = 0,
    channels = 0,
    sampleRate = 0,
    blockAlign = 0,
    bitsPerSample = 0,
    dataOffset = -1,
    dataBytes = 0
  while (pos + 8 <= view.byteLength) {
    const id = tag(pos)
    const size = view.getUint32(pos + 4, true)
    const body = pos + 8
    if (id === 'fmt ' && size >= 16 && body + 16 <= view.byteLength) {
      format = view.getUint16(body, true)
      channels = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      blockAlign = view.getUint16(body + 12, true)
      bitsPerSample = view.getUint16(body + 14, true)
    } else if (id === 'data') {
      dataOffset = body
      dataBytes = Math.min(size, Math.max(0, file.size - body))
      break
    }
    pos = body + size + (size & 1)
  }
  const bytesPerSample = bitsPerSample >>> 3
  if (
    (format !== 1 && format !== 3) ||
    channels < 1 ||
    channels > 8 ||
    sampleRate < 1000 ||
    ![16, 24, 32].includes(bitsPerSample) ||
    (format === 3 && bitsPerSample !== 32) ||
    blockAlign !== channels * bytesPerSample ||
    dataOffset < 0 ||
    dataBytes < blockAlign
  )
    throw new Error(tr('无法解码所选媒体文件。', 'Could not decode the selected media file.'))
  const length = Math.floor(dataBytes / blockAlign)
  const duration = length / sampleRate
  const buffer: AudioSource = {
    sampleRate,
    numberOfChannels: channels,
    length,
    duration,
    peaks: new Float32Array(Math.min(2048, Math.max(1, Math.ceil(duration * 50)))),
    async read(from, to, sig) {
      sig?.throwIfAborted()
      const lo = Math.max(0, Math.min(length, from))
      const hi = Math.max(lo, Math.min(length, to))
      const count = hi - lo
      const out = Array.from({ length: channels }, () => new Float32Array(count))
      if (!count) return out
      const raw = new DataView(
        await file.slice(dataOffset + lo * blockAlign, dataOffset + hi * blockAlign).arrayBuffer(),
      )
      sig?.throwIfAborted()
      for (let i = 0; i < count; i++) {
        for (let ch = 0; ch < channels; ch++) {
          const at = i * blockAlign + ch * bytesPerSample
          const sample =
            format === 3
              ? raw.getFloat32(at, true)
              : bitsPerSample === 16
                ? raw.getInt16(at, true) / 32768
                : bitsPerSample === 24
                  ? ((raw.getInt8(at + 2) << 16) | (raw.getUint8(at + 1) << 8) | raw.getUint8(at)) / 8388608
                  : raw.getInt32(at, true) / 2147483648
          out[ch][i] = sample
        }
      }
      return out
    },
  }
  return {
    file,
    name: file.name,
    title: file.name.replace(/\.[^.]+$/, '') || 'Recording',
    hash,
    duration,
    demo: false,
    audio: { sampleRate, numberOfChannels: channels },
    buffer,
  }
}

export async function relinkEmergencyBackup(
  raw: string | unknown,
  mediaFiles: readonly File[] | File,
  options?: {
    signal?: AbortSignal
    onProgress?: (status: string) => void
    decode?: (
      file: File,
      hash: string,
      signal?: AbortSignal,
      onProgress?: (s: string) => void,
    ) => Promise<Track>
  },
): Promise<Project> {
  const signal = options?.signal
  signal?.throwIfAborted()
  const d = (typeof raw === 'string' ? JSON.parse(raw) : raw) as ReturnType<typeof JSON.parse>
  const invalid = () =>
    new Error(tr('紧急备份格式无效或已损坏。', 'Invalid or damaged emergency backup.'))
  if (
    !d ||
    typeof d !== 'object' ||
    d.format !== 'wordcut-emergency-backup' ||
    d.unverified !== true ||
    !Array.isArray(d.tokens) ||
    !d.tokens.length
  )
    throw invalid()
  const expectedList: EmergencyMedia[] =
    Array.isArray(d.assets) && d.assets.length ? d.assets : d.media ? [d.media] : []
  if (
    !expectedList[0] ||
    (d.media &&
      (d.media.name !== expectedList[0].name ||
        d.media.size !== expectedList[0].size ||
        d.media.sha256 !== expectedList[0].sha256 ||
        d.media.duration !== expectedList[0].duration)) ||
    expectedList.some(
      (e) =>
        !e ||
        typeof e.name !== 'string' ||
        !e.name.trim() ||
        !Number.isSafeInteger(e.size) ||
        e.size <= 0 ||
        !Number.isFinite(e.duration) ||
        e.duration <= 0 ||
        (e.sha256 !== undefined && (typeof e.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(e.sha256))),
    )
  )
    throw invalid()
  const files = (Array.isArray(mediaFiles) ? mediaFiles : [mediaFiles]).filter(
    (f): f is File => f instanceof Blob,
  )
  if (files.length < expectedList.length)
    throw new Error(
      tr(
        '请选择与紧急备份对应的原始媒体文件以完成校验和重连。',
        'Select the original media file matching this emergency backup to verify and relink.',
      ),
    )

  const created: Track[] = []
  try {
    const decodeTrack =
      options?.decode ?? ((file: File, hash: string, sig?: AbortSignal) => decodeWavFallback(file, hash, sig))
    const candidates: { file: File; hash: string; track: Track; used: boolean }[] = []
    for (const expected of expectedList) {
      signal?.throwIfAborted()
      if (!files.some((f) => f.size === expected.size))
        throw new Error(
          tr(
            `所选媒体文件大小与紧急备份记录（${expected.name}）不符，请选择原始文件。`,
            `Selected media file size does not match "${expected.name}" in the emergency backup. Choose the original file.`,
          ),
        )
    }
    for (const file of files) {
      signal?.throwIfAborted()
      if (!expectedList.some((e) => e.size === file.size)) continue
      const hash = await fingerprint(file, signal)
      if (!/^[a-f0-9]{64}$/.test(hash))
        throw new Error(tr('原片校验失败。', 'Media hash verification failed.'))
      const decoded = await decodeTrack(file, hash, signal, options?.onProgress)
      created.push(decoded)
      if (decoded.hash !== hash || decoded.pendingHash)
        throw new Error(tr('原片校验未完成。', 'Media verification incomplete.'))
      candidates.push({ file, hash, track: decoded, used: false })
    }
    const linked: Track[] = []
    for (const expected of expectedList) {
      const sizeMatches = candidates.filter((c) => !c.used && c.file.size === expected.size)
      const shaMatches = expected.sha256
        ? sizeMatches.filter((c) => c.hash === expected.sha256)
        : sizeMatches
      if (expected.sha256 && !shaMatches.length)
        throw new Error(
          tr(
            `所选媒体内容与紧急备份记录（${expected.name}）不匹配。`,
            `Selected media content does not match "${expected.name}".`,
          ),
        )
      const durationMatches = shaMatches.filter((c) => Math.abs(c.track.duration - expected.duration) <= 0.05)
      if (!durationMatches.length)
        throw new Error(
          tr(
            `所选媒体时长与紧急备份（${expected.name}）不匹配（误差需不超过 0.05 秒）。`,
            `Selected media duration does not match "${expected.name}" (must agree within 0.05 s).`,
          ),
        )
      if (!expected.sha256)
        throw new Error(
          tr(
            '备份缺少原片 SHA-256 指纹，无法验证素材或自动重连。请保留备份和原片。',
            'Missing original SHA-256 fingerprint. Cannot verify or relink this backup. Keep the backup and original.',
          ),
        )
      const picked = durationMatches.find((c) => c.file.name === expected.name) ?? durationMatches[0]
      picked.used = true
      linked.push(picked.track)
    }
    for (const c of candidates) if (!c.used) c.track.buffer.dispose?.()

    const partial = readPartial(d.partial, expectedList[0].duration)
    if (d.partial !== undefined && (!partial || expectedList.length > 1 || d.versions !== undefined))
      throw invalid()
    const title =
      typeof d.title === 'string' && d.title.trim() ? d.title.trim().slice(0, 120) : linked[0].title

    if (partial) {
      const mp3 = isMp3(linked[0])
      const savedDuration = expectedList[0].duration
      const words = d.tokens.filter((t: Token) => t?.kind === 'word')
      if (words.some((w: Word) => w.end > partial.seconds)) throw invalid()
      let tokens = partialTokens(words, savedDuration, partial.seconds)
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
        if (t.kind === 'pause' && saved.reviewBefore === true) t.reviewBefore = true
        if (t.kind === 'pause' && saved.audible === true) t.audible = t.reviewBefore = true
        if (t.kind === 'word' && saved.originalText !== undefined) {
          if (typeof saved.originalText !== 'string' || !saved.originalText.trim() || !validCorrection(t.text))
            throw invalid()
          t.originalText = saved.originalText
        }
        if (saved.chapter !== undefined) {
          if (t.kind !== 'word' || !validLabel(saved.chapter)) throw invalid()
          t.chapter = saved.chapter
        }
        if (t.protected) return
        t.deleted = saved.deleted
        if (saved.keep !== undefined) {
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
      if (savedDuration !== linked[0].duration) {
        if (partial.seconds >= linked[0].duration) throw unsafeRecovery(mp3)
        tokens = correctDuration(initial(tokens), savedDuration, linked[0].duration, mp3).tokens
      }
      return {
        track: { ...linked[0], title, partial },
        tokens,
        history: initial(tokens),
        unsaved: true,
      }
    }

    const durations = expectedList.map((e) => e.duration)
    const sequence: Span[] =
      d.sequence ?? (expectedList.length === 1 ? fromTrack(d.tokens, durations[0]).sequence : undefined)
    const tokens = (d.tokens as Token[]).map((t) => ({ ...t }))
    validateArrangement({ tokens, sequence }, durations)
    const versions =
      d.versions !== undefined
        ? restoreVersions(
            d.versions,
            linked.map((t, i) => ({ hash: t.hash, duration: durations[i] })),
          )
        : undefined
    const implicitSingle =
      linked.length === 1 &&
      sequence.length === 1 &&
      sequence[0].asset === 0 &&
      sequence[0].start === 0 &&
      Math.abs(sequence[0].end - durations[0]) <= 1e-7 &&
      !sequence[0].noBorrow
    const primary: Track = { ...linked[0], title, duration: durations[0] }
    const extras = linked.slice(1).map((t, i) => ({ ...t, duration: durations[i + 1] }))
    signal?.throwIfAborted()
    return {
      track: primary,
      ...(extras.length ? { extras } : {}),
      tokens,
      history: {
        ...initial(tokens),
        ...(!implicitSingle ? { sequence } : {}),
        ...(versions?.length ? { versions } : {}),
      },
      unsaved: true,
    }
  } catch (err) {
    created.forEach((t) => t.buffer.dispose?.())
    throw err
  }
}
