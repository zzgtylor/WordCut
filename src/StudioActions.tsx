import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Bookmark,
  History as HistoryIcon,
  Download,
  FileText,
  Upload,
  Plus,
  Trash2,
  Clock3,
  Search,
  HardDrive,
  Keyboard,
  MonitorDown,
  Cloud,
  ShieldCheck,
  FolderClock,
  AudioLines,
  ListOrdered,
} from 'lucide-react'
import { tr } from './i18n'
import { Modal } from './Modal'
import { type DialogName, message } from './Dialogs'
import { fmt, validLabel, editedAt, type Plan, type History, type Arrangement, type Token } from './edl'
import { type Track } from './project'
import {
  markers,
  parseClock,
  targetWord,
  saveVersion,
  versionFor,
  removeVersion,
  MAX_VERSIONS,
} from './studio'
import { cloudEnabled } from './useCloud'

type Actions = {
  open: (name: DialogName) => void
  plan: Plan
  seek: (time: number) => void
  locked: boolean
}

export function Commands({ open, plan, seek, locked, close }: Actions & { close: () => void }) {
  const [query, change] = useState('')
  const [index, select] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const mac = /Mac|iPhone|iPad/.test(navigator.platform)
  const term = query.trim().toLowerCase()
  const time = parseClock(term, plan.total)
  type Entry = [DialogName, string, typeof Plus, string?, string?]
  const cloud: Entry[] = cloudEnabled
    ? [
        ['cloud', tr('云端处理', 'Cloud processing'), Cloud, '', 'cloud login connect 转写 导出'],
        [
          'vault',
          tr('加密云草稿', 'Encrypted drafts'),
          ShieldCheck,
          '',
          'cloud save open store transfer 存到云端 恢复 24h',
        ],
      ]
    : []
  const items: Entry[] = [
    ['word', tr('用 Word 文档剪辑', 'Edit in Word'), FileText, '', 'word docx 文档'],
    ['chapters', tr('章节', 'Chapters'), Bookmark, 'M', 'bookmark mark 时间 标签 书签'],
    ['versions', tr('历史版本', 'Saved versions'), HistoryIcon, '', 'history restore rollback 备份 恢复'],
    ...cloud,
    ['drafts', tr('本机草稿箱', 'Device drafts'), HardDrive],
    ['import', tr('导入工程或媒体', 'Import media or a project'), Upload],
    [
      'export',
      tr('导出与下载', 'Export & download'),
      Download,
      mac ? '⌘ S' : 'Ctrl S',
      'zip srt vtt mp4 mp3 wav',
    ],
    ['wave', tr('波形剪辑', 'Waveform cut'), AudioLines],
    ['arrange', tr('重排段落', 'Reorder paragraphs'), ListOrdered],
    ['append', tr('添加素材', 'Add media'), FolderClock],
    ['install', tr('安装 WordCut', 'Install WordCut'), MonitorDown, '', 'offline 离线'],
    ['help', tr('快捷键', 'Keyboard shortcuts'), Keyboard, '?'],
  ]
  const visible = items.filter(
    ([id, label, , key, alias]) =>
      (!locked || !['word', 'wave', 'arrange', 'append'].includes(id)) &&
      [id, label, key, alias].join(' ').toLowerCase().includes(term),
  )
  const chosen = time !== undefined ? 0 : Math.min(index, Math.max(0, visible.length - 1))
  function go() {
    if (time !== undefined) return seek(time)
    if (visible[chosen]) open(visible[chosen][0])
  }
  useEffect(() => {
    ref.current?.querySelector('[data-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [chosen, query])
  return (
    <Modal title={tr('命令与跳转', 'Commands & navigation')} close={close} className="wc-dialog wc-command">
      <div className="wc-search">
        <Search size={17} />
        <input
          className="name-field"
          type="search"
          value={query}
          onChange={(e) => {
            change(e.target.value)
            select(0)
          }}
          aria-label={tr('搜索命令或输入时间', 'Find command or time')}
          placeholder={tr('搜索命令，或输入 01:20 跳转', 'Find a command or enter 01:20')}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              go()
            } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && visible.length) {
              e.preventDefault()
              select((chosen + (e.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length)
            }
          }}
        />
      </div>
      <div className="wc-command-list" ref={ref}>
        {time !== undefined ? (
          <button onClick={go} data-current="true">
            <Clock3 />
            {tr('跳到成片 ', 'Go to edited time ') + fmt(time, true)}
            <ArrowRight />
          </button>
        ) : (
          visible.map(([id, label, Icon, key], i) => (
            <button key={id} data-current={i === chosen} onClick={() => open(id)}>
              <Icon />
              {label}
              {key ? <kbd>{key}</kbd> : <ArrowRight />}
            </button>
          ))
        )}
        {!visible.length && time === undefined && (
          <p className="wc-note">
            {tr('未找到命令。可跳转到 00:00 至 ', 'No matches. Enter a time from 00:00 to ') +
              fmt(plan.total)}
          </p>
        )}
      </div>
    </Modal>
  )
}

export function Chapters({
  tokens,
  plan,
  index,
  close,
  save,
  focus,
  locked,
}: {
  tokens: Token[]
  plan: Plan
  index: number
  close: () => void
  save: (index: number, name: string) => void
  focus: (index: number) => void
  locked: boolean
}) {
  const [target, setTarget] = useState(() => targetWord(tokens, index))
  const label = tokens[target]?.chapter
  const [name, rename] = useState(label ?? '')
  const markersHere = markers(tokens, plan)
  const canAdd = !locked && target >= 0 && !tokens[target].mediaOnly
  const valid = canAdd && validLabel(name.trim()) && name.trim() !== label
  const field = useRef<HTMLInputElement>(null)
  return (
    <Modal title={tr('章节', 'Chapters')} close={close} className="wc-dialog">
      <p className="wc-note">
        {tr(
          '章节跟随文稿移动。剪掉对应文字后，成片和交付包会一起更新。',
          'Chapters follow your words. Cut or move a passage to update the chapter list and ZIP.',
        )}
      </p>
      {canAdd && (
        <form
          className="wc-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) save(target, name)
          }}
        >
          <label>
            {tr('章节名称', 'Chapter name')}
            <input
              required
              ref={field}
              maxLength={120}
              className="name-field"
              value={name}
              onChange={(e) => rename(e.target.value)}
              placeholder={fmt(editedAt(plan, tokens[target].start), true) + ' · ' + tokens[target].text}
            />
          </label>
          <button className="btn primary" disabled={!valid}>
            {tr('保存章节', 'Save chapter')}
          </button>
        </form>
      )}
      {!canAdd && (
        <p className="wc-note">
          {tr('在转写完成且有保留文字时可添加章节。', 'Keep a transcribed word to add a chapter.')}
        </p>
      )}
      <div className="wc-list">
        {markersHere.map((point) => (
          <div key={point.index}>
            <button onClick={() => focus(point.index)}>
              <time>{fmt(point.time, true)}</time>
              <span>{point.title}</span>
            </button>
            {!locked && (
              <>
                <button
                  className="text-btn"
                  onClick={() => {
                    setTarget(point.index)
                    rename(point.title)
                    field.current?.focus()
                  }}
                >
                  {tr('改名', 'Rename')}
                </button>
                <button
                  className="icon"
                  aria-label={tr('移除 ', 'Remove ') + point.title}
                  onClick={() => save(point.index, '')}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}
          </div>
        ))}
      </div>
    </Modal>
  )
}

export function Versions({
  history,
  track,
  assets,
  update,
  restore,
  close,
  locked,
}: {
  history: History
  track: Track
  assets: Track[]
  update: (h: History) => void
  restore: (a: Arrangement) => void
  close: () => void
  locked: boolean
}) {
  const [name, rename] = useState('')
  const [error, warn] = useState('')
  const [target, confirm] = useState(-1)
  const versions = history.versions ?? []
  function change(run: () => void) {
    try {
      run()
    } catch (e) {
      warn(message(e))
    }
  }
  const ok = validLabel(name.trim()) && !locked && versions.length < MAX_VERSIONS
  return (
    <Modal title={tr('历史版本', 'Saved versions')} close={close} className="wc-dialog">
      <p className="wc-note">
        {tr(
          '在本机草稿中保留最多 10 个剪辑版本。恢复后可以撤销，原始媒体不会重复存储。',
          'Save up to ten cuts in this device draft. Restore is undoable and reuses the original media.',
        )}
      </p>
      <form
        className="wc-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (ok) change(() => update(saveVersion(history, track, name)))
        }}
      >
        <label>
          {tr('版本名称', 'Version name')}
          <input
            required
            className="name-field"
            value={name}
            onChange={(e) => rename(e.target.value)}
            maxLength={120}
            placeholder={tr('例如，去掉片头', 'Example, shorter intro')}
          />
        </label>
        <button className="btn primary" disabled={!ok}>
          {tr('保存版本', 'Save version')}
        </button>
      </form>
      {locked && (
        <p className="wc-note">
          {tr('请先完成转写和原片校验。', 'Finish transcription and verification first.')}
        </p>
      )}
      <div className="wc-list">
        {versions.map((v, i) => (
          <div key={v.createdAt + '-' + i}>
            <button
              disabled={locked}
              aria-label={tr('恢复 ', 'Restore ') + v.name}
              onClick={() => change(() => restore(versionFor(v, assets)))}
            >
              <span>
                {v.name}
                <small>{new Date(v.createdAt).toLocaleString()}</small>
              </span>
              <strong>{tr('恢复', 'Restore')}</strong>
            </button>
            {target === i ? (
              <>
                <button className="text-btn wc-danger" onClick={() => update(removeVersion(history, i))}>
                  {tr('确认删除', 'Delete version')}
                </button>
                <button className="text-btn" onClick={() => confirm(-1)}>
                  {tr('取消', 'Cancel')}
                </button>
              </>
            ) : (
              <button
                className="icon"
                aria-label={tr('删除 ', 'Remove ') + v.name}
                onClick={() => confirm(i)}
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        ))}
      </div>
      {error && (
        <p className="wc-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
