import { useState, useRef } from 'react'
import { Check, X } from 'lucide-react'
import { tr } from './i18n'

// Keep native caret navigation, clipboard, undo and IME composition inside
// the field. Committing text is explicit and never deletes audio.
export function InlineCorrection({
  text,
  doubt,
  commit,
  close,
}: {
  text: string
  /** Recognition was unsure, so saving without a change confirms the text. */
  doubt: boolean
  commit: (text: string) => void
  close: (focus: boolean) => void
}) {
  const [value, setValue] = useState(text)
  const [error, setError] = useState('')
  const field = useRef<HTMLInputElement>(null)
  function save() {
    try {
      if (doubt || value.trim() !== text) commit(value)
      close(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('无法校正文字。', 'Unable to correct text.'))
      field.current?.focus()
    }
  }
  return (
    <span
      className="inline-correction"
      onPointerDown={(e) => {
        // A click on padding, help text or an action must not blur the
        // field and discard a draft before the click can take effect.
        if (e.target !== field.current) e.preventDefault()
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) close(false)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
        if (e.key === 'Escape') {
          e.preventDefault()
          close(true)
        }
        if (e.key === 'Enter' && e.target === field.current) {
          e.preventDefault()
          // The key that opened the field may still be down.
          if (!e.repeat) save()
        }
      }}
    >
      <input
        autoFocus
        ref={field}
        onFocus={(e) => e.target.select()}
        type="text"
        aria-label={tr('校正文稿', 'Correct transcript')}
        value={value}
        size={Math.max(12, Math.min(48, value.length + 3))}
        aria-invalid={!!error}
        onChange={(e) => {
          setValue(e.target.value)
          setError('')
        }}
      />
      <button aria-label={tr('保存校正', 'Save correction')} onClick={save}>
        <Check size={17} />
      </button>
      <button aria-label={tr('取消校正', 'Cancel correction')} onClick={() => close(true)}>
        <X size={17} />
      </button>
      <small role={error ? 'alert' : undefined}>
        {error ||
          (doubt && value === text
            ? tr('没听错就再按一次回车确认。', 'Press Enter again if the word is right.')
            : tr('只改文稿和字幕，原声不变。', 'Transcript and captions only. Audio stays intact.'))}
      </small>
    </span>
  )
}
