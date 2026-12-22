import { useEffect, useRef, useState } from 'react'
import { Check, FileAudio2, FileVideo2, LoaderCircle, Trash2 } from 'lucide-react'
import { Modal } from './Modal'
import {
  deleteDraft,
  draftMessage,
  listDrafts,
  loadDraft,
  NeedsOriginal,
  type DraftProject,
  type DraftSummary,
} from './drafts'
import { fmt } from './edl'
import { tr, language } from './i18n'
import { keepStorage, storageState, type StorageState } from './storage'
import './drafts.css'

const size = (bytes: number) =>
  bytes >= 2 ** 30
    ? (bytes / 2 ** 30).toFixed(1) + ' GiB'
    : Math.max(1, Math.round(bytes / 2 ** 20)) + ' MiB'

type Props = {
  currentId: string
  currentRevision?: number
  close: () => void
  load: (project: DraftProject) => void
}

export function DraftDialog({ currentId, currentRevision, close, load }: Props) {
  const [rows, setRows] = useState<DraftSummary[] | null>(null)
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [space, setSpace] = useState<StorageState>()
  const [declined, setDeclined] = useState(false)
  const cancel = useRef<AbortController | null>(null)
  useEffect(() => {
    let active = true
    void storageState().then((state) => {
      if (active) setSpace(state)
    })
    listDrafts()
      .then((items) => {
        if (active) setRows(items)
      })
      .catch((e) => {
        if (active) {
          setRows([])
          setError(draftMessage(e))
        }
      })
    return () => {
      active = false
      cancel.current?.abort()
    }
  }, [])

  function dismiss() {
    cancel.current?.abort()
    close()
  }
  async function perform(row: DraftSummary, remove: boolean, originals?: File[]) {
    if (cancel.current || (remove && row.id === currentId)) return
    const controller = (cancel.current = new AbortController())
    const { signal } = controller
    setBusy(
      remove ? tr('正在删除草稿…', 'Deleting draft…') : tr('正在打开本机草稿…', 'Opening local draft…'),
    )
    setError('')
    try {
      if (remove) {
        await deleteDraft(row.id, row.revision)
        if (!signal.aborted) {
          setRows((items) => items?.filter((item) => item.id !== row.id) ?? [])
          setSpace(await storageState())
        }
      } else {
        const project = await loadDraft(
          row.id,
          signal,
          (text) => {
            if (!signal.aborted) setBusy(text)
          },
          undefined,
          true,
          originals,
        )
        if (signal.aborted) {
          project.track.buffer.dispose?.()
          project.extras?.forEach((t) => t.buffer.dispose?.())
        } else load(project)
      }
    } catch (e) {
      if (signal.aborted) return
      // The cache may be gone although the list still expected it. Offer the
      // file picker for exactly the sources this draft is missing.
      if (e instanceof NeedsOriginal)
        setRows(
          (items) =>
            items?.map((item) => (item.id === row.id ? { ...item, external: e.missing } : item)) ?? null,
        )
      setError(draftMessage(e))
    } finally {
      if (!signal.aborted) {
        setBusy('')
        setConfirm('')
      }
      cancel.current = null
    }
  }

  const date = new Intl.DateTimeFormat(language() === 'zh' ? 'zh-CN' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  return (
    <Modal title={tr('本机草稿箱', 'Local drafts')} close={dismiss}>
      <p className="draft-copy">
        {tr(
          '剪辑保存在此浏览器。空间不足时需重新选择原片。清理网站数据或关闭临时会话会移除草稿，请保留原片和 JSON 备份。',
          'Edits are stored here. Some drafts need the originals again. Clearing site data or closing a private session removes drafts. Keep your originals and JSON backups.',
        )}
      </p>
      {space && (
        <p className="draft-space">
          {space.usage !== undefined &&
            space.free !== undefined &&
            tr(
              `本站已用 ${size(space.usage)}，浏览器估计还可用 ${size(space.free)}。`,
              `This site uses ${size(space.usage)}. The browser estimates ${size(space.free)} left. `,
            )}
          {space.persisted ? (
            tr('浏览器不会自动清理草稿。', 'The browser will not clear drafts by itself.')
          ) : (
            <>
              {tr(
                '空间紧张时，浏览器可能自动清理草稿。',
                'The browser may clear drafts when space runs low. ',
              )}
              {declined ? (
                <span role="status">
                  {tr('浏览器未同意长期保留，请备份 JSON。', 'The browser declined. Back up JSON instead.')}
                </span>
              ) : (
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    void keepStorage().then(async (kept) => {
                      setDeclined(!kept)
                      setSpace(await storageState())
                    })
                  }
                >
                  {tr('申请长期保留', 'Ask to keep them')}
                </button>
              )}
            </>
          )}
        </p>
      )}
      {busy && (
        <div className="draft-busy" role="status">
          <LoaderCircle className="spin" size={16} />
          {busy}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {rows === null ? (
        <div className="draft-empty">
          <LoaderCircle className="spin" size={18} />
        </div>
      ) : !rows.length && !error ? (
        <p className="draft-empty">
          {tr(
            '导入录音或编辑示例后，将自动保存草稿。',
            'Import media or edit a demo to save your first draft.',
          )}
        </p>
      ) : (
        <div className="draft-list">
          {rows.map((row) => {
            const sameProject = row.id === currentId
            const current =
              sameProject && (currentRevision === undefined || row.revision === currentRevision)
            const missing = row.external?.map((i) => row.sources?.[i] ?? row) ?? []
            const relink = missing.length > 0 && !current
            const Icon =
              /^video\//.test(row.type) || /\.(mp4|mov)$/i.test(row.name) ? FileVideo2 : FileAudio2
            return (
              <div key={row.id} className="draft-entry">
                <div className="draft-row">
                  <Icon size={19} />
                  <button
                    type="button"
                    className="draft-open"
                    disabled={!!busy}
                    onClick={(e) => {
                      if (current) dismiss()
                      else if (relink) e.currentTarget.parentElement?.querySelector('input')?.click()
                      else void perform(row, false)
                    }}
                    title={row.name}
                  >
                    <strong>{row.title}</strong>
                    <small>
                      {fmt(row.duration)} · {date.format(row.updated)}
                    </small>
                    {missing.length > 0 && (
                      <span className="draft-relink">
                        {current
                          ? tr('仅保存剪辑，请保留原片', 'Edits only · Keep originals')
                          : tr('点此选择原片以恢复剪辑', 'Choose originals to restore edits')}
                        {missing.map((s, i) => (
                          <span key={i}>
                            {s.name} · {(s.bytes / 1048576).toFixed(1)} MiB
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                  {relink && (
                    <input
                      type="file"
                      hidden
                      multiple={missing.length > 1}
                      disabled={!!busy}
                      aria-label={tr('选择原片', 'Choose originals') + ' ' + row.title}
                      onChange={(e) => {
                        const files = Array.from(e.currentTarget.files ?? [])
                        e.currentTarget.value = ''
                        if (files.length) void perform(row, false, files)
                      }}
                    />
                  )}
                  {sameProject ? (
                    <span className="draft-current">
                      {current && <Check size={14} />}
                      {current ? tr('当前', 'Open') : tr('有新版本', 'Newer version')}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="icon"
                      aria-label={tr('删除草稿 ', 'Delete draft ') + row.title}
                      disabled={!!busy}
                      onClick={() => setConfirm(row.id === confirm ? '' : row.id)}
                    >
                      <Trash2 />
                    </button>
                  )}
                </div>
                {confirm === row.id && (
                  <div className="draft-delete">
                    <p>
                      {tr(
                        '永久删除此草稿及其编辑记录？原始文件不受影响。',
                        'Permanently delete this draft and its edits? The original file is untouched.',
                      )}
                    </p>
                    <div>
                      <button
                        type="button"
                        disabled={!!busy}
                        className="btn"
                        onClick={() => setConfirm('')}
                      >
                        {tr('取消', 'Cancel')}
                      </button>
                      <button
                        type="button"
                        disabled={!!busy}
                        className="btn"
                        onClick={() => perform(row, true)}
                      >
                        {tr('确认删除', 'Delete draft')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
      {rows?.some((row) => row.id === currentId) && (
        <p className="draft-foot">
          {tr(
            '若要删除当前草稿，请先切换项目或载入示例。',
            'Switch projects or open a demo before deleting the current draft.',
          )}
        </p>
      )}
    </Modal>
  )
}
