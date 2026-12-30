import { memo } from 'react'
import {
  Headphones,
  AudioWaveform,
  ListOrdered,
  FileText,
  FilePlus2,
  Scissors,
  Copy,
  ClipboardPaste,
  ClipboardPlus,
} from 'lucide-react'
import { tr, type Language } from './i18n'
import type { PauseSettings } from './autoPause'
import { PauseSwitch } from './PauseSwitch'
import type { DialogName } from './Dialogs'
export type ClipOperation = 'cut' | 'copy' | 'paste' | 'after'
export const EditBar = memo(function EditBar({
  autoPause,
  setAutoPause,
  pauses,
  open,
  selected,
  cutCount,
  clipboard,
  operate,
  locked,
}: {
  locale?: Language
  autoPause: boolean
  setAutoPause: (value: boolean) => void
  pauses: PauseSettings
  open: (name: DialogName) => void
  selected: boolean
  cutCount: number
  clipboard: boolean
  operate: (op: ClipOperation) => void
  locked: boolean
}) {
  const tools = [
    ['cut', Scissors, tr('剪切片段', 'Cut clip'), 'X'],
    ['copy', Copy, tr('复制片段', 'Copy clip'), 'C'],
    ['paste', ClipboardPaste, tr('粘贴到前面', 'Paste before'), 'V'],
    ['after', ClipboardPlus, tr('粘贴到后面', 'Paste after'), '⇧ V'],
  ] as const
  const actions = tools.filter(([op]) => (op === 'cut' || op === 'copy' ? selected : clipboard))
  return (
    <div className="edit-host">
      <div className="edit-bar">
        <button
          className="word-launch"
          onClick={() => open('word')}
          disabled={locked}
          title={tr('用 Word 文档剪辑音视频', 'Edit audio and video with a Word document')}
          aria-label={tr('用 Word 剪辑', 'Edit in Word')}
        >
          <FileText size={16} />
          <span>{tr('用 Word 剪辑', 'Edit in Word')}</span>
          <span className="word-short">Word</span>
        </button>
        <button
          onClick={() => open('arrange')}
          disabled={locked}
          title={tr('重排段落', 'Arrange paragraphs')}
          aria-label={tr('重排段落', 'Arrange paragraphs')}
        >
          <ListOrdered size={16} />
          <span>{tr('重排段落', 'Arrange')}</span>
        </button>
        <button
          onClick={() => open('append')}
          disabled={locked}
          title={tr('添加素材', 'Add media')}
          aria-label={tr('添加素材', 'Add media')}
        >
          <FilePlus2 size={16} />
          <span>{tr('添加素材', 'Add media')}</span>
        </button>
        {cutCount > 0 && (
          <>
            <button
              className="trim-launch"
              onClick={() => open('trim')}
              disabled={locked}
              aria-label={tr('剪口微调', 'Fine trim')}
              title={tr('剪口微调与循环试听', 'Fine trim and loop preview')}
            >
              <AudioWaveform size={15} />
              <span>{tr('剪口微调', 'Fine trim')}</span>
            </button>
            <button
              className="review-launch"
              disabled={locked}
              onClick={() => open('reviewCuts')}
              title={tr('依次试听并复核剪口', 'Play and review transitions')}
              aria-label={tr('复核剪口', 'Review cuts')}
            >
              <Headphones size={16} />
              <span>{tr('复核剪口', 'Review cuts')}</span>
              <b aria-hidden="true">{cutCount}</b>
            </button>
          </>
        )}
        {actions.length > 0 && <i />}
        {actions.map(([op, Icon, label, key]) => (
          <button
            key={op}
            className="clip-action"
            aria-label={label}
            title={label + ' · ⌘ / Ctrl + ' + key}
            disabled={locked}
            onClick={() => operate(op)}
          >
            <Icon size={15} />
            <span>{label}</span>
          </button>
        ))}
        {!locked && <PauseSwitch enabled={autoPause} change={setAutoPause} pauses={pauses} />}
      </div>
      {locked && (
        <p className="locked-hint">
          {tr(
            '完成转写并校验素材后可重排或拼接。',
            'Finish transcription and verification to rearrange or append media.',
          )}
        </p>
      )}
    </div>
  )
})
