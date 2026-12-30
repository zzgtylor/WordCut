import type { Word } from './edl'
import { captureSeams, mergeWindow, restoreSeams, windows, type AsrWindow, type SeamEvidence } from './localAsrAudio'
import models from './localModels.json' with { type: 'json' }
import type { LocalModel } from './localModel'
import type { Span } from './recognize'

const KEEP_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_CHECKPOINT_JOBS = 8
const DB = 'wordcut-local-asr'
type Job = { id: string; owner: string; updated: number }
type Part = AsrWindow & {
  words: Word[]
  seams?: SeamEvidence
  detectedLanguage?: string
  /** Voice this window could not read, in seconds of the recording. */
  unread?: Span[]
  skipped?: boolean
}

// Store a window's own words, including both overlap margins. On reload the
// same boundary alignment runs as in uninterrupted inference. No PCM is saved.
function validPart(part: Part, window?: AsrWindow): boolean {
  if (
    !window ||
    !part ||
    part.start !== window.start ||
    part.end !== window.end ||
    part.from !== window.from ||
    part.to !== window.to ||
    !Array.isArray(part.words) ||
    (part.detectedLanguage !== undefined && !/^[a-z]{2,3}$/.test(part.detectedLanguage))
  )
    return false
  if (
    part.unread !== undefined &&
    !(
      Array.isArray(part.unread) &&
      part.unread.every(
        (s) =>
          Array.isArray(s) &&
          s.length === 2 &&
          s.every(Number.isFinite) &&
          s[0] >= window.start &&
          s[1] >= s[0] &&
          s[1] <= window.end,
      )
    )
  )
    return false
  let last = window.start
  for (const word of part.words) {
    if (
      !word ||
      typeof word.text !== 'string' ||
      !word.text.trim() ||
      !(
        Number.isFinite(word.start) &&
        Number.isFinite(word.end) &&
        word.start >= last &&
        word.end > word.start &&
        word.end <= window.end
      )
    )
      return false
    last = word.end
  }
  return true
}

// Defer cleanup until the editor accepts the whole import. Cancellation,
// script conversion errors or a later file failing leave the prefix usable.
export type PendingCheckpoints = Array<() => Promise<boolean>>
export function clearCheckpoints(pending: PendingCheckpoints) {
  return Promise.allSettled(pending.splice(0).map((clear) => clear()))
}

// Blocked databases must never prevent inference.
function connect(signal?: AbortSignal) {
  signal?.throwIfAborted()
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1)
    let closed = false
    const fail = () => {
      closed = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', fail)
      reject(signal?.reason ?? new Error('Checkpoint storage unavailable'))
    }
    const timeout = setTimeout(fail, 3000)
    signal?.addEventListener('abort', fail, { once: true })
    request.onblocked = request.onerror = fail
    request.onupgradeneeded = () => {
      request.result.createObjectStore('jobs', { keyPath: 'id' })
      request.result.createObjectStore('parts')
    }
    request.onsuccess = () => {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', fail)
      if (closed) request.result.close()
      else resolve(request.result)
    }
  })
}

async function atomic(run: (jobs: IDBObjectStore, parts: IDBObjectStore) => void, signal?: AbortSignal) {
  const db = await connect(signal)
  try {
    signal?.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['jobs', 'parts'], 'readwrite')
      function release() {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
      }
      function cancel() {
        try {
          tx.abort()
        } catch {
          // A committed removal can no longer be canceled. Deliver the
          // result on completion, even if the caller canceled in that tick.
          return
        }
        release()
        reject(signal?.reason)
      }
      const timer = setTimeout(() => {
        release()
        try {
          tx.abort()
        } catch {
          /* already closing */
        }
        reject(new Error('Checkpoint transaction timed out'))
      }, 15000)
      signal?.addEventListener('abort', cancel, { once: true })
      tx.oncomplete = () => {
        release()
        resolve()
      }
      tx.onabort = () => {
        release()
        reject(tx.error)
      }
      try {
        run(tx.objectStore('jobs'), tx.objectStore('parts'))
      } catch (error) {
        release()
        tx.abort()
        reject(error)
      }
    })
  } finally {
    db.close()
  }
}

/** An interrupted job is keyed to the exact original, range, recognition
 * settings and model revision. Only a contiguous, verified prefix can resume. */
export async function openCheckpoint(
  hash: string,
  language: string,
  model: LocalModel | 'cloud-whisper-v3-turbo',
  start: number,
  end: number,
  speaker: string,
  signal?: AbortSignal,
) {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Invalid media fingerprint')
  const revision = model === 'cloud-whisper-v3-turbo' ? 'v2' : models.models[model].revision
  const id = JSON.stringify([1, hash, language, model, revision, start, end])
  const owner = crypto.getRandomValues(new Uint32Array(4)).join('-')
  const range = (key: string) => IDBKeyRange.bound([key, 0], [key, Infinity])
  const words: Word[] = []
  const unread: Span[] = []
  let skipped = false
  let from = start
  let detectedLanguage: string | undefined
  await atomic((jobs, parts) => {
    const request = jobs.getAll()
    request.onsuccess = () => {
      const now = Date.now()
      const records: Job[] = request.result
      const recent = records.filter((j) => j.updated > now - KEEP_MS)
      const keep = new Set(
        recent
          .filter((j) => j.id !== id)
          .sort((a, b) => b.updated - a.updated)
          .slice(0, MAX_CHECKPOINT_JOBS - 1)
          .map((j) => j.id),
      )
      for (const job of records) {
        if (job.id === id ? job.updated > now - KEEP_MS : keep.has(job.id)) continue
        parts.delete(range(job.id))
        jobs.delete(job.id)
      }
      jobs.put({ id, owner, updated: now })
      const cursor = parts.openCursor(range(id))
      const slices = windows(start, end)
      cursor.onsuccess = () => {
        const current = cursor.result
        if (!current) return
        const part: Part = current.value
        const expected = slices.next()
        if (
          expected.done ||
          !validPart(part, expected.value) ||
          !restoreSeams(part.words, part.seams) ||
          (current.key as IDBValidKey[])[1] !== part.from ||
          (detectedLanguage && detectedLanguage !== part.detectedLanguage)
        ) {
          // A missing or corrupt row invalidates everything after it.
          parts.delete(IDBKeyRange.bound(current.key, [id, Infinity]))
          return
        }
        for (const word of part.words) word.speaker = speaker
        mergeWindow(words, part.words, part.from)
        unread.push(...(part.unread ?? []))
        skipped ||= part.skipped === true
        from = part.to
        detectedLanguage = part.detectedLanguage
        current.continue()
      }
    }
  }, signal)

  // A second tab may have resumed or completed this job. The older writer
  // may finish its local work, but cannot append to or clear the newer job.
  async function commit(part?: Part, requestSignal?: AbortSignal) {
    let active = false
    await atomic((jobs, parts) => {
      const request = jobs.get(id)
      request.onsuccess = () => {
        if (request.result?.owner !== owner) return
        active = true
        if (part) {
          parts.put(part, [id, part.from])
          jobs.put({ id, owner, updated: Date.now() })
        } else {
          parts.delete(range(id))
          jobs.delete(id)
        }
      }
    }, requestSignal)
    return active
  }

  return {
    from,
    words,
    unread,
    skipped,
    detectedLanguage,
    save: (
      window: AsrWindow,
      words: Word[],
      detectedLanguage?: string,
      unread?: Span[],
      skipped?: boolean,
    ) => commit({ ...window, words, seams: captureSeams(words), detectedLanguage, unread, skipped }, signal),
    clear: (requestSignal?: AbortSignal) => commit(undefined, requestSignal),
  }
}
