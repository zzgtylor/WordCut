import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, FilePlus2, LoaderCircle, X } from 'lucide-react'
import { Modal } from './Modal'
import { BatchNotice, ErrorNote, message } from './Dialogs'
import { tr } from './i18n'
import { defaultModel } from './localModel'
import { groupImports, readGroups, type MediaPair } from './materials'
import type { Track } from './project'
import { join } from './sequence'
import { clearCheckpoints, type PendingCheckpoints } from './localCheckpoint'
import type { Arrangement } from './edl'

export function AppendDialog({
  doc,
  count,
  files = [],
  apply,
  close,
}: {
  doc: Arrangement
  count: number
  files?: File[]
  apply: (d: Arrangement, sources: Track[], notice: string) => void
  close: () => void
}) {
  const [items, select] = useState<MediaPair[]>([])
  const [mode, setMode] = useState<'clip' | 'auto' | 'zh' | 'en'>('clip')
  const [status, report] = useState('')
  const [error, setError] = useState('')
  const job = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  function choose(batch: File[]) {
    if (!batch.length || job.current) return
    try {
      const groups = groupImports(batch)
      select((old) => old.concat(groups))
      setError('')
    } catch (e) {
      setError(message(e))
    }
  }
  useEffect(() => {
    choose(files)
    return () => job.current?.abort()
  }, [])
  function move(i: number, by: number) {
    const copy = items.slice()
    const [part] = copy.splice(i, 1)
    copy.splice(i + by, 0, part)
    select(copy)
  }
  async function append() {
    if (!items.length || job.current) return
    const ac = (job.current = new AbortController())
    let loaded: Track[] = []
    const pendingCheckpoints: PendingCheckpoints = []
    try {
      setError('')
      report(tr('正在读取素材…', 'Reading media…'))
      const { sources, clips, warnings } = await readGroups(
        items,
        count,
        ac.signal,
        (s) => {
          if (!ac.signal.aborted) report(s)
        },
        mode === 'clip' ? undefined : { model: defaultModel(), language: mode, pendingCheckpoints },
      )
      loaded = sources
      ac.signal.throwIfAborted()
      apply(join([doc, ...clips]), sources, warnings.join(' '))
      void clearCheckpoints(pendingCheckpoints)
      loaded = []
    } catch (e) {
      if (!ac.signal.aborted) setError(message(e))
    } finally {
      for (const t of loaded) t.buffer.dispose?.()
      if (!ac.signal.aborted) report('')
      job.current = null
    }
  }
  return (
    <Modal title={tr('添加素材', 'Add media')} close={close} className="studio-panel">
      <p className="studio-hint">
        {tr(
          '素材将按列表顺序接到文稿末尾。可同时选择同名 SRT、VTT 或逐词 JSON。',
          'Add recordings to the end in this order. Select matching SRT, VTT or timed JSON files together with the media.',
        )}
      </p>
      <input
        hidden
        ref={input}
        type="file"
        multiple
        accept="audio/*,video/*,.mov,.mkv,.srt,.vtt,.json"
        onChange={(e) => {
          choose([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
      <button
        className="add-drop"
        disabled={!!status}
        onClick={() => input.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          choose([...e.dataTransfer.files])
        }}
      >
        <FilePlus2 size={20} />
        {tr('选择或拖入音视频', 'Choose or drop media files')}
      </button>
      {items.length > 0 && (
        <ol className="file-order">
          {items.map(({ file, data }, i) => (
            <li key={i}>
              <span>
                {i + 1}. {file.name}
                <small>{data?.name}</small>
              </span>
              <button
                className="icon"
                disabled={!!status || !i}
                onClick={() => move(i, -1)}
                aria-label={tr('上移 ', 'Move up ') + file.name}
              >
                <ArrowUp size={16} />
              </button>
              <button
                className="icon"
                disabled={!!status || i === items.length - 1}
                onClick={() => move(i, 1)}
                aria-label={tr('下移 ', 'Move down ') + file.name}
              >
                <ArrowDown size={16} />
              </button>
              <button
                className="icon"
                disabled={!!status}
                onClick={() => select(items.filter((_, n) => n !== i))}
                aria-label={tr('移除 ', 'Remove ') + file.name}
              >
                <X size={16} />
              </button>
            </li>
          ))}
        </ol>
      )}
      <label className="studio-field">
        {tr('没有时间稿的素材', 'Recordings without a script')}
        <select disabled={!!status} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="clip">{tr('按整段添加，稍后可转写', 'Keep as a whole clip')}</option>
          <option value="auto">{tr('本地转写 · 自动识别', 'Local transcription · Auto')}</option>
          <option value="zh">{tr('本地转写 · 中文简体', 'Local transcription · Chinese')}</option>
          <option value="en">{tr('本地转写 · 英语', 'Local transcription · English')}</option>
        </select>
      </label>
      <p className="privacy">
        {tr(
          '混剪时使用首个视频的画幅。纯音频段补黑画面。整段素材的文件名仅用于编辑，不会进入字幕。',
          'The first video sets the frame size. Audio-only clips use black frames. Clip filenames stay out of captions.',
        )}
      </p>
      {mode !== 'clip' && <BatchNotice count={items.filter((item) => !item.data).length} />}
      <ErrorNote error={error} />
      {status && (
        <p role="status" className="studio-hint">
          <LoaderCircle size={15} className="spin" /> {status}
        </p>
      )}
      <div className="actions">
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        <button disabled={!!status || !items.length} className="btn primary" onClick={append}>
          {tr('追加到末尾', 'Append clips')}
        </button>
      </div>
    </Modal>
  )
}
