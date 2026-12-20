import { tokenize, type Token, type Arrangement } from './edl'
import { fingerprint, openDocument, type Track } from './project'
import { tr } from './i18n'
import { inspectGaps, isCaptionFile, parseCaptions } from './intake'
import { fromTrack } from './sequence'
import { transcribeLocal, preferredDevice, type DeviceChoice, type LocalLanguage } from './localAsr'
import { recognitionText } from './recognitionText'
import type { LocalModel } from './localModel'
import type { PendingCheckpoints } from './localCheckpoint'

export { reorderParagraphs } from './sequence'
export const isScript = (f: File) => isCaptionFile(f) || /\.json$/i.test(f.name)
export type MediaPair = { file: File; data?: File }
export function groupImports(files: File[]): MediaPair[] {
  const groups: MediaPair[] = files.filter((f) => !isScript(f)).map((file) => ({ file }))
  if (!groups.length) throw new Error(tr('请至少选择一份音频或视频。', 'Include at least one recording.'))
  const stem = (f: File) =>
    f.name
      .replace(/(?:\.wordcut)?\.[^.]+$/i, '')
      .normalize()
      .toLowerCase()
  for (const file of files.filter(isScript)) {
    const candidates = groups.length === 1 ? groups : groups.filter((g) => stem(g.file) === stem(file))
    if (candidates.length !== 1 || candidates[0].data)
      throw new Error(
        tr('请给每份素材配一个同名文稿。', 'Provide one matching script per media file.') + ' ' + file.name,
      )
    candidates[0].data = file
  }
  return groups
}

export function marker(track: Track): Token {
  return {
    kind: 'word',
    text: track.name,
    speaker: tr('素材', 'Clip'),
    mediaOnly: true,
    start: 0,
    end: track.duration,
    deleted: false,
  }
}

export async function readGroups(
  groups: MediaPair[],
  start: number,
  signal: AbortSignal,
  status: (s: string) => void,
  asr?: {
    language: LocalLanguage
    model: LocalModel
    device?: DeviceChoice
    pendingCheckpoints?: PendingCheckpoints
  },
) {
  const warnings = new Set<string>()
  const sources: Track[] = [],
    clips: Arrangement[] = []
  const { makeTrack } = await import('./media')
  try {
    for (const { file, data } of groups) {
      signal.throwIfAborted()
      const show = (s: string) => status(clips.length + 1 + ' / ' + groups.length + ' · ' + s)
      const t = await makeTrack(file, false, signal, show)
      sources.push(t)
      let tokens: Token[]
      if (data) {
        const text = await data.text()
        const opened = openDocument(
          isCaptionFile(data) ? parseCaptions(text, t.duration) : JSON.parse(text),
          t,
        )
        if (opened.partial || opened.sequence)
          throw new Error(
            tr(
              '请先导出完整片段，或使用原片和时间稿。',
              'Use the original and a timed script, or render the finished project first.',
            ),
          )
        tokens = opened.tokens
      } else if (asr) {
        const raw = await transcribeLocal(t.buffer, {
          ...asr,
          mediaHash: t.hash,
          signal,
          onProgress: show,
          device: asr.device ?? preferredDevice(),
        })
        tokens = tokenize(
          await recognitionText(raw, asr.language, (message) => warnings.add(message)),
          t.duration,
        )
      } else tokens = [marker(t)]
      clips.push(fromTrack(await inspectGaps(tokens, t.buffer, signal), t.duration, start + clips.length))
    }
    signal.throwIfAborted()
    return { sources, clips, warnings: [...warnings] }
  } catch (e) {
    sources.forEach((t) => t.buffer.dispose?.())
    throw e
  }
}

type Reference = { sha256: string; name: string }
type Resolver = {
  identify: (file: File, signal: AbortSignal) => Promise<string>
  decode: (file: File, hash: string, signal: AbortSignal) => Promise<Track>
}
// Match by content, never by filename or selection order. Do not dispose
// sources belonging to a live editor if a new project cannot be opened.
export async function resolveAssets(
  refs: Reference[],
  files: File[],
  available: Track[],
  signal: AbortSignal,
  services?: Resolver,
) {
  signal.throwIfAborted()
  if (
    !Array.isArray(refs) ||
    !refs.length ||
    refs.some(
      (r) =>
        !r ||
        typeof r.name !== 'string' ||
        typeof r.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(r.sha256),
    )
  )
    throw new Error(tr('工程素材清单已损坏。', 'Invalid media manifest.'))
  const ready = new Map(available.filter((t) => t.hash).map((t) => [t.hash, t]))
  const raw = new Map<string, File>()
  for (const file of files) {
    if (isScript(file)) continue
    const hash = await (services?.identify ?? fingerprint)(file, signal)
    raw.set(hash, file)
  }
  const missing = refs.filter((r) => !ready.has(r.sha256) && !raw.has(r.sha256))
  if (missing.length)
    throw new Error(
      tr('还需选择以下原始素材', 'Missing original files') + ' · ' + missing.map((m) => m.name).join(' · '),
    )
  const created: Track[] = []
  try {
    for (const ref of refs) {
      signal.throwIfAborted()
      if (ready.has(ref.sha256)) continue
      const file = raw.get(ref.sha256)!
      const t = services
        ? await services.decode(file, ref.sha256, signal)
        : await (await import('./media')).makeTrack(file, false, signal, undefined, ref.sha256)
      created.push(t)
      if (t.hash !== ref.sha256) throw new Error(tr('素材校验失败。', 'Media verification failed.'))
      ready.set(t.hash, t)
    }
    signal.throwIfAborted()
    return refs.map((r) => ready.get(r.sha256)!)
  } catch (e) {
    created.forEach((t) => t.buffer.dispose?.())
    throw e
  }
}
