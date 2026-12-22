import { useState, useMemo, useEffect, useRef } from 'react'
import { LoaderCircle } from 'lucide-react'
import { tr } from './i18n'
import { Modal } from './Modal'
import { message, ErrorNote } from './Dialogs'
import { transcribeLocal, type LocalLanguage } from './localAsr'
import {
  availableModels,
  defaultModel,
  type LocalModel,
  modelMB,
  modelName,
  isModelCached,
} from './localModel'
import { recognitionText } from './recognitionText'
import { transcript, fmt, buildPlan, type Arrangement, type Token } from './edl'
import type { AudioSource } from './source'
import { repairWindow, replaceWindow, previewPlan } from './repair'
import { Audition } from './Audition'

export function RepairDialog({
  doc,
  a,
  b,
  buffer,
  apply,
  close,
}: {
  doc: Arrangement
  a: number
  b: number
  buffer: AudioSource
  apply: (doc: Arrangement) => void
  close: () => void
}) {
  const { tokens } = doc
  const [spoken, setSpoken] = useState<LocalLanguage>('auto')
  const [model, setModel] = useState<LocalModel>(defaultModel)
  const [cached, setCached] = useState(false)
  const [next, setNext] = useState<Token[] | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [warning, warn] = useState('')
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => running.current?.abort(), [])
  useEffect(() => {
    let active = true
    setCached(false)
    void isModelCached(model).then((v) => {
      if (active) setCached(v)
    })
    return () => {
      active = false
    }
  }, [model])
  const { start } = tokens[a],
    { end } = tokens[b]
  const audition = useMemo(
    () => previewPlan(buildPlan([], buffer.duration), start, end),
    [buffer, start, end],
  )
  const area = useMemo(() => {
    try {
      return { source: repairWindow(buffer, tokens, a, b) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [buffer, tokens, a, b])
  async function run() {
    if (!area.source || running.current) return
    const controller = (running.current = new AbortController())
    const { signal } = controller
    setError('')
    warn('')
    setNext(null)
    const progress = (text: string) => {
      if (!signal.aborted) setStatus(text)
    }
    try {
      const words = await transcribeLocal(area.source, {
        language: spoken,
        model,
        device: 'cpu',
        signal,
        onProgress: progress,
      })
      signal.throwIfAborted()
      const local = await recognitionText(words, spoken, warn)
      if (words.some((w) => w.reviewBefore || w.reviewAfter))
        warn(
          tr(
            '部分人声未能识别，新文稿可能不完整。请先试听选区再应用。',
            'Some voice could not be read, so the new transcript may be incomplete. Listen before applying it.',
          ),
        )
      const updated = await replaceWindow(buffer, tokens, a, b, local, signal)
      signal.throwIfAborted()
      setNext(updated)
      setCached(await isModelCached(model))
    } catch (e) {
      if (!signal.aborted) setError(message(e))
    } finally {
      if (!signal.aborted) setStatus('')
      running.current = null
    }
  }
  return (
    <Modal title={tr('重新转写选区', 'Retranscribe selection')} close={close} className="studio-panel">
      <div className="studio-row">
        <strong>
          {fmt(start, true)} – {fmt(end, true)} · {(end - start).toFixed(1)} s
        </strong>
        <Audition buffer={buffer} plan={audition} label={tr('试听选区', 'Listen to selection')} />
      </div>
      <div className="review-copy">
        {transcript(tokens.slice(a, b + 1)) || tr('此段没有文稿', 'No transcript for this passage')}
      </div>
      <div className="studio-row">
        <label className="studio-field">
          {tr('录音语言', 'Spoken language')}
          <select
            disabled={!!status}
            value={spoken}
            onChange={(e) => {
              setNext(null)
              setSpoken(e.target.value as LocalLanguage)
            }}
          >
            <option value="auto">{tr('自动检测', 'Auto')}</option>
            <option value="zh">{tr('中文 · 简体', 'Chinese')}</option>
            <option value="en">{tr('英语', 'English')}</option>
          </select>
        </label>
        <label className="studio-field">
          {tr('本地模型', 'Local model')}
          <select
            disabled={!!status}
            value={model}
            onChange={(e) => {
              setNext(null)
              setModel(e.target.value as LocalModel)
            }}
          >
            {availableModels.map((id) => (
              <option key={id} value={id}>
                {modelName(id)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="studio-hint">
        {tr(
          '仅在本机使用 CPU 处理所选音频。应用后可撤销，原片不变。',
          'CPU processing stays on this device. Changes are reversible and leave the media intact.',
        )}{' '}
        {cached
          ? tr('模型已缓存。', 'Model cached.')
          : tr('首次加载约 ', 'First load ≈ ') + modelMB(model) + ' MB'}
      </p>
      {status && (
        <p role="status" className="studio-hint">
          <LoaderCircle className="spin" size={16} /> {status}
        </p>
      )}
      {next && (
        <div role="status" className="recognition-result review-copy">
          <strong>{tr('新文稿', 'New transcript')}</strong>
          {transcript(next.slice(a, next.length - (tokens.length - b - 1)))}
        </div>
      )}
      {warning && <p className="studio-hint">{warning}</p>}
      <ErrorNote error={area.error || error} />
      <div className="actions">
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        <button
          className={'btn' + (next ? '' : ' primary')}
          disabled={!area.source || !!status}
          onClick={run}
        >
          {tr('本机转写', 'Run locally')}
        </button>
        {next && (
          <button
            className="btn primary"
            onClick={() => {
              try {
                apply({ ...doc, tokens: next })
              } catch (e) {
                setError(message(e))
              }
            }}
          >
            {tr('应用新文稿', 'Apply transcript')}
          </button>
        )}
      </div>
    </Modal>
  )
}
