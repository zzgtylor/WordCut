import { useEffect, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { ErrorNote, message } from './Dialogs'
import { Modal } from './Modal'
import { tr } from './i18n'
import type { Track } from './project'
import { recognitionText } from './recognitionText'
import { completeHistory } from './partial'
import { inspectGaps } from './intake'
import { transcribeLocal, preferredDevice } from './localAsr'
import { usableModel } from './localModel'
import { clearCheckpoints, type PendingCheckpoints } from './localCheckpoint'
import type { History } from './edl'

// Opening from the preview bar starts one local job. A close, retry, or editor
// replacement must never commit a result belonging to a superseded attempt.
export function ContinueDialog({
  track,
  history,
  close,
  finish,
}: {
  track: Track
  history: History
  close: () => void
  finish: (next: History, notice?: string) => void
}) {
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const ac = new AbortController()
    const { signal } = ac
    async function continueLocal() {
      const partial = track.partial
      if (!partial) return
      setError('')
      setStatus(tr('准备继续转写…', 'Preparing to resume…'))
      try {
        signal.throwIfAborted()
        const pendingCheckpoints: PendingCheckpoints = []
        const raw = await transcribeLocal(track.buffer, {
          pendingCheckpoints,
          signal,
          device: attempt ? 'cpu' : preferredDevice(),
          startSeconds: partial.seconds,
          language: partial.language,
          // Previews made before v0.4.1 used Tiny without naming it.
          model: usableModel(partial.model ?? 'tiny'),
          mediaHash: track.hash,
          onProgress: (text) => {
            if (!signal.aborted) setStatus(text)
          },
        })
        signal.throwIfAborted()
        let notice: string | undefined
        const words = await recognitionText(raw, partial.language, (message) => {
          notice = message
        })
        signal.throwIfAborted()
        const next = completeHistory(history, words, track.duration, partial.seconds)
        next.tokens = await inspectGaps(next.tokens, track.buffer, signal)
        signal.throwIfAborted()
        finish(next, notice)
        void clearCheckpoints(pendingCheckpoints)
      } catch (e) {
        if (!signal.aborted) setError(message(e))
      }
    }
    void continueLocal()
    return () => ac.abort()
  }, [attempt, history, track])
  return (
    <Modal title={tr('继续本地转写', 'Continue local transcription')} close={close}>
      <p className="privacy">
        {tr(
          '从试剪结束处继续。已有剪辑和撤销记录都会保留，取消后可再试。',
          'Resuming where the preview stopped. Your edits and undo history stay intact, even if you cancel.',
        )}
      </p>
      <ErrorNote error={error} />
      <div className="actions progress">
        {!error && (
          <span role="status">
            <LoaderCircle className="spin" size={18} />
            {status}
          </span>
        )}
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        {error && (
          <button className="btn primary" onClick={() => retry((n) => n + 1)}>
            {tr('使用 CPU 重试', 'Retry on CPU')}
          </button>
        )}
      </div>
    </Modal>
  )
}
