import { splitPlan } from './sequence'
import { activeSources } from './cloudProject'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { CloudProgress } from './cloudClient'
import { MOVIE_PART, MOVIE_OUTPUT, MOVIE_CLIPS, type MovieState, type MovieAction } from './movieProtocol'

import type { Track } from './project'
import { buildPlan, type Token } from './edl'
import { renderDocument } from './cloudClient'
import { MOVIE_SECONDS, MOVIE_JSON, movieManifest, type MovieResolution } from './movieProtocol'

export function movieEdit(track: Track, tokens: Token[], resolution: MovieResolution) {
  if (!track.video) throw Error('media')
  if (track.duration > MOVIE_SECONDS) throw Error('movie-duration')
  const { docText, media } = renderDocument(track, tokens, false, MOVIE_SECONDS)
  if (media.length !== 1) throw Error('sources')
  const file = media[0]
  const { assets, sequence } = activeSources(track)
  const plan = buildPlan(tokens, track.duration)
  const count = sequence ? splitPlan(sequence, plan).length : plan.clips.length
  if (count > MOVIE_CLIPS) throw Error('movie-clips')
  const data = movieManifest({
    tracks: assets[0].movieTracks,
    version: 1,
    bytes: file.size,
    expected: plan.total,
    resolution,
    doc: JSON.parse(docText),
  })
  const manifest = new Blob([JSON.stringify(data)], { type: 'application/json' })
  if (manifest.size > MOVIE_JSON) throw Error('document')
  return { file, manifest }
}

function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

// Keep an opaque job handle in this tab only. The manifest hash binds a
// resume to the same original, exact cut and output settings.
async function handle(manifest: Blob) {
  const key = 'wc-movie-' + bytesToHex(sha256(new Uint8Array(await manifest.arrayBuffer())))
  try {
    const id = sessionStorage.getItem(key) || crypto.randomUUID()
    sessionStorage.setItem(key, id)
    return {
      id,
      forget: () => {
        try {
          sessionStorage.removeItem(key)
        } catch {
          /* optional storage */
        }
      },
    }
  } catch {
    return { id: crypto.randomUUID(), forget: () => {} }
  }
}

type Network = { send: typeof fetch; wait: typeof pause }
type Prepared = ReturnType<typeof movieEdit>

export async function runMovie(
  { file, manifest }: Prepared,
  signal: AbortSignal,
  report: (step: CloudProgress) => void,
  sink: WritableStream<Uint8Array>,
  // A bare fetch stored on an object receives that object as the Window receiver.
  net: Network = { send: (...args) => fetch(...args), wait: pause },
) {
  const { id, forget } = await handle(manifest)
  const writer = sink.getWriter()
  let accepted = false,
    complete = false,
    interrupted = false
  const hash = sha256.create()
  const transient = (e: unknown) => e instanceof Error && ['network', 'waiting'].includes(e.message)
  async function request(action: MovieAction, body?: Blob, offset = 0) {
    const cleanup = action === 'cancel'
    const ac = new AbortController()
    const stopped = () => ac.abort(signal.reason)
    if (!cleanup) {
      signal.throwIfAborted()
      signal.addEventListener('abort', stopped, { once: true })
    }
    const timer = setTimeout(() => ac.abort(), cleanup ? 8000 : 120000)
    try {
      let res: Response
      try {
        res = await net.send('/api/cloud/movie', {
          method: 'POST',
          signal: ac.signal,
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          headers: { 'x-wordcut-action': action, 'x-wordcut-id': id, 'x-wordcut-offset': String(offset) },
          body,
        })
      } catch {
        if (!cleanup) signal.throwIfAborted()
        throw Error('network')
      }
      if (!res.ok) {
        const errors: Record<number, string> = {
          401: 'locked',
          404: 'expired',
          409: 'busy',
          413: 'movie-size',
          429: 'waiting',
          503: 'movie-offline',
          507: 'storage',
        }
        throw Error(errors[res.status] ?? (res.status >= 500 ? 'network' : 'protocol'))
      }
      if (!cleanup) signal.throwIfAborted()
      if (action === 'read')
        return new Uint8Array(
          await res.arrayBuffer().catch(() => {
            throw Error('network')
          }),
        )
      return (await res.json().catch(() => {
        throw Error('network')
      })) as MovieState
    } finally {
      signal.removeEventListener('abort', stopped)
      clearTimeout(timer)
    }
  }
  async function retry<A>(fn: () => Promise<A>) {
    for (let n = 0; ; n++) {
      try {
        return await fn()
      } catch (e) {
        signal.throwIfAborted()
        if (!transient(e) || n >= 3) throw e
        await net.wait(1500 * 2 ** n, signal)
      }
    }
  }
  async function state(action: MovieAction, blob?: Blob, offset?: number) {
    const s = (await request(action, blob, offset)) as MovieState
    if (
      !s ||
      !['uploading', 'rendering', 'ready', 'failed'].includes(s.phase) ||
      !Number.isSafeInteger(s.offset) ||
      s.offset < 0 ||
      s.offset > file.size ||
      (s.offset !== file.size && (s.phase !== 'uploading' || s.offset % MOVIE_PART !== 0))
    )
      throw Error('protocol')
    return s
  }
  try {
    report({ stage: 'connecting' })
    let s = await retry(() => state('create', manifest))
    accepted = true
    let lost = 0
    while (s.phase === 'uploading' && s.offset < file.size) {
      const offset = s.offset
      const end = Math.min(offset + MOVIE_PART, file.size)
      report({ stage: 'uploading', fraction: offset / file.size })
      try {
        s = await state('push', file.slice(offset, end), offset)
        if (s.offset !== end) throw Error('protocol')
        lost = 0
      } catch (e) {
        signal.throwIfAborted()
        if (!transient(e) || ++lost > 3) throw e
        // The previous upload may have arrived before the connection broke.
        // Read the acknowledged offset before deciding which bytes to send.
        await net.wait(1500 * lost, signal)
        s = await retry(() => state('create', manifest))
      }
    }
    if (s.phase === 'uploading') s = await retry(() => state('finish'))
    while (s.phase === 'rendering') {
      report({ stage: 'processing', fraction: s.progress })
      await net.wait(6000, signal)
      s = await retry(() => state('status'))
    }
    if (s.phase === 'failed') throw Error(s.error || 'render')
    const { size, sha256: expected } = s
    if (
      s.phase !== 'ready' ||
      !size ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > MOVIE_OUTPUT ||
      !expected ||
      !/^[0-9a-f]{64}$/.test(expected)
    )
      throw Error('protocol')
    report({ stage: 'downloading', fraction: 0 })
    for (let at = 0; at < size; at += MOVIE_PART) {
      const bytes = (await retry(() => request('read', undefined, at))) as Uint8Array
      if (bytes.byteLength !== Math.min(MOVIE_PART, size - at)) throw Error('protocol')
      signal.throwIfAborted()
      hash.update(bytes)
      await writer.write(bytes)
      report({ stage: 'downloading', fraction: (at + bytes.length) / size })
    }
    if (bytesToHex(hash.digest()) !== expected) throw Error('checksum')
    signal.throwIfAborted()
    await writer.close()
    complete = true
  } catch (error) {
    interrupted =
      !signal.aborted &&
      (transient(error) || (error instanceof Error && ['locked', 'movie-offline'].includes(error.message)))
    signal.throwIfAborted()
    throw error
  } finally {
    hash.destroy()
    if (!complete) await writer.abort().catch(() => {})
    writer.releaseLock()
    if (!interrupted && (accepted || signal.aborted)) {
      // A lost cancel response may mean the service already removed it.
      // Retain the opaque handle until cleanup is acknowledged or has expired.
      for (let n = 0; n < 3; n++) {
        try {
          await request('cancel')
          forget()
          break
        } catch (error) {
          if (error instanceof Error && error.message === 'expired') {
            forget()
            break
          }
          if (!transient(error) || n === 2) break
          await net.wait(300 * (n + 1), new AbortController().signal)
        }
      }
    }
  }
}
