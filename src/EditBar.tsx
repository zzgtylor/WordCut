import {
  Headphones,
  SlidersHorizontal,
  ListOrdered,
  FileText,
  FilePlus2,
  Scissors,
  Copy,
  ClipboardPaste,
  ClipboardPlus,
} from 'lucide-react'
import { tr } from './i18n'
import type { DialogName } from './Dialogs'
export type ClipOperation = 'cut' | 'copy' | 'paste' | 'after'
export function EditBar({
  open,
  selected,
  hasCuts,
  clipboard,
  operate,
  locked,
}: {
  open: (name: DialogName) => void
  selected: boolean
  hasCuts: boolean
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
          Word
        </button>
        <button
          onClick={() => open('arrange')}
          disabled={locked}
          aria-label={tr('重排段落', 'Arrange paragraphs')}
        >
          <ListOrdered size={16} />
          {tr('重排段落', 'Arrange')}
        </button>
        <button onClick={() => open('append')} disabled={locked} aria-label={tr('添加素材', 'Add media')}>
          <FilePlus2 size={16} />
          {tr('添加素材', 'Add media')}
        </button>
        <button
          className="trim-launch"
          onClick={() => open('trim')}
          disabled={!hasCuts || locked}
          aria-label={tr('剪口微调', 'Fine trim')}
          title={
            hasCuts
              ? tr('剪口微调与循环试听', 'Fine trim and loop preview')
              : tr('先删除一句或缩短一处停顿', 'Remove a passage or shorten a pause first')
          }
        >
          <SlidersHorizontal size={15} />
          <span>{tr('剪口微调', 'Fine trim')}</span>
        </button>
        {hasCuts && (
          <button
            className="review-launch"
            disabled={locked}
            onClick={() => open('reviewCuts')}
            title={tr('依次试听并复核剪口', 'Play and review transitions')}
            aria-label={tr('复核剪口', 'Review cuts')}
          >
            <Headphones size={16} />
            <span>{tr('复核剪口', 'Review cuts')}</span>
          </button>
        )}
        <i />
        {tools.map(([op, Icon, label, key]) => (
          <button
            key={op}
            className="clip-action"
            aria-label={label}
            title={label + ' · ⌘ / Ctrl + ' + key}
            disabled={locked || (op === 'cut' || op === 'copy' ? !selected : !clipboard)}
            onClick={() => operate(op)}
          >
            <Icon size={15} />
            <span>{label}</span>
          </button>
        ))}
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
}
