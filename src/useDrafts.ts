import { useEffect, useLayoutEffect, useState } from 'react'
import type { History } from './edl'
import type { Track } from './project'
import { keepStorageOnce } from './storage'
import {
  checkDraftRevision,
  DraftConflict,
  draftMessage,
  draftRevision,
  editsOnly,
  writeDraft,
} from './drafts'

type Snapshot = { track: Track; history: History }
type Status = {
  revision?: number
  editsOnly?: boolean
  stale?: boolean
  status: 'idle' | 'saving' | 'saved' | 'error'
  error: string
}
function failed(error: unknown, revision: number): Status {
  return { status: 'error', revision, stale: error instanceof DraftConflict, error: draftMessage(error) }
}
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
        if (!next) report({ status: 'saved', revision, error: '', editsOnly: saved.editsOnly })
      } catch (error) {
        if (!next) report(failed(error, revision))
      }
    }
    running = false
  }
  return (track: Track, history: History) => {
    next = { track, history }
    report({ status: 'saving', revision, error: '' })
    if (!running) void flush()
  }
}

/** The parent mounts one editor per project. Never save the stock demo over
 * an existing draft when the user has only opened the app or changed language. */
export function useDrafts(track: Track, history: History, initialId: string | undefined, dirty: boolean) {
  const [state, setState] = useState<Status>({
    revision: initialId ? draftRevision(history) : undefined,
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
  useLayoutEffect(() => {
    const { revision } = state
    if (state.status !== 'saved' || revision === undefined) return
    let active = true
    let checking = false
    function verify() {
      if (checking || revision === undefined) return
      checking = true
      void checkDraftRevision(session.id, revision)
        .catch((error) => {
          // A delayed read must not invalidate a newer local save.
          if (active) setState((current) => (current === state ? failed(error, revision) : current))
        })
        .finally(() => {
          checking = false
        })
    }
    function visible() {
      if (document.visibilityState === 'visible') verify()
    }
    window.addEventListener('focus', verify)
    window.addEventListener('pageshow', verify)
    document.addEventListener('visibilitychange', visible)
    return () => {
      active = false
      window.removeEventListener('focus', verify)
      window.removeEventListener('pageshow', verify)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [state, session])
  const keep = state.status === 'saved' && !track.demo
  useEffect(() => {
    // Wait until there is a real project to protect. Demos can be reloaded.
    if (keep) void keepStorageOnce()
  }, [keep, session])
  return {
    id: session.id,
    ...state,
    retry() {
      if (!track.pendingHash && state.status === 'error') session.save(track, history)
    },
  }
}
