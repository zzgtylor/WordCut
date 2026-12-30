import { memo } from 'react'
import {
  Bookmark,
  CircleAlert,
  Cloud,
  CloudCheck,
  Command,
  Download,
  FolderClock,
  Globe2,
  HardDrive,
  History,
  Keyboard,
  KeyRound,
  LoaderCircle,
  MonitorDown,
  Pencil,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import { RepositoryLink, type DialogName } from './Dialogs'
import { tr, type Language } from './i18n'
import { cloudEnabled, type Connection } from './useCloud'

export function Logo() {
  return (
    <div className="logo">
      <img src="./brand.svg" width={34} height={34} alt="" />
      WordCut
    </div>
  )
}

export const StudioRail = memo(function StudioRail({
  open,
  state,
}: {
  open: (view: DialogName) => void
  state: Connection
  locale?: Language
}) {
  const active = state === 'connected'
  const action = (Icon: typeof Bookmark, label: string, view: DialogName, aria = label, hint = '') => (
    <button
      className={'rail-' + view + (view === 'cloud' && active ? ' active' : '')}
      onClick={() => open(view)}
      aria-label={aria}
      title={aria + hint}
    >
      <Icon size={20} aria-hidden="true" />
      <span>{label}</span>
    </button>
  )
  return (
    <div className="studio-rail" role="navigation" aria-label={tr('工作台', 'Workspace')}>
      <img src="./brand.svg" width="35" height="35" alt="" />
      {action(Command, tr('命令', 'Commands'), 'commands', undefined, ' (⌘ / Ctrl + K)')}
      {action(Bookmark, tr('章节', 'Chapters'), 'chapters', undefined, ' (M)')}
      {action(History, tr('版本', 'Versions'), 'versions', tr('历史版本', 'Saved versions'))}
      {cloudEnabled && (
        <>
          <i />
          {action(
            active ? CloudCheck : Cloud,
            active ? tr('已连接', 'Online') : tr('云端', 'Cloud'),
            'cloud',
            tr('云端处理', 'Cloud processing'),
          )}
          {action(ShieldCheck, tr('云草稿', 'Transfer'), 'vault', tr('加密云草稿', 'Encrypted drafts'))}
        </>
      )}
      <span className="rail-space" />
      {action(MonitorDown, tr('安装', 'Install'), 'install', tr('安装 WordCut', 'Install WordCut'))}
      {action(Keyboard, tr('快捷键', 'Shortcuts'), 'help', tr('快捷键', 'Keyboard shortcuts'), ' (?)')}
    </div>
  )
})

export interface StudioHeaderProps {
  title: string
  demo?: boolean
  preferImport?: boolean
  locale: Language
  loadingDemo: boolean
  draftStatus: string
  draftError?: string
  statusText: string
  hasKey: boolean
  open: (view: DialogName) => void
  switchLanguage: (next: Language) => void
}

export const StudioHeader = memo(function StudioHeader({
  title,
  demo,
  preferImport,
  locale,
  loadingDemo,
  draftStatus,
  draftError,
  statusText,
  hasKey,
  open,
  switchLanguage,
}: StudioHeaderProps) {
  return (
    <header>
      <div className="identity">
        <Logo />
        <i className="sep" />
        <button
          className="project-title"
          aria-label={tr('重命名项目', 'Rename project')}
          title={title + tr(' · 点击重命名', ' · Click to rename')}
          onClick={() => open('rename')}
        >
          <span>{title}</span>
          <Pencil size={14} />
        </button>
        {demo && (
          <span className="example" title={tr('双人合成语音示例', 'Synthetic dialogue sample')}>
            {tr('示例', 'Demo')}
          </span>
        )}
      </div>
      <nav>
        <button
          className="lang"
          aria-label={tr('切换至英语', 'Switch to Chinese')}
          disabled={loadingDemo}
          onClick={() => switchLanguage(locale === 'en' ? 'zh' : 'en')}
        >
          <Globe2 size={16} />
          <span className={locale === 'en' ? 'chosen' : ''}>EN</span>
          <i>/</i>
          <span className={locale === 'zh' ? 'chosen' : ''}>中文</span>
        </button>
        <button
          className={'text-btn draft-btn ' + draftStatus}
          aria-label={tr('草稿箱', 'Drafts')}
          title={draftError || tr('打开本机草稿箱', 'Open local drafts')}
          onClick={() => open('drafts')}
        >
          {draftStatus === 'error' ? (
            <CircleAlert size={17} />
          ) : draftStatus === 'saved' ? (
            <HardDrive size={17} />
          ) : draftStatus === 'saving' ? (
            <LoaderCircle className="spin" size={17} />
          ) : (
            <FolderClock size={17} />
          )}
          <span>{statusText}</span>
        </button>
        <button
          className={'text-btn key-btn' + (hasKey ? ' configured' : '')}
          aria-label={tr('API 密钥', 'API key')}
          title={tr('API 密钥', 'API key')}
          onClick={() => open('key')}
        >
          <KeyRound size={17} />
          <span>{tr('API 密钥', 'API key')}</span>
        </button>
        <RepositoryLink inHeader />
        <i className="sep" />
        <button
          className={preferImport ? 'btn primary' : 'btn'}
          aria-label={tr('导入', 'Import')}
          title={tr('导入音视频或打开项目', 'Import media or open a project')}
          onClick={() => open('import')}
        >
          <Upload size={17} />
          <span>{tr('导入', 'Import')}</span>
        </button>
        <button
          className={preferImport ? 'btn' : 'btn primary'}
          onClick={() => open('export')}
          title={tr('导出成片、字幕或项目', 'Export media, captions or a project')}
        >
          <Download size={17} />
          {tr('导出', 'Export')}
        </button>
      </nav>
    </header>
  )
})
