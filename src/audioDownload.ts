import { tr } from './i18n'

// Keep temporary renders separate from drafts. No file names or paths from
// the user's project are stored in the private directory.
const scratchName = 'wordcut-audio-exports'
const handoff = 120000
const day = 24 * 60 * 60 * 1000
export function canStageAudio() {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function' &&
    typeof FileSystemFileHandle !== 'undefined' &&
    typeof FileSystemFileHandle.prototype.createWritable === 'function'
  )
}

async function directory(create: boolean) {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(scratchName, { create })
}

/** A reload can interrupt the delayed hand-off cleanup. Never remove current
 * renders, including files being saved from a second editor tab. */
export async function cleanAudioFiles(folder?: FileSystemDirectoryHandle) {
  try {
    const dir = folder ?? (await directory(false))
    const entries = dir as FileSystemDirectoryHandle & { keys?: () => AsyncIterable<string> }
    if (!entries.keys) return
    const before = Date.now() - day
    for await (const name of entries.keys()) {
      const match = /^(\d+)-[a-f0-9]{16}\.(?:wav|mp3|mp4)$/.exec(name)
      if (!match) continue
      const remove = () => dir.removeEntry(name).catch(() => {})
      if (Number(match[1]) < before) {
        await remove()
        continue
      }
      // A new writable exposes a zero-byte file until it commits. Count
      // the download grace period from completion, not the start of a long render.
      const output = await dir
        .getFileHandle(name)
        .then((f) => f.getFile())
        .catch(() => undefined)
      if (!output?.size || !output.lastModified) continue
      const age = Date.now() - output.lastModified
      if (age >= handoff) await remove()
      else setTimeout(() => void remove(), handoff - Math.max(0, age))
    }
  } catch {
    /* No prior exports, or storage is unavailable. */
  }
}

// A private WebKit session can expose the storage API but reject its very
// first operation. Only translate errors from storage, never from the codec.
function storageFailure(cause: unknown): never {
  if (!(cause instanceof DOMException) || cause.name !== 'UnknownError') throw cause
  throw new Error(
    tr(
      '此窗口无法使用临时存储。请在「WAV → 导出范围」逐段下载，或在普通窗口打开工程备份。',
      'Temporary storage is unavailable in this window. Under WAV → Export range, download one section at a time or open a project backup in a regular window.',
    ),
    { cause },
  )
}

/** On browsers without a file picker, stream large exports into a private
 * file. The encoder owns the writer and commits before the download starts. */
export async function stageAudio(
  type: 'wav' | 'mp3' | 'mp4',
  signal: AbortSignal,
  render: (stream: WritableStream<Uint8Array>) => Promise<unknown>,
  download: (file: File) => void,
  folder?: FileSystemDirectoryHandle,
) {
  signal.throwIfAborted()
  const dir = folder ?? (await directory(true).catch(storageFailure))
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
  const name = Date.now() + '-' + id + '.' + type
  const file = await dir.getFileHandle(name, { create: true }).catch(storageFailure)
  const remove = () => dir.removeEntry(name).catch(() => {})
  let stream: WritableStream<Uint8Array> | undefined
  try {
    signal.throwIfAborted()
    stream = await file.createWritable().catch(storageFailure)
    await render(stream)
    signal.throwIfAborted()
    const output = await file.getFile().catch(storageFailure)
    signal.throwIfAborted()
    if (!output.size) throw new Error(tr('文件为空，请重试。', 'The render is empty. Try again.'))
    download(output)
    // saveAs keeps the object URL alive for one minute for the download.
    setTimeout(() => void remove(), handoff)
  } catch (error) {
    await stream?.abort().catch(() => {})
    await remove()
    throw error
  }
}

/** Windows on the fully mixed timeline, not fresh cuts in the source. */
export function wavParts(seconds: number, rate: number, channels: number) {
  const frames = Math.round(seconds * rate)
  const limit = Math.min(rate * 1800, Math.floor(128e6 / (channels * 2)))
  if (!Number.isSafeInteger(frames) || frames <= 0 || !Number.isSafeInteger(limit) || limit <= 0) return []
  // Spread encoder padding across the section lengths. A few samples over
  // the limit must not force a separate, nearly empty download at the end.
  const step = Math.ceil(frames / Math.ceil(frames / limit))
  const pieces = []
  for (let start = 0; start < frames; start += step)
    pieces.push({ start, end: Math.min(frames, start + step) })
  return pieces
}

/** Undefined preserves a codec or source error. Cancellation stays silent. */
export function audioSaveHint(error: unknown, staged: boolean) {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined
  if (name === 'AbortError') return ''
  if (
    name !== 'QuotaExceededError' &&
    name !== 'NotAllowedError' &&
    name !== 'SecurityError' &&
    name !== 'InvalidStateError' &&
    name !== 'NotSupportedError'
  )
    return undefined
  if (staged)
    return tr(
      '临时文件写入失败。请按段导出 WAV 或释放浏览器空间。',
      'Temporary storage unavailable. Export WAV in sections or free up browser space.',
    )
  return name === 'QuotaExceededError'
    ? tr(
        '保存空间不足。请换一个保存位置，或在 WAV 的导出范围中逐段下载。',
        'Storage limit reached. Choose another location or select a section under WAV → Export range.',
      )
    : tr(
        '无法写入所选位置。请换一个位置，或在 WAV 的导出范围中逐段下载。',
        'Cannot write to this location. Choose another location or select a section under WAV → Export range.',
      )
}
