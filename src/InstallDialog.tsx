import { useState, useEffect } from 'react'
import { MonitorDown, WifiOff } from 'lucide-react'
import { Modal } from './Modal'
import { tr } from './i18n'
import { cloudEnabled } from './useCloud'
import { canPrompt, installed, installApp, offlineReady, prepare } from './installation'

export function InstallDialog({ close }: { close: () => void }) {
  const [ready, mark] = useState(false)
  useEffect(() => {
    let closed = false
    void offlineReady().then((cached) => {
      if (cached && !closed) mark(true)
    })
    return () => {
      closed = true
    }
  }, [])
  const [working, start] = useState(false)
  const [done, finish] = useState(installed)
  const [prompt, show] = useState(canPrompt)
  const [error, fail] = useState(false)
  const apple =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)
  const safari =
    /Safari/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|Android/.test(navigator.userAgent)
  const tip = apple
    ? tr(
        '用 Safari 打开本站，轻点分享，再选「添加到主屏幕」。',
        'In Safari, tap Share and choose Add to Home Screen.',
      )
    : safari
      ? tr('在 Safari 的「文件」菜单中，选择「添加到程序坞」。', 'In Safari choose File, then Add to Dock.')
      : tr(
          '在 Chrome 或 Edge 中打开此页，选择地址栏中的安装图标，或在浏览器菜单里选择安装应用。',
          'Open this page in Chrome or Edge. Choose the install icon in the address bar or Install app in the browser menu.',
        )
  return (
    <Modal title={tr('安装 WordCut', 'Install WordCut')} className="wc-dialog" close={close}>
      <div className="wc-lead">
        <MonitorDown />
        <div>
          <strong>
            {done
              ? tr('正在使用独立窗口', 'Running as an app')
              : tr('像打开软件一样开始剪辑', 'Open WordCut in its own window')}
          </strong>
          <p>{done ? tr('从应用图标启动即可。', 'Launch it from your app icon.') : tip}</p>
        </div>
      </div>
      {!done && prompt && (
        <button
          className="btn primary"
          onClick={async () => {
            try {
              finish(await installApp())
            } catch {
              fail(true)
            } finally {
              show(canPrompt())
            }
          }}
        >
          {tr('立即安装', 'Install app')}
        </button>
      )}
      <div className="wc-lead">
        <WifiOff />
        <div>
          <strong>{tr('离线编辑', 'Offline editing')}</strong>
          <p>
            {tr(
              '离线缓存包含界面、编辑工具和示例，不含个人文件或转写模型。',
              'Cache the workspace, editing tools and demos without personal files or transcription models.',
            )}
            {cloudEnabled &&
              tr('云端处理和云草稿仍需联网。', ' Cloud jobs and cloud drafts still need a connection.')}
          </p>
        </div>
      </div>
      {ready ? (
        <p className="wc-note" role="status">
          {tr(
            '离线编辑已就绪。关闭所有 WordCut 窗口后，新版本将自动生效。',
            'Offline editing is ready. Updates activate after all WordCut windows close.',
          )}
        </p>
      ) : (
        <button
          className="btn"
          disabled={working}
          onClick={async () => {
            start(true)
            fail(false)
            try {
              await prepare()
              mark(true)
            } catch {
              fail(true)
            } finally {
              start(false)
            }
          }}
        >
          {working ? tr('正在准备…', 'Preparing…') : tr('启用离线编辑', 'Enable offline editing')}
        </button>
      )}
      {error && (
        <p role="alert" className="wc-error">
          {tr(
            '请使用支持安装的浏览器，检查网络和存储空间。',
            'Check browser support, connectivity and free storage.',
          )}
        </p>
      )}
    </Modal>
  )
}
