import { useRef, useState, useEffect } from 'react'
import { Copy, Check, Download, LoaderCircle, Sparkles } from 'lucide-react'
import { Modal } from './Modal'
import { readKey, storeKey, KeyInput, message, safeName, saveAs, ErrorNote } from './Dialogs'
import { tr } from './i18n'
import { filterModelRetakes } from './rough'
import type { Token, Plan } from './edl'
import type { Suggestion } from './ai'

export function AiDialog({
  mode,
  close,
  accept,
  plan,
  tokens,
  title,
  sample,
  cached,
  onNotes,
}: {
  mode: 'retakes' | 'notes'
  close: () => void
  accept: (s: Suggestion[]) => void
  plan: Plan
  tokens: Token[]
  title: string
  sample: boolean
  cached: string | null
  onNotes: (v: string) => void
}) {
  const [key, setKey] = useState(readKey)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const ref = useRef<AbortController | null>(null)
  useEffect(() => () => ref.current?.abort(), [])
  const notes = mode === 'notes'
  async function run() {
    if (ref.current || !key.trim()) return
    const ac = (ref.current = new AbortController())
    setError('')
    setStatus(tr('正在准备文稿…', 'Preparing transcript…'))
    setCopied(false)
    try {
      storeKey(key)
      const ai = await import('./ai')
      ac.signal.throwIfAborted()
      const progress = (s: string) => {
        if (!ac.signal.aborted) setStatus(s)
      }
      if (notes) {
        const res = await ai.showNotes(tokens, plan, key.trim(), ac.signal, progress)
        if (!ac.signal.aborted) onNotes(res)
      } else {
        const res = await ai.detectRetakes(tokens, key.trim(), ac.signal, progress)
        if (!ac.signal.aborted) accept(filterModelRetakes(tokens, res))
      }
    } catch (e) {
      if (!ac.signal.aborted) setError(message(e))
    } finally {
      if (!ac.signal.aborted) setStatus('')
      ref.current = null
    }
  }
  return (
    <Modal
      title={notes ? tr('播客章节', 'Show notes') : tr('AI 标记重录与废话句', 'Find retakes with AI')}
      close={() => {
        ref.current?.abort()
        close()
      }}
    >
      {notes && cached !== null ? (
        <>
          <textarea
            aria-label={tr('带时间戳的章节', 'Timestamped chapters')}
            className="notes-box"
            value={cached}
            onChange={(e) => {
              onNotes(e.target.value)
              setCopied(false)
            }}
          />
          <p className="privacy">
            {sample
              ? tr(
                  '预置示例章节，时间已按剪辑版对齐。无需密钥，未发送请求。',
                  'Preset demo chapters timed to your edit. No key or network request needed.',
                )
              : tr(
                  '章节时间已按剪辑版重新计算。编辑音轨后请重新生成。',
                  'Times follow your edit. Generate new chapters after changing the cut.',
                )}
          </p>
          <div className="actions">
            <button
              className="btn"
              disabled={!cached.trim()}
              onClick={() =>
                saveAs(
                  new Blob([cached], { type: 'text/plain;charset=utf-8' }),
                  safeName(title) + '.chapters.txt',
                )
              }
            >
              <Download size={16} />
              TXT
            </button>
            <button
              className="btn primary"
              disabled={!cached.trim()}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(cached)
                  setCopied(true)
                } catch {
                  setError(
                    tr('无法复制，请在文本框里手动选择。', 'Select the text above to copy manually.'),
                  )
                }
              }}
            >
              {copied ? <Check size={16} /> : <Copy size={16} />}
              {copied ? tr('已复制', 'Copied') : tr('复制章节', 'Copy chapters')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="ai-info">
            {notes
              ? tr(
                  '根据保留的文稿生成章节标题，时间戳自动对齐剪辑版。',
                  'Generate chapter titles from the remaining transcript, timed to your edit.',
                )
              : tr(
                  '找出重说、说错和可删的句子。建议会用琥珀色虚线标出，只有你点「采纳」才会剪掉。',
                  'Review possible false starts, repeats and tangents. Amber underlines are suggestions. Only accepted cuts change your edit.',
                )}
          </p>
          {!readKey() && <KeyInput value={key} change={setKey} />}
          <p className="privacy">
            {tr(
              '只向 Google 发送保留文字和编号。原始媒体与已删内容不会发送。新密钥默认只在当前标签页使用，调用可能计费。',
              'Only kept text and token IDs go to Google. Media and deleted words stay local. New keys stay in this tab by default. API charges may apply.',
            )}
          </p>
          <div className="actions">
            <button
              className="btn"
              onClick={() => {
                ref.current?.abort()
                close()
              }}
            >
              {tr('取消', 'Cancel')}
            </button>
            {status ? (
              <div className="progress" role="status">
                <LoaderCircle size={17} className="spin" />
                {status}
              </div>
            ) : (
              <button
                className="btn primary"
                disabled={!key.trim() || !tokens.some((t) => !t.deleted && t.kind === 'word')}
                onClick={run}
              >
                <Sparkles size={15} />
                {notes ? tr('生成章节', 'Generate chapters') : tr('标记文稿', 'Find retakes')}
              </button>
            )}
          </div>
        </>
      )}
      <ErrorNote error={error} />
    </Modal>
  )
}
