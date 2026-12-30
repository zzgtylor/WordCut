import { validateArrangement, sequenceLength, fromTrack } from './sequence'
import { MAX_VERSIONS, versionFor } from './studio'
import { validLabel, applySplice, MIN_PAUSE, TAIL_LIMIT, TIME_EPSILON, type History, type Patch, type Token } from './edl'
import { storageState } from './storage'
import { tr, type Language } from './i18n'
import { fingerprint, validCorrection, type Track } from './project'
import { correctDuration, DECODER_DRIFT, isMp3, scriptDuration, unsafeRecovery } from './mp3Recovery'
import { checkPartial, readPartial, savedModel, type PartialTranscript } from './partial'

type SourceInfo = {
  name: string
  hash: string
  type: string
  bytes: number
  lastModified: number
  duration: number
  demo: boolean
}
export interface DraftProject {
  extras?: Track[]
  draftId: string
  track: Track
  history: History
  tokens: Token[]
}
export interface DraftSummary {
  /** Source indices whose bytes did not fit. Omitted for full and legacy drafts. */
  external?: number[]
  sources?: SourceInfo[]
  id: string
  revision: number
  title: string
  name: string
  duration: number
  updated: number
  opened: number
  hash: string
  type: string
  bytes: number
  lastModified: number
  demo: boolean
  demoLang?: Language
  partial?: PartialTranscript
  count: number
  scriptEnd?: number
  protectedFrom?: number
}

const STORES = ['drafts', 'media', 'scripts', 'edits']
const restored = new WeakMap<History, number>()

const compact = new WeakSet<History>()
export function editsOnly(history: History) {
  return compact.has(history)
}
export function draftRevision(history: History) {
  return restored.get(history)
}

class DraftError extends Error {}
export class NeedsOriginal extends DraftError {
  /** Every source index the user has to choose again. */
  constructor(
    readonly missing: number[],
    readonly draft: Pick<DraftSummary, 'id' | 'revision'>,
    message = tr(
      '剪辑已保存。请在草稿箱里重新选择原片。',
      'Edits saved. Choose the original media again in Drafts.',
    ),
  ) {
    super(message)
  }
}
function timedOut() {
  return new DraftError(
    tr(
      '本机草稿操作超时，无法确认结果。请保留原片并导出 JSON 备份，再重新打开草稿箱。',
      'Local storage timed out. The result is unconfirmed. Keep your originals and back up JSON before reopening Drafts.',
    ),
  )
}
function quota(error: unknown) {
  return error && typeof error === 'object' && 'name' in error && error.name === 'QuotaExceededError'
}
export class DraftConflict extends DraftError {}
function conflict() {
  return new DraftConflict(
    tr(
      '另一标签页修改或删除了这个草稿。为避免覆盖，请导出 JSON 项目。',
      'Another tab changed or deleted this draft. Export the project as JSON to keep your edits.',
    ),
  )
}
function damaged() {
  return new DraftError(
    tr(
      '草稿数据不完整。请使用原始文件和备份的 JSON 恢复。',
      'Draft data is incomplete. Restore from the original file and a JSON backup.',
    ),
  )
}

export function draftMessage(error: unknown) {
  if (error instanceof DraftError) return error.message
  if (quota(error))
    return tr(
      '本机存储空间不足，草稿未保存。请导出 JSON 项目或释放空间。',
      'Not enough space to save the draft. Export the project as JSON or free up space.',
    )
  return tr(
    '无法访问本机草稿。请检查浏览器存储权限和可用空间，并导出 JSON 项目备份。',
    'Local drafts are unavailable. Check browser storage permissions and free space, and back up the project as JSON.',
  )
}

// Transactions commit atomically. Close connections between operations so an idle tab
// cannot indefinitely block an IndexedDB schema upgrade in another tab.
function connect(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('wordcut-drafts', 1)
    let blocked = false
    const timer = setTimeout(() => {
      blocked = true
      reject(timedOut())
    }, 15000)
    req.onupgradeneeded = () => {
      const db = req.result
      db.createObjectStore('drafts', { keyPath: 'id' }).createIndex('byHash', 'hash')
      for (const name of STORES.slice(1)) db.createObjectStore(name)
    }
    req.onblocked = () => {
      clearTimeout(timer)
      blocked = true
      reject(
        new DraftError(tr('请关闭其他 WordCut 标签页后重试。', 'Close other WordCut tabs and try again.')),
      )
    }
    req.onsuccess = () => {
      clearTimeout(timer)
      if (blocked) req.result.close()
      else resolve(req.result)
    }
    req.onerror = () => {
      clearTimeout(timer)
      reject(req.error)
    }
  })
}

type Access = {
  store: (name: string) => IDBObjectStore
  read: <V>(request: IDBRequest<V>, then: (value: V) => void) => void
}
async function transact<T>(
  mode: IDBTransactionMode,
  stores: string[],
  run: (access: Access, result: (value: T) => void) => void,
  signal?: AbortSignal,
): Promise<T> {
  const db = await connect()
  try {
    return await new Promise<T>((resolve, reject) => {
      // Wait for the disk. By default a browser may report success before that.
      const tx = db.transaction(stores, mode, { durability: mode === 'readwrite' ? 'strict' : 'default' })
      let result: T, problem: unknown
      // A sleeping tab may deliver a completion late. Report an unknown
      // outcome, never save over it. The next attempt must still match revision.
      let expired = false
      const stop = (reason: unknown) => {
        expired = true
        release()
        reject(reason)
        try {
          tx.abort()
        } catch {
          /* The browser may already be committing. */
        }
      }
      const cancel = () => stop(signal!.reason)
      const timer = setTimeout(() => stop(timedOut()), 90000)
      const release = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
      }
      if (signal?.aborted) return cancel()
      signal?.addEventListener('abort', cancel, { once: true })
      function guard(fn: () => void) {
        if (expired) return
        try {
          fn()
        } catch (error) {
          // Canceled inside this callback: already aborted.
          if (expired) return
          problem = error
          tx.abort()
        }
      }
      const access: Access = {
        store: (name) => tx.objectStore(name),
        read: (req, then) => {
          req.onsuccess = () => guard(() => then(req.result))
        },
      }
      tx.oncomplete = () => {
        release()
        resolve(result)
      }
      tx.onabort = () => {
        release()
        reject(problem ?? tx.error)
      }
      guard(() =>
        run(access, (value) => {
          result = value
        }),
      )
    })
  } finally {
    db.close()
  }
}

// Some WebKit stores accept structured data but reject Blob values. A failing
// Blob request interleaved with other writes can stall the entire transaction.
// Test it alone, without persisting the probe or inspecting the browser mode.
const blobSupport = new WeakMap<IDBFactory, Promise<boolean>>()
function supportsBlobs() {
  const factory = indexedDB
  const known = blobSupport.get(factory)
  if (known) return known
  const pending = probeBlob().catch((error) => {
    blobSupport.delete(factory)
    if (quota(error)) return true // let the actual save handle a full store
    throw error
  })
  blobSupport.set(factory, pending)
  return pending
}
async function probeBlob() {
  // WebKit can reuse a file left by put + delete in a single commit. The
  // first recording then reads as the probe after a cold browser restart.
  // transact aborts on callback errors and reports the cause after onabort.
  const supported = new Error('Roll back the successful Blob probe')
  let attempted = false
  try {
    await transact<void>('readwrite', ['media'], ({ read, store }) => {
      const media = store('media')
      const key = ['blob-support']
      attempted = true
      read(media.put(new Blob(['.']), key), () => {
        throw supported
      })
    })
    return false
  } catch (error) {
    if (error === supported) return true
    if (
      !attempted ||
      !(error instanceof DOMException) ||
      (error.name !== 'DataCloneError' &&
        error.name !== 'UnknownError' &&
        error.name !== 'NotSupportedError')
    )
      throw error
    return false
  }
}

// Read small, new sources before opening the write transaction. Bound the
// entire draft, including cached assets, and never buffer a long recording.
async function byteCache(id: string, revision: number, assets: Track[]) {
  if ((revision && assets.length === 1) || (await supportsBlobs())) return
  const prior = revision
    ? await transact<DraftSummary | undefined>('readonly', ['drafts'], ({ read, store }, done) =>
        read(store('drafts').get(id), done),
      )
    : undefined
  if (revision && prior?.revision !== revision) throw conflict()
  const buffers = new Map<number, ArrayBuffer>()
  let remaining = 16 * 1024 * 1024
  for (const [i, asset] of assets.entries()) {
    const unchanged = prior && (i === 0 || prior.sources?.[i]?.hash === asset.hash)
    if (unchanged && !prior.external?.includes(i)) remaining -= asset.file.size
  }
  // No project write has begun yet. A stalled source can safely fall back
  // to the same explicit relink flow as a source too large for this store.
  let timer!: ReturnType<typeof setTimeout>
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), 15000)
  })
  try {
    for (const [i, asset] of assets.entries()) {
      if (prior && (i === 0 || prior.sources?.[i]?.hash === asset.hash)) continue
      if (asset.file.size > remaining) continue
      const bytes = await Promise.race([asset.file.arrayBuffer().catch(() => undefined), deadline])
      if (bytes === null) break
      if (!bytes || bytes.byteLength !== asset.file.size) continue
      remaining -= bytes.byteLength
      buffers.set(i, bytes)
    }
    return buffers
  } finally {
    clearTimeout(timer)
  }
}

function storedBlob(value: Blob | ArrayBuffer | undefined) {
  return value instanceof ArrayBuffer ? new Blob([value]) : value
}

// Browsers can evict a cached file, or lose the bytes behind its metadata,
// while the transcript and edits remain. Those edits only need the original.
async function canReadTail(blob: Blob) {
  try {
    // A damaged WebKit entry can report the original size but return just
    // one byte for every slice. Checking only the last byte misses this.
    const length = Math.min(16, blob.size)
    return (await blob.slice(-length).arrayBuffer()).byteLength === length
  } catch {
    return false
  }
}
async function findMissing(row: DraftSummary, blobs: (Blob | undefined)[], signal?: AbortSignal) {
  const missing = new Set(row.external)
  const lost: number[] = []
  const unreadable = new Set<number>()
  // Bound the whole check, including a native read that never settles.
  let expired = false
  let expire!: () => void
  const deadline = new Promise<false>((resolve) => {
    expire = () => {
      expired = true
      resolve(false)
    }
  })
  const timer = setTimeout(expire, 15000)
  signal?.addEventListener('abort', expire, { once: true })
  try {
    for (const [i, blob] of blobs.entries()) {
      if (missing.has(i)) continue
      if (!blob || blob.size !== (row.sources?.[i]?.bytes ?? row.bytes)) {
        lost.push(i)
      } else {
        if (!expired && (await Promise.race([canReadTail(blob), deadline]))) continue
        unreadable.add(i)
      }
      missing.add(i)
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', expire)
  }
  signal?.throwIfAborted()
  // Record only a definite loss. A read can fail temporarily, and marking
  // that copy external would lock the user out of media that still exists.
  if (lost.length) await markLost(row, lost).catch(() => {})
  return { missing: [...missing].sort((a, b) => a - b), unreadable }
}
function markLost(row: DraftSummary, lost: number[]) {
  return transact<void>('readwrite', ['drafts', 'media'], ({ store, read }, done) => {
    const index = store('drafts'),
      media = store('media')
    read(index.get(row.id), (latest?: DraftSummary) => {
      if (latest?.revision !== row.revision) throw conflict()
      const external = new Set(latest.external)
      let left = lost.length
      for (const i of lost) {
        const key = i ? [row.id, i] : row.hash
        // Another tab may have cached this original again since the first read.
        read(media.get(key), (value?: Blob | ArrayBuffer) => {
          if (storedBlob(value)?.size !== (row.sources?.[i]?.bytes ?? row.bytes)) {
            external.add(i)
            // A truncated copy would stop another draft from caching a good one.
            media.delete(key)
          }
          if (--left) return
          if (external.size > (latest.external?.length ?? 0))
            index.put({ ...latest, external: [...external].sort((a, b) => a - b) })
          done()
        })
      }
    })
  })
}

// The user just supplied verified originals. Keep them, so the next visit does
// not ask again. Replacing an unreadable copy takes no extra room. Anything
// else, such as a draft that never fitted, is only tried with room to spare.
async function keepOriginals(
  row: DraftSummary,
  files: Map<number, Blob>,
  unreadable: Set<number>,
  signal?: AbortSignal,
): Promise<number[] | undefined> {
  const absent = [...files].filter(([i]) => !unreadable.has(i))
  const bytes = absent.reduce((sum, [, file]) => sum + file.size, 0)
  if (absent.length && ((await storageState()).free ?? 0) < 2 * bytes)
    for (const [i] of absent) files.delete(i)
  if (!files.size || !(await supportsBlobs())) return
  const save = ({ store, read }: Access, done: (left: number[]) => void) => {
    const index = store('drafts')
    read(index.get(row.id), (latest?: DraftSummary) => {
      if (latest?.revision !== row.revision) throw conflict()
      const external = new Set(latest.external)
      for (const [i, file] of files) {
        store('media').put(file.slice(0, file.size, file.type), i ? [row.id, i] : row.hash)
        external.delete(i)
      }
      const left = [...external].sort((a, b) => a - b)
      index.put({ ...latest, external: left.length ? left : undefined })
      done(left)
    })
  }
  return transact<number[]>('readwrite', ['drafts', 'media'], save, signal)
}

// Completing a preview or correcting an old duration can replace word geometry. Ordinary edits rewrite
// just the mutable flags, speaker references, text corrections and the undo/redo log.
function snapshot({ tokens, undo, redo, sequence, versions }: History) {
  const chapters:[number,string][]=[]
  const deleted = new Uint8Array(tokens.length),
    speakers = new Uint32Array(tokens.length)
  const names = new Map<string, number>(),
    corrections: [number, string][] = [],
    unsure: number[] = [],
    gaps: [number, number][] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (!names.has(t.speaker)) names.set(t.speaker, names.size)
    speakers[i] = names.get(t.speaker)!
    deleted[i] = Number(t.deleted)
    if (t.keep !== undefined) gaps.push([i, t.keep])
    if (t.kind === 'word' && t.originalText !== undefined) corrections.push([i, t.text])
    if (t.unsure) unsure.push(i)
    if (t.chapter) chapters.push([i,t.chapter])
  }
  return { deleted, speakers, names: [...names.keys()], gaps, corrections, unsure, undo, redo, sequence, chapters, versions }
}
type Snapshot = ReturnType<typeof snapshot>
function unpack(tokens: Token[], state: Snapshot, meta: DraftSummary): History {
  if (
    !state ||
    !tokens?.length ||
    tokens.length !== meta.count ||
    state.deleted.length !== tokens.length ||
    state.speakers.length !== tokens.length ||
    !Array.isArray(state.names) ||
    (state.corrections !== undefined && !Array.isArray(state.corrections)) ||
    (state.unsure !== undefined && !Array.isArray(state.unsure)) ||
    !Array.isArray(state.gaps)
  )
    throw damaged()
  const partial = readPartial(meta.partial, meta.duration)
  // A short interjection may lie entirely inside a longer protected word.
  // Keep checking against the furthest active end, not just the last start.
  let furthest: Token | undefined
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i],
      speaker = state.names[state.speakers[i]]
    if (
      !t ||
      typeof speaker !== 'string' ||
      !Number.isFinite(t.start) ||
      !Number.isFinite(t.end) ||
      t.start < (tokens[i - 1]?.start ?? 0) ||
      (furthest &&
        t.start < furthest.end - 1e-7 &&
        !(t.kind === 'word' && furthest.kind === 'word' && t.protected && furthest.protected)) ||
      t.end <= t.start ||
      t.end > meta.duration + (i === tokens.length - 1 ? DECODER_DRIFT : 1e-7) ||
      (t.kind !== 'pause' && t.kind !== 'word') ||
      typeof t.text !== 'string' ||
      (t.reviewAfter !== undefined && (t.kind !== 'word' || typeof t.reviewAfter !== 'boolean'))
    )
      throw damaged()
    if (
      i === tokens.length - 1 &&
      t.kind === 'pause' &&
      (partial || (!state.sequence && t.end - t.start > TAIL_LIMIT + 1e-7))
    )
      t.protected = true
    if (!furthest || t.end > furthest.end) furthest = t
    t.speaker = speaker
    t.deleted = !t.protected && !!state.deleted[i]
  }
  const tailIndex =
    !partial &&
    meta.protectedFrom !== undefined &&
    tokens.at(-1)?.kind === 'pause' &&
    tokens.at(-1)?.protected
      ? tokens.length - 2
      : tokens.length - 1
  const tail = tokens[tailIndex]
  const beforeTail = tokens[tailIndex - 1]
  if (
    tail?.kind === 'pause' &&
    !tail.protected &&
    !tail.waveCut &&
    tail.reviewBefore === true &&
    tail.end - tail.start <= MIN_PAUSE + TIME_EPSILON &&
    beforeTail?.kind === 'word' &&
    !beforeTail.mediaOnly &&
    !beforeTail.reviewAfter
  )
    beforeTail.reviewAfter = true
  if(state.chapters!==undefined){
    if(!Array.isArray(state.chapters)||state.chapters.length>tokens.length)throw damaged()
    for(const [i,title] of state.chapters){
      if(!Number.isInteger(i)||tokens[i]?.kind!=='word'||tokens[i].mediaOnly||tokens[i].chapter||!validLabel(title)) throw damaged()
      tokens[i].chapter=title
    }
  }
  if(state.versions!==undefined){
    if(!Array.isArray(state.versions)||state.versions.length>MAX_VERSIONS||partial)throw damaged()
    for(const version of state.versions)versionFor(version,meta.sources??[meta])
  }
  if (partial) checkPartial(tokens, meta.duration, partial.seconds)
  for (const [i, text] of state.corrections ?? []) {
    const t = tokens[i]
    if (
      !Number.isInteger(i) ||
      t?.kind !== 'word' ||
      t.originalText !== undefined ||
      // A structured replacement can correct a whole subtitle cue even
      // when the spelling change is only one word in a long sentence.
      !validCorrection(text, meta.sources ? Infinity : 120)
    )
      throw damaged()
    t.originalText = t.text
    t.text = text
  }
  // Confirming a word clears its mark without a new script.
  for (const i of state.unsure ?? []) {
    if (!Number.isInteger(i) || tokens[i]?.kind !== 'word') throw damaged()
    tokens[i].unsure = true
  }
  for (const [i, keep] of state.gaps) {
    const t = tokens[i]
    if (t?.kind !== 'pause' || !Number.isFinite(keep) || keep <= 0 || keep >= t.end - t.start)
      throw damaged()
    if (!t.protected) t.keep = keep
  }
  function validRough(p: Extract<Patch, { type: 'rough' }>) {
    if (
      !Array.isArray(p.gaps) ||
      !Array.isArray(p.prior) ||
      p.gaps.length !== p.prior.length ||
      !Number.isFinite(p.keep) ||
      p.keep <= 0
    )
      return false
    const unique = new Set([...p.indices, ...p.gaps])
    if (unique.size !== p.indices.length + p.gaps.length) return false
    return p.gaps.every((i, j) => {
      const t = tokens[i]
      const prior = p.prior[j]
      return (
        Number.isInteger(i) &&
        t?.kind === 'pause' &&
        !t.protected &&
        p.keep < t.end - t.start &&
        (prior === null || (Number.isFinite(prior) && prior > p.keep && prior < t.end - t.start))
      )
    })
  }
  function valid(p: Patch) {
    return (
      p &&
      Array.isArray(p.indices) &&
      p.indices.every(
        (i) =>
          Number.isInteger(i) &&
          tokens[i] &&
          (p.type === 'rename' || p.type === 'correct' || p.type === 'chapter' || !tokens[i].protected),
      ) &&
      (p.type === 'toggle' ||
        (p.type === 'rough' && validRough(p)) ||
        (p.type==='chapter' && p.indices.length===1 && tokens[p.indices[0]].kind==='word' &&
          (p.from===''||validLabel(p.from))&&(p.to===''||validLabel(p.to))) ||
        (p.type === 'correct' &&
          p.indices.length === 1 &&
          tokens[p.indices[0]].kind === 'word' &&
          typeof p.from === 'string' &&
          !!p.from.trim() &&
          validCorrection(p.to)) ||
        (p.type === 'rename' && typeof p.from === 'string' && typeof p.to === 'string') ||
        (p.type === 'shorten' &&
          Number.isFinite(p.keep) &&
          Array.isArray(p.prior) &&
          p.prior.length === p.indices.length))
    )
  }
  const { undo, redo } = state
  if (!Array.isArray(undo) || !Array.isArray(redo)) throw damaged()
  const current = tokens
  const lengths = meta.sources?.map((s) => s.duration) ?? [meta.duration]
  function check(sequence: History['sequence']) {
    validateArrangement(sequence ? { tokens, sequence } : fromTrack(tokens, lengths[0]), lengths)
  }
  // A structural undo changes token indices. Validate preceding operations
  // against the script at that step, not against the current arrangement.
  function verifyStack(stack: Patch[], backwards: boolean) {
    tokens = current
    let sequence = state.sequence
    for (let i = stack.length - 1; i >= 0; i--) {
      const patch = stack[i]
      if (patch?.type === 'splice') {
        if (
          !meta.sources ||
          !Array.isArray(patch.before) ||
          !Array.isArray(patch.after) ||
          !Number.isInteger(patch.at) ||
          patch.at < 0 ||
          patch.at + (backwards ? patch.after : patch.before).length > tokens.length ||
          JSON.stringify(sequence) !== JSON.stringify(backwards ? patch.next : patch.previous)
        )
          throw damaged()
        const outgoing = backwards ? patch.after : patch.before
        for (let j = 0; j < outgoing.length; j++) {
          const a = outgoing[j],
            b = tokens[patch.at + j]
          if (
            !a ||
            a.kind !== b.kind ||
            a.start !== b.start ||
            a.end !== b.end ||
            !!a.protected !== !!b.protected ||
            (a.protected && (a.deleted || a.keep !== undefined))
          )
            throw damaged()
        }
        tokens = applySplice(tokens, patch, backwards)
        sequence = backwards ? patch.previous : patch.next
        check(sequence)
      } else if (!valid(patch)) throw damaged()
    }
  }
  if (state.sequence && (!meta.sources || Math.abs(sequenceLength(state.sequence) - meta.duration) > 1e-6))
    throw damaged()
  if (meta.sources) check(state.sequence)
  verifyStack(undo, true)
  verifyStack(redo, false)
  const history: History = {
    tokens: current,
    ...(state.versions?{versions:state.versions}:{}),
    undo,
    redo,
    ...(state.sequence ? { sequence: state.sequence } : {}),
  }
  restored.set(history, meta.revision)
  return history
}

export async function saveDraft(
  id: string,
  revision: number,
  track: Track,
  history: History,
): Promise<number> {
  return (await writeDraft(id, revision, track, history)).revision
}

export async function writeDraft(id: string, revision: number, track: Track, history: History) {
  const { file, hash } = track
  if (!file?.size || !hash || !history.tokens.length) throw damaged()
  const partial = readPartial(track.partial, track.duration)
  if (partial) checkPartial(history.tokens, track.duration, partial.seconds)
  const current = snapshot(history)
  const structured =
    !!history.sequence ||
    !!track.assets ||
    [...history.undo, ...history.redo].some((p) => p.type === 'splice')
  const assets = track.assets ?? [track]
  if (structured) {
    if (partial || assets.some((t) => !t.hash || !t.file.size)) throw damaged()
    validateArrangement(
      history.sequence
        ? { tokens: history.tokens, sequence: history.sequence }
        : fromTrack(history.tokens, assets[0].duration),
      assets.map((t) => t.duration),
    )
    if (history.sequence && Math.abs(sequenceLength(history.sequence) - track.duration) > 1e-6)
      throw damaged()
  }
  const stores = revision && !structured ? ['drafts', 'edits', 'scripts'] : STORES
  const buffers = await byteCache(id, revision, assets)
  let attemptedMedia = false
  const persist = (omitNewMedia: boolean) =>
    transact<{ revision: number; editsOnly: boolean }>('readwrite', stores, ({ read, store }, result) => {
      const index = store('drafts')
      read(index.get(id), (old?: DraftSummary) => {
        const boundary = old?.partial?.seconds
        const completed = boundary !== undefined && !partial
        const tail = history.tokens.at(-1)!
        if (
          old &&
          !structured &&
          !old.sources &&
          !isMp3(track) &&
          Math.abs(old.duration - track.duration) > DECODER_DRIFT
        )
          throw new DraftError(unsafeRecovery(false).message)
        const corrected = old && (old.duration !== track.duration || old.scriptEnd !== tail.end)
        const removedGuard =
          old?.protectedFrom !== undefined &&
          old.count === history.tokens.length + 1 &&
          !isMp3(track) &&
          track.duration <= old.protectedFrom &&
          old.duration - track.duration <= DECODER_DRIFT
        const appended =
          corrected &&
          history.tokens.length === old.count + 1 &&
          tail.kind === 'pause' &&
          tail.protected &&
          (tail.start === old.duration ||
            (old.scriptEnd === undefined &&
              !isMp3(track) &&
              Math.abs(tail.start - old.duration) <= DECODER_DRIFT)) &&
          tail.end === track.duration
        if (
          (old?.revision ?? 0) !== revision ||
          (old && old.hash !== hash) ||
          (old &&
            !completed &&
            ((!structured &&
              !old.sources &&
              old.count !== history.tokens.length &&
              !appended &&
              !removedGuard) ||
              old.partial?.seconds !== partial?.seconds ||
              old.partial?.language !== partial?.language ||
              savedModel(old.partial?.model) !== partial?.model))
        )
          throw conflict()
        if (completed && !history.tokens.some((t) => t.kind === 'word' && t.end > boundary)) throw damaged()
        const external: number[] = []
        if (old?.external?.includes(0)) external.push(0)
        const skipPrimary = omitNewMedia || !!(buffers && !buffers.has(0))
        if (!old && !skipPrimary) {
          const media = store('media')
          read(media.getKey(hash), (key) => {
            if (key === undefined) {
              const bytes = buffers?.get(0) ?? file.slice(0, file.size, file.type)
              attemptedMedia = true
              media.add(bytes, hash)
            }
          })
        }
        // A single word can replace the preview lock without changing the count.
        // Replace the script, edits and marker atomically, retaining the same Blob.
        if (structured) {
          // Additional blobs belong to this draft. Keep them across undo/redo,
          // reference the primary blob by its existing shared hash as before.
          const media = store('media')
          for (let i = 1; i < assets.length; i++) {
            if (old?.sources?.[i]?.hash === assets[i].hash) {
              if (old.external?.includes(i)) external.push(i)
              continue
            }
            if (omitNewMedia || (buffers && !buffers.has(i))) {
              external.push(i)
              if (old?.sources?.[i]) media.delete([id, i])
              continue
            }
            const f = assets[i].file
            const bytes = buffers?.get(i) ?? f.slice(0, f.size, f.type)
            attemptedMedia = true
            media.put(bytes, [id, i])
          }
          for (let i = assets.length; i < (old?.sources?.length ?? 0); i++) media.delete([id, i])
        }
        if (!old || completed || corrected || structured || old.sources) {
          store('scripts').put(
            history.tokens.map(
              ({
                start,
                end,
                text,
                originalText,
                originalPart,
                keepSide,
                spaceBefore,
                kind,
                protected: guard,
                reviewBefore,
                reviewAfter,
                audible,
                breakBefore,
                mediaOnly,
                leadIn,
                waveCut,
                trim,
              }) => ({
                start,
                end,
                text: originalText ?? text,
                ...(spaceBefore !== undefined ? { spaceBefore } : {}),
                ...(originalPart !== undefined ? { originalPart } : {}),
                ...(keepSide ? { keepSide } : {}),
                ...(breakBefore ? { breakBefore: true } : {}),
                ...(mediaOnly ? { mediaOnly: true } : {}),
                ...(waveCut ? { waveCut: true } : {}),
                ...(trim ? { trim } : {}),
                ...(leadIn ? { leadIn } : {}),
                kind,
                ...(guard ? { protected: true } : {}),
                ...(reviewBefore ? { reviewBefore: true } : {}),
                ...(kind === 'word' && reviewAfter ? { reviewAfter: true } : {}),
                ...(kind === 'pause' && audible ? { audible: true } : {}),
              }),
            ),
            id,
          )
        }
        const now = Date.now()
        const meta: DraftSummary = {
          id,
          revision: revision + 1,
          ...(structured
            ? {
                sources: assets.map((t) => ({
                  name: t.name,
                  hash: t.hash,
                  type: t.file.type,
                  bytes: t.file.size,
                  lastModified: t.file.lastModified,
                  duration: t.duration,
                  demo: t.demo,
                })),
              }
            : {}),
          title: track.title,
          name: track.name,
          duration: track.duration,
          hash,
          updated: now,
          opened: now,
          bytes: file.size,
          type: file.type,
          lastModified: file.lastModified,
          demo: track.demo,
          demoLang: track.demoLang,
          partial,
          count: history.tokens.length,
          scriptEnd: tail.end,
          protectedFrom: tail.kind === 'pause' && tail.protected ? tail.start : undefined,
        }
        store('edits').put(current, id)
        const finish = () => {
          if (external.length) meta.external = external
          index.put(meta)
          result({ revision: meta.revision, editsOnly: external.length > 0 })
        }
        if (!old && skipPrimary) {
          // The quota failure may have been caused by a later asset. A
          // primary already cached by another draft takes no extra space.
          read(store('media').getKey(hash), (key) => {
            if (key === undefined) external.unshift(0)
            finish()
          })
        } else finish()
      })
    })
  try {
    return await persist(false)
  } catch (error) {
    // A request can succeed before the transaction itself aborts at commit.
    // Only retry a confirmed quota failure that actually tried to cache bytes.
    if (!attemptedMedia || !quota(error)) throw error
    return persist(true)
  }
}

/** A focus check should never reopen the media or change draft ordering. */
export function checkDraftRevision(id: string, revision: number) {
  return transact<void>('readonly', ['drafts'], ({ store, read }, done) => {
    read(store('drafts').get(id), (row?: DraftSummary) => {
      if (row?.revision !== revision) throw conflict()
      done()
    })
  })
}

export async function listDrafts(): Promise<DraftSummary[]> {
  return transact('readonly', ['drafts'], ({ store, read }, result) => {
    read(store('drafts').getAll(), (rows: DraftSummary[]) =>
      result(rows.sort((a, b) => b.opened - a.opened || b.updated - a.updated)),
    )
  })
}
export function deleteDraft(id: string, revision: number) {
  return transact<void>('readwrite', STORES, ({ store, read }, done) => {
    const index = store('drafts')
    read(index.get(id), (row?: DraftSummary) => {
      if (!row || row.revision !== revision) throw conflict()
      for (let i = 1; i < (row.sources?.length ?? 0); i++) store('media').delete([id, i])
      index.delete(id)
      store('edits').delete(id)
      store('scripts').delete(id)
      // Edits-only references require a relink and do not own a cached
      // primary. Keep the Blob only for drafts that actually use it.
      read(index.index('byHash').getAll(row.hash), (others: DraftSummary[]) => {
        if (!others.some((d) => !d.external?.includes(0))) store('media').delete(row.hash)
        done()
      })
    })
  })
}

type Decode = (
  file: File,
  demo: boolean,
  signal?: AbortSignal,
  onStatus?: (s: string) => void,
  cachedHash?: string,
) => Promise<Track>
export async function loadDraft(
  id: string,
  signal?: AbortSignal,
  onStatus?: (s: string) => void,
  decode?: Decode,
  touch = true,
  originals: readonly File[] = [],
): Promise<DraftProject> {
  signal?.throwIfAborted()
  const {
    row,
    blob: cached,
    script,
    edits,
    extraBlobs,
  } = await transact<{
    extraBlobs: (Blob | undefined)[]
    row: DraftSummary
    blob: Blob | undefined
    script: Token[]
    edits: Snapshot
  }>('readonly', STORES, ({ store, read }, result) => {
    read(store('drafts').get(id), (row?: DraftSummary) => {
      if (!row) throw conflict()
      const script = store('scripts').get(id)
      const edits = store('edits').get(id)
      const related = row.sources?.slice(1).map((_, i) => store('media').get([id, i + 1])) ?? []
      // Regular Blob values stay on disk. Only the bounded fallback needs rewrapping.
      read(store('media').get(row.hash), (blob: Blob | ArrayBuffer | undefined) =>
        result({
          row,
          blob: storedBlob(blob),
          script: script.result,
          edits: edits.result,
          extraBlobs: related.map((r) => storedBlob(r.result)),
        }),
      )
    })
  })
  signal?.throwIfAborted()
  let blob = cached
  const { missing: external, unreadable } = await findMissing(row, [cached, ...extraBlobs], signal)
  signal?.throwIfAborted()
  if (external.length) {
    const draft = { id, revision: row.revision }
    if (!originals.length) throw new NeedsOriginal(external, draft)
    // Match by verified bytes, never by a filename, selection order or size alone.
    const wanted = external.map((i) => row.sources?.[i] ?? (i === 0 ? row : undefined))
    if (wanted.some((s) => !s)) throw damaged()
    const missing = new Map(wanted.map((s) => [s!.hash, s!.bytes]))
    const verified = new Map<string, File>()
    for (const file of originals) {
      if (!missing.size) break
      if (![...missing.values()].includes(file.size)) continue
      onStatus?.(tr('正在校验原片…', 'Verifying original media…'))
      const hash = await fingerprint(file, signal)
      if (missing.get(hash) === file.size) {
        verified.set(hash, file)
        missing.delete(hash)
      }
    }
    signal?.throwIfAborted()
    if (missing.size)
      throw new NeedsOriginal(
        external,
        draft,
        tr(
          '文件与草稿不匹配。请选择列出的所有原片，未修改草稿。',
          'Selection does not match. Choose all listed originals. Your draft is unchanged.',
        ),
      )
    external.forEach((i, n) => {
      const original = verified.get(wanted[n]!.hash)!
      if (i === 0) blob = original
      else extraBlobs[i - 1] = original
    })
  }
  if (!blob || blob.size !== row.bytes) throw damaged()
  let history = unpack(script, edits, row)
  const file = new File([blob], row.name, { type: row.type, lastModified: row.lastModified })
  const makeTrack = decode ?? (await import('./media')).makeTrack
  let track: Track
  const extras: Track[] = []
  try {
    track = await makeTrack(file, row.demo, signal, onStatus, row.hash)
  } catch {
    signal?.throwIfAborted()
    throw new DraftError(
      tr(
        '此浏览器无法解码草稿中的媒体，原草稿仍保留在本机。',
        'This browser could not decode the saved media. Your draft is still stored locally.',
      ),
    )
  }
  try {
    signal?.throwIfAborted()
    if (track.hash !== row.hash) throw damaged()
    const mp3 = isMp3(track)
    if (row.sources) {
      if (
        !row.sources.length ||
        row.sources[0].hash !== track.hash ||
        Math.abs(row.sources[0].duration - track.duration) > DECODER_DRIFT
      )
        throw damaged()
      // Keep verified media identity and the authored clock together. Decoder
      // padding belongs to the sample reader, not subsequent draft revisions.
      track = { ...track, duration: row.sources[0].duration }
      for (let i = 0; i < extraBlobs.length; i++) {
        signal?.throwIfAborted()
        const source = row.sources[i + 1],
          extra = extraBlobs[i]
        if (!extra || extra.size !== source.bytes) throw damaged()
        const file = new File([extra], source.name, {
          type: source.type,
          lastModified: source.lastModified,
        })
        const decoded = await makeTrack(file, source.demo, signal, onStatus, source.hash)
        extras.push({ ...decoded, duration: source.duration })
        if (decoded.hash !== source.hash || Math.abs(decoded.duration - source.duration) > DECODER_DRIFT)
          throw damaged()
      }
    } else
      try {
        const saved = scriptDuration(script.at(-1), row.duration, track.duration, mp3)
        if (saved !== track.duration) {
          // Recheck immutable bytes before migrating edits. Persist only on
          // the next explicit change, under the ordinary revision check.
          if (row.partial && row.partial.seconds >= track.duration) throw unsafeRecovery(mp3)
          onStatus?.(tr('重新核对原片…', 'Rechecking the source media…'))
          if ((await fingerprint(file, signal)) !== row.hash) throw damaged()
          history = correctDuration(history, saved, track.duration, mp3)
          restored.set(history, row.revision)
        }
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof DraftError) throw error
        throw new DraftError(unsafeRecovery(mp3).message)
      }
    // Touching the recent list is optional. Even if storage is full, the
    // read-only retry must still check for a concurrent save or deletion.
    const verify = (update: boolean) =>
      transact<void>(update ? 'readwrite' : 'readonly', ['drafts'], ({ store, read }, done) => {
        const index = store('drafts')
        read(index.get(id), (latest?: DraftSummary) => {
          signal?.throwIfAborted()
          if (latest?.revision !== row.revision) throw conflict()
          if (update) index.put({ ...latest, opened: Date.now() })
          done()
        })
      })
    try {
      await verify(touch)
    } catch (error) {
      signal?.throwIfAborted()
      if (!touch || error instanceof DraftError) throw error
      await verify(false)
    }
    signal?.throwIfAborted()
    if (external.length) {
      const files = new Map(external.map((i) => [i, i ? extraBlobs[i - 1]! : blob!]))
      const keep = () => keepOriginals(row, files, unreadable, signal).catch(() => undefined)
      const left = (touch && (await keep())) || external
      signal?.throwIfAborted()
      if (left.length) compact.add(history)
    }
    const partial = readPartial(row.partial, track.duration)
    return {
      track: { ...track, title: row.title, demoLang: row.demoLang, partial },
      history,
      tokens: history.tokens,
      draftId: id,
      ...(extras.length ? { extras } : {}),
    }
  } catch (error) {
    track.buffer.dispose?.()
    for (const t of extras) t.buffer.dispose?.()
    throw error
  }
}

export async function latestDraft(
  signal?: AbortSignal,
  onStatus?: (s: string) => void,
  decode?: Decode,
): Promise<DraftProject | null> {
  try {
    const [latest] = await listDrafts()
    return latest ? await loadDraft(latest.id, signal, onStatus, decode, false) : null
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof NeedsOriginal) throw error
    throw new DraftError(draftMessage(error))
  }
}
