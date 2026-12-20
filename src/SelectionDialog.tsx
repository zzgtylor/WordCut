import { useState } from 'react'
import { fmt, type Token } from './edl'
import { textOf } from './terms'
import { tr } from './i18n'
import { Modal } from './Modal'
import { Audition } from './Audition'
import { ErrorNote } from './Dialogs'
import type { AudioSource } from './source'

export type Impact = { delta: number; clip: boolean; restore: boolean }
export function SelectionDialog({
  tokens,
  a,
  b,
  buffer,
  impact,
  confirm,
  align,
  close,
}: {
  tokens: Token[]
  a: number
  b: number
  buffer: AudioSource
  impact: Impact
  confirm: () => void
  align?: (a: number, b: number) => string
  close: () => void
}) {
  const [error, setError] = useState('')
  const start = tokens[a].start,
    end = tokens[b].end
  const body = textOf(tokens, a, Math.min(b, a + 64))
  return (
    <Modal title={tr('确认选区', 'Check the selection')} close={close} className="studio-panel">
      <p className="studio-hint">
        {tr(
          '搜索只命中部分内容。操作会影响选中的完整时间段，可能包含停顿。若只想剪几个字，请先对齐并试听。译文和原声未必逐字对应。',
          'This search matched only part of the timed selection. Cutting covers the full selection, including gaps. Align words and listen to narrow the cut. Translations can differ from the audio.',
        )}
      </p>
      <div className="review-card">
        <time>
          {fmt(start, true)} – {fmt(end, true)}
        </time>
        <p>
          {body.slice(0, 240)}
          {body.length > 240 || b - a > 64 ? '…' : ''}
        </p>
        <strong className="selection-impact">
          {tr('选区 ', 'Selection ')}
          {(end - start).toFixed(3)} s ·{' '}
          {impact.delta >= 0 ? tr('成片缩短 ', 'Shorter by ') : tr('成片增加 ', 'Longer by ')}
          {Math.abs(impact.delta).toFixed(3)} s
        </strong>
      </div>
      <Audition
        buffer={buffer}
        plan={{ total: end - start, clips: [{ start, end, offset: 0 }], cuts: [] }}
        label={tr('试听原选区', 'Listen to selection')}
      />
      <ErrorNote error={error} />
      <div className="actions">
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        <button className="btn" onClick={confirm}>
          {impact.clip
            ? tr('剪切整个选区', 'Cut selection to clipboard')
            : impact.restore
              ? tr('恢复整个选区', 'Restore whole selection')
              : tr('删除整个选区', 'Cut whole selection')}
        </button>
        {align && (
          <button className="btn primary" onClick={() => setError(align(a, b))}>
            {tr('逐字对齐', 'Align words')}
          </button>
        )}
      </div>
    </Modal>
  )
}
