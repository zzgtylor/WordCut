import {
  Bookmark,
  History,
  Cloud,
  CloudCheck,
  MonitorDown,
  Keyboard,
  Command,
  ShieldCheck,
} from 'lucide-react'
import { type DialogName } from './Dialogs'
import { tr } from './i18n'
import { cloudEnabled, type Connection } from './useCloud'

export function StudioRail({ open, state }: { open: (view: DialogName) => void; state: Connection }) {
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
}
