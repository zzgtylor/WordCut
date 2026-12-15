import { useLayoutEffect, useState } from 'react'
import type { History } from './edl'
import type { Track } from './project'
import { draftMessage, draftRevision, editsOnly, writeDraft } from './drafts'

type Snapshot = { track: Track; history: History }
type Status = { editsOnly?: boolean; status: 'idle' | 'saving' | 'saved' | 'error'; error: string }
type Report = (status: Status) => void

/** Only one transaction at a time per editor. Superseded writes coalesce into
 * the latest immutable React snapshot, including all intervening undo steps. */
export function draftWriter(id: string, revision: number, report: Report) {
  let running = false,
    next: Snapshot | undefined
  async function flush() {
    running = true
    while (next) {
      const { track, history } = next
      next = undefined
      try {
        const saved = await writeDraft(id, revision, track, history)
        revision = saved.revision
        if (!next) report({ status: 'saved', error: '', editsOnly: saved.editsOnly })
      } catch (error) {
        if (!next) report({ status: 'error', error: draftMessage(error) })
      }
    }
    running = false
  }
  return (track: Track, history: History) => {
    next = { track, history }
    report({ status: 'saving', error: '' })
    if (!running) void flush()
  }
}

/** The parent mounts one editor per project. Never save the stock demo over
 * an existing draft when the user has only opened the app or changed language. */
export function useDrafts(track: Track, history: History, initialId: string | undefined, dirty: boolean) {
  const [state, setState] = useState<Status>({
    editsOnly: editsOnly(history),
    status: initialId ? 'saved' : 'idle',
    error: '',
  })
  const [session] = useState(() => {
    // getRandomValues also works when a local deployment is served over HTTP.
    const id =
      initialId ??
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('')
    const save = draftWriter(id, initialId ? (draftRevision(history) ?? -1) : 0, setState)
    const last: Snapshot | undefined = initialId ? { track, history } : undefined
    return { id, save, last }
  })
  useLayoutEffect(() => {
    if (track.pendingHash) return
    const { last } = session
    if (!last && track.demo && !dirty) return
    if (last && last.history === history && last.track.title === track.title) return
    session.last = { track, history }
    // Keep the write alive if the user switches projects while IDB is persisting.
    session.save(track, history)
  }, [track, history, session, dirty])
  return {
    id: session.id,
    ...state,
    retry() {
      if (!track.pendingHash && state.status === 'error') session.save(track, history)
    },
  }
}
