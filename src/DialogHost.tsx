import { Component, Suspense, type ReactNode } from 'react'
import { Modal } from './Modal'
import { tr } from './i18n'

/** The document and player remain mounted if a lazy tool is slow or its chunk fails to load. */
export class DialogHost extends Component<{ close: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    const { close, children } = this.props
    if (this.state.failed)
      return (
        <Modal close={close} title={tr('工具未打开', 'Tool unavailable')}>
          <p className="lede">
            {tr(
              '当前剪辑仍在。请先保存工程，检查网络后重新打开本页。',
              'Your edit is still here. Save your work, check the network, then reopen WordCut.',
            )}
          </p>
        </Modal>
      )
    return (
      <Suspense
        fallback={
          <Modal close={close} title={tr('载入工具…', 'Loading tool…')}>
            <progress />
          </Modal>
        }
      >
        {children}
      </Suspense>
    )
  }
}
