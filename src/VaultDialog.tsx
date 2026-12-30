import { useEffect, useRef, useState } from 'react'
import {
  ShieldCheck,
  LockKeyhole,
  CloudUpload,
  Copy,
  Download,
  FileKey2,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { Modal } from './Modal'
import { tr } from './i18n'
import { versionScopeNote, type Track } from './project'
import { activeSources, canArchive, checkedDraft, cloudVersionScope } from './cloudProject'
import { type SavedCut, type Token } from './edl'
import { packProject } from './projectPackage'
import { saveAs } from './Dialogs'
import { DRAFT_LIMIT } from './draftProtocol'
import { readRecoveryFile, saveDraft, readDraft, deleteDraft, details } from './cloudDraft'

type Props = {
  track: Track
  tokens: Token[]
  versions?: SavedCut[]
  connected: boolean
  unavailable: boolean
  hasUnsaved?: boolean
  requestGuard?: (code: string) => void
  initialMode?: 'save' | 'read'
  initialCode?: string
  autoRead?: boolean
  onAutoReadStart?: () => void
  onReadFailed?: () => void
  recovered?: File | null
  onCodeChange?: (code: string) => void
  close: () => void
  open: (project: File) => void
}
function errorLabel(error: unknown) {
  switch (error instanceof Error ? error.message : '') {
    case 'limit':
      return tr(
        '工程包超过 64 MiB，请在导出菜单保存本机副本。',
        'Project exceeds 64 MiB. Save a local package using Export.',
      )
    case 'invalid':
      return tr(
        '工程未通过恢复检查，未上传。请检查原片和剪辑时间。',
        'The project cannot be reopened. Check the original media and timings. Nothing was uploaded.',
      )
    case 'upload-timeout':
      return tr(
        '上传超过 15 分钟，请换稳定网络后重新保存。',
        'The 15-minute upload window ended. Save again on a faster connection.',
      )
    case 'network':
      return tr(
        '连接中断。请检查网络后重试，本机剪辑仍在。',
        'Connection interrupted. Retry when online. Your local edit is safe.',
      )
    case 'locked':
      return tr('请先连接云端再保存或删除。', 'Connect before saving or deleting.')
    case 'expired':
      return tr('草稿已过期，请使用自己的备份。', 'This draft expired. Use your backup.')
    case 'missing':
      return tr(
        '未找到完整草稿。刚保存的草稿可能需要约一分钟才能在其他地区读取。',
        'Draft unavailable. New drafts can take a minute or longer to appear in other regions.',
      )
    case 'code-file':
      return tr(
        '请选择下载的恢复码文件 WordCut-recovery.txt。',
        'Choose the recovery file downloaded from WordCut (WordCut-recovery.txt).',
      )
    case 'code':
    case 'damaged':
      return tr(
        '恢复码不匹配或文件不完整，当前工程未改变。',
        'Wrong code or incomplete draft. Your current edit is unchanged.',
      )
    default:
      return tr(
        '未能连接存储或免费空间已满。请保留本机副本。',
        'Storage unavailable or the free limit was reached. Keep a local copy.',
      )
  }
}
export function VaultDialog({
  track,
  tokens,
  versions,
  connected,
  unavailable,
  hasUnsaved = false,
  requestGuard,
  initialMode,
  initialCode = '',
  autoRead = false,
  onAutoReadStart,
  onReadFailed,
  recovered = null,
  onCodeChange,
  close,
  open,
}: Props) {
  const [choice, setMode] = useState<'save' | 'read'>(initialMode ?? (connected ? 'save' : 'read'))
  const mode = connected ? choice : 'read'
  const [leaving, setLeaving] = useState(false)
  const [includeVersions, setIncludeVersions] = useState(false)
  const [saved, setSaved] = useState(false)
  const copying = useRef(0)
  const picker = useRef<HTMLInputElement>(null)
  const [code, setCode] = useState(initialCode)
  const [receipt, setReceipt] = useState<Awaited<ReturnType<typeof saveDraft>>>()
  const [notice, note] = useState('')
  const [error, warn] = useState('')
  const [progress, show] = useState<number>()
  const [live, update] = useState('')
  const [confirm, ask] = useState(false)
  const op = useRef<AbortController | null>(null)
  const value = receipt?.code ?? code.trim()
  const { assets } = activeSources(track)
  const bytes = assets.reduce((sum, r) => sum + r.file.size, 0)
  const busy = progress !== undefined
  const locked = !canArchive(track, assets)
  const versionScope = cloudVersionScope(track, versions)
  const scopeNote = versionScopeNote(
    versionScope.portable.length,
    versionScope.omitted.length,
    !!track.partial,
  )
  const valid = (() => {
    try {
      return details(value)
    } catch {
      return null
    }
  })()
  function changeCode(next: string) {
    setCode(next)
    onCodeChange?.(next)
  }
  useEffect(
    () => () => {
      copying.current++
      op.current?.abort()
    },
    [],
  )
  useEffect(() => {
    if (!receipt || saved) return
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [receipt, saved])
  async function start(action: 'save' | 'read' | 'delete') {
    if (op.current) return
    copying.current++
    setLeaving(false)
    const ac = (op.current = new AbortController())
    const signal = ac.signal
    warn('')
    note('')
    ask(false)
    show(0)
    try {
      if (action === 'save') {
        if (bytes > DRAFT_LIMIT) throw Error('limit')
        update(tr('整理当前剪辑', 'Packaging this cut'))
        const checked = checkedDraft(track, tokens, includeVersions ? versionScope.portable : [])
        const zip = await packProject(
          checked.document,
          checked.assets.map((t) => t.file),
          signal,
          (n) => show(n * 0.25),
        )
        update(tr('加密并上传', 'Encrypting and uploading'))
        const next = await saveDraft(zip, signal, (n) => show(0.25 + n * 0.75))
        signal.throwIfAborted()
        setSaved(false)
        setReceipt(next)
      } else if (action === 'delete') {
        update(tr('删除云端副本', 'Deleting cloud copy'))
        await deleteDraft(value, signal)
        setReceipt(undefined)
        changeCode('')
        note(
          tr(
            '云端已接受删除请求，其他地区的缓存可能稍后才会更新。',
            'Deletion accepted. Other regions may take time to update.',
          ),
        )
      } else {
        update(tr('下载并验证', 'Downloading and verifying'))
        const file = await readDraft(value, signal, show)
        signal.throwIfAborted()
        open(file)
      }
    } catch (error) {
      if (!signal.aborted) {
        if (action === 'read') onReadFailed?.()
        warn(errorLabel(error))
      }
    } finally {
      if (!signal.aborted) show(undefined)
      op.current = null
    }
  }
  function requestDecrypt() {
    if (!value || op.current) return
    if (hasUnsaved && requestGuard) {
      requestGuard(value)
      return
    }
    void start('read')
  }
  useEffect(() => {
    if (!autoRead || hasUnsaved || !value || op.current) return
    onAutoReadStart?.()
    void start('read')
  }, [autoRead, hasUnsaved, value])
  async function importCode(file: File) {
    if (op.current) return
    const ac = (op.current = new AbortController())
    ask(false)
    note('')
    warn('')
    changeCode('')
    update(tr('正在读取恢复码', 'Reading recovery file'))
    show(0)
    try {
      const loaded = await readRecoveryFile(file)
      if (!ac.signal.aborted) changeCode(loaded)
    } catch (error) {
      if (!ac.signal.aborted) warn(errorLabel(error))
    } finally {
      op.current = null
      if (!ac.signal.aborted) show(undefined)
    }
  }
  async function copy() {
    const sequence = ++copying.current
    try {
      await navigator.clipboard.writeText(value)
      if (copying.current !== sequence) return
      setSaved(true)
      setLeaving(false)
      warn('')
      note(tr('已复制，请妥善保管。', 'Copied. Keep this code private.'))
    } catch {
      if (copying.current !== sequence) return
      warn(tr('请选择并复制恢复码，或保存恢复码文件。', 'Select and copy the code or save the code file.'))
    }
  }
  const recovery = tr('恢复码', 'Recovery code')
  return (
    <Modal
      title={tr('24 小时云草稿', '24-hour cloud draft')}
      close={() => {
        if (receipt && !saved) {
          ask(false)
          setLeaving(true)
          return
        }
        op.current?.abort()
        close()
      }}
      className="wc-dialog"
    >
      {unavailable && !receipt && (
        <p className="wc-note" role="status">
          {tr(
            '当前工作台尚未接入云存储，无法新建草稿。',
            'Cloud storage is not configured for this workspace. Saving is unavailable.',
          )}
        </p>
      )}
      {leaving && receipt && (
        <div role="alert" className="wc-stack">
          <p className="wc-note">
            {tr(
              '关闭后这里不会保留恢复码。请先复制或下载。',
              'This code disappears when you close the window. Copy or save it first.',
            )}
          </p>
          <div className="wc-bottom">
            <button className="btn" disabled={busy} onClick={() => setLeaving(false)}>
              {tr('返回保存', 'Keep open')}
            </button>
            <button className="text-btn" disabled={busy} onClick={close}>
              {tr('我已保管恢复码，关闭', 'I have saved the code')}
            </button>
          </div>
        </div>
      )}
      {!receipt && connected && (
        <div className="wc-choice">
          <button
            disabled={busy}
            aria-pressed={mode === 'save'}
            onClick={() => {
              setMode('save')
              warn('')
              ask(false)
              note('')
            }}
          >
            {tr('保存当前剪辑', 'Save current cut')}
          </button>
          <button
            disabled={busy}
            aria-pressed={mode === 'read'}
            onClick={() => {
              setMode('read')
              warn('')
              ask(false)
              note('')
            }}
          >
            {tr('恢复或删除', 'Restore or delete')}
          </button>
        </div>
      )}
      {receipt ? (
        <div className="wc-lead">
          <ShieldCheck />
          <div>
            <strong>{tr('云草稿已保存', 'Cloud draft saved')}</strong>
            <p>{tr('过期时间 ', 'Expires ') + new Date(receipt.expires * 1000).toLocaleString()}</p>
          </div>
        </div>
      ) : mode === 'save' ? (
        <>
          <div className="wc-file">
            <strong>{track.title}</strong>
            <span>{(bytes / 2 ** 20).toFixed(1)} MiB</span>
          </div>
          <p className="wc-note">
            <LockKeyhole size={15} />{' '}
            {tr(
              '将当前工程、文字和所需原片（含已剪片段）在此设备加密后上传至 Cloudflare。最多 64 MiB，24 小时自动过期。撤销记录仅留在本机，请另留永久备份。',
              'Encrypt this edit, transcript and required originals including removed passages on this device, then upload to Cloudflare. Up to 64 MiB for 24 hours. Undo history stays here. Keep a separate backup.',
            )}
          </p>
          {versionScope.portable.length > 0 && (
            <label className="wc-note">
              <input
                type="checkbox"
                checked={includeVersions}
                disabled={busy}
                onChange={(event) => setIncludeVersions(event.target.checked)}
              />{' '}
              {tr('同时包含可迁移的命名版本', 'Also include portable named versions')}
            </label>
          )}
          {scopeNote && (
            <p className="wc-note" role="status">
              {!includeVersions && versionScope.portable.length > 0 &&
                tr('默认仅留本机。勾选后将', 'Versions stay here by default. If selected: ')}
              {scopeNote}
            </p>
          )}
          {locked && (
            <p className="wc-error">
              {tr(
                '完成转写和原片校验后即可保存。',
                'Finish transcription and source verification to save.',
              )}
            </p>
          )}
          {bytes > DRAFT_LIMIT && <p className="wc-error">{errorLabel(Error('limit'))}</p>}
        </>
      ) : (
        <>
          <p className="wc-note">
            {tr(
              '请在保存时使用的同一网址恢复。解密后核对工程，再选择打开。',
              'Use the same site on any device. Review the recovered project before opening it.',
            )}
          </p>
          {hasUnsaved && (
            <p className="wc-note" role="status">
              {tr(
                '当前工程有未保存的修改。解密前会先提示备份或处理本机修改，避免重复下载。',
                'You have unsaved local changes. Clicking Decrypt will let you back up or resolve them before downloading.',
              )}
            </p>
          )}
          {recovered && !busy && (
            <div className="wc-stack" role="status">
              <p className="wc-note">
                {tr(
                  '已解密的云草稿仍暂存在当前页面，可直接继续核对并打开，无需重新下载。',
                  'A decrypted draft is still staged in this tab. Continue to review and open it without downloading again.',
                )}
              </p>
              <div className="wc-bottom">
                <button className="btn primary" onClick={() => open(recovered)}>
                  {tr('继续打开已解密草稿', 'Continue with decrypted draft')}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {(receipt || mode === 'read') && (
        <>
          <label className="wc-field">
            {recovery}
            <textarea
              aria-label={recovery}
              rows={3}
              value={value}
              readOnly={!!receipt}
              disabled={busy}
              onChange={(e) => {
                changeCode(e.target.value)
                ask(false)
                warn('')
                note('')
              }}
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              maxLength={250}
              placeholder="WC1.…"
            />
          </label>
          <p className="wc-note">
            {tr(
              '持码人能读取原片。请私下保存，关闭后无法找回恢复码。',
              'Anyone with this code can open the originals. Keep it private. The code cannot be retrieved after closing.',
            )}
          </p>
          {receipt && (
            <div className="wc-bottom">
              <button className="btn" disabled={busy} onClick={copy}>
                <Copy size={15} />
                {tr('复制恢复码', 'Copy code')}
              </button>
              <button
                className="btn primary"
                disabled={busy}
                onClick={() =>
                  saveAs(new Blob([value + '\n'], { type: 'text/plain' }), 'WordCut-recovery.txt')
                }
              >
                <Download size={15} />
                {tr('下载恢复码', 'Save code')}
              </button>
            </div>
          )}
          {!receipt && !busy && (
            <div className="wc-bottom">
              <input
                hidden
                type="file"
                ref={picker}
                accept=".txt,text/plain"
                aria-label={tr('恢复码文件', 'Recovery file')}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  if (file) void importCode(file)
                }}
              />
              <button className="btn" onClick={() => picker.current?.click()}>
                <FileKey2 size={16} />
                {tr('读取恢复码文件', 'Load code file')}
              </button>
              <button className="btn primary" disabled={!value} onClick={requestDecrypt}>
                <RotateCcw size={16} />
                {tr('解密工程', 'Decrypt project')}
              </button>
            </div>
          )}
          {connected && valid && !busy && !leaving && (
            <div className="wc-delete-grid">
              {confirm ? (
                <>
                  <button key="cancel" autoFocus className="text-btn" onClick={() => ask(false)}>
                    {tr('取消', 'Cancel')}
                  </button>
                  <button
                    key="confirm"
                    className="text-btn wc-danger"
                    onClick={() => void start('delete')}
                  >
                    <Trash2 size={15} />
                    {tr('确认删除云端副本', 'Confirm deletion')}
                  </button>
                </>
              ) : (
                <button key="request" className="text-btn wc-danger" onClick={() => ask(true)}>
                  <Trash2 size={15} />
                  {tr('删除云端副本', 'Delete cloud copy')}
                </button>
              )}
            </div>
          )}
        </>
      )}
      {error && (
        <p className="wc-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="wc-note">
          {notice}
        </p>
      )}
      {busy ? (
        <div className="wc-progress" role="status">
          {live}
          <progress max={1} value={progress} />
          {Math.round((progress ?? 0) * 100)}%
        </div>
      ) : (
        !receipt &&
        mode === 'save' && (
          <button
            className="btn primary"
            disabled={!connected || locked || bytes > DRAFT_LIMIT}
            onClick={() => start('save')}
          >
            <CloudUpload size={16} />
            {tr('加密并存到云端', 'Encrypt & save to cloud')}
          </button>
        )
      )}
    </Modal>
  )
}
