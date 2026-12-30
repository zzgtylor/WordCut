import { useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Modal } from './Modal'
import { tr } from './i18n'

export type SwitchTarget = 'import' | 'drafts' | 'vault'
export type StagedImport = { files: File[]; device: boolean }
export type VaultDraftState = { code: string; autoRead: boolean }
export type SwitchGuardState = {
  switchTo: SwitchTarget | null
  backup: boolean
  // Only a guarded vault read needs consent across two dialogs.
  guardApproved: boolean
  stagedImport: StagedImport | null
  recoveredDraft: File | null
  vault: VaultDraftState
}

export type SwitchGuardAction =
  | { type: 'stage-import'; files: File[]; device: boolean; recovered?: boolean; pending: boolean }
  | { type: 'request-switch'; target: 'import' | 'drafts'; device?: boolean; pending: boolean }
  | { type: 'request-vault-decrypt'; code: string; pending: boolean }
  | { type: 'set-vault-code'; code: string }
  | { type: 'vault-read-started' }
  | { type: 'vault-read-failed' }
  | { type: 'start-backup' }
  | { type: 'finish-backup' }
  | { type: 'cancel-export' }
  | { type: 'discard-unsaved' }
  | { type: 'saved-automatically' }
  | { type: 'cancel-guard' }
  | { type: 'close-modal' }
  | { type: 'edit-made' }

export type SwitchGuardStep = {
  state: SwitchGuardState
  modal?: 'guard' | 'import' | 'drafts' | 'vault' | 'export' | null
  device?: boolean
}

export function initialSwitchGuard(): SwitchGuardState {
  return {
    switchTo: null,
    backup: false,
    guardApproved: false,
    stagedImport: null,
    recoveredDraft: null,
    vault: { code: '', autoRead: false },
  }
}

export function stepSwitchGuard(state: SwitchGuardState, action: SwitchGuardAction): SwitchGuardStep {
  switch (action.type) {
    case 'stage-import': {
      const next: SwitchGuardState = {
        ...state,
        guardApproved: false,
        backup: false,
        stagedImport: { files: action.files, device: action.device },
        recoveredDraft: action.recovered && action.files[0] ? action.files[0] : state.recoveredDraft,
      }
      // A resumed file is a new switch, even while another download has approval.
      const fresh = action.recovered && action.files[0] && action.files[0] !== state.recoveredDraft
      if (action.pending && !(fresh && state.guardApproved)) {
        return { state: { ...next, switchTo: 'import' }, modal: 'guard' }
      }
      return { state: { ...next, switchTo: null }, modal: 'import', device: action.device }
    }
    case 'request-switch': {
      const next: SwitchGuardState = {
        ...state,
        guardApproved: false,
        backup: false,
        stagedImport: null,
      }
      if (action.pending) {
        return { state: { ...next, switchTo: action.target }, modal: 'guard' }
      }
      return {
        state: { ...next, switchTo: null },
        modal: action.target,
        device: action.device,
      }
    }
    case 'request-vault-decrypt': {
      const vault = { code: action.code, autoRead: true }
      if (action.pending) {
        return {
          state: { ...state, backup: false, guardApproved: false, switchTo: 'vault', vault },
          modal: 'guard',
        }
      }
      return {
        state: { ...state, backup: false, guardApproved: false, switchTo: null, vault },
        modal: 'vault',
      }
    }
    case 'set-vault-code':
      return { state: { ...state, guardApproved: false, vault: { code: action.code, autoRead: false } } }
    case 'vault-read-started':
      return { state: { ...state, vault: { ...state.vault, autoRead: false } } }
    case 'start-backup':
      return {
        state: { ...state, backup: true },
        modal: 'export',
        device: true,
      }
    case 'finish-backup': {
      if (state.switchTo) {
        const target = state.switchTo
        return {
          state: { ...state, backup: false, guardApproved: target === 'vault', switchTo: null },
          modal: target,
          ...(target === 'import' ? { device: state.stagedImport?.device ?? false } : {}),
        }
      }
      return {
        state: { ...state, backup: false, guardApproved: false },
        modal: null,
      }
    }
    case 'cancel-export': {
      if (state.backup && state.switchTo) {
        return {
          state: { ...state, backup: false, guardApproved: false },
          modal: 'guard',
        }
      }
      return stepSwitchGuard(state, { type: 'close-modal' })
    }
    case 'discard-unsaved': {
      const target = state.switchTo
      return {
        state: { ...state, backup: false, guardApproved: target === 'vault', switchTo: null },
        modal: target,
        ...(target === 'import' ? { device: state.stagedImport?.device ?? false } : {}),
      }
    }
    case 'saved-automatically': {
      if (!state.switchTo || state.backup) return { state }
      const target = state.switchTo
      return {
        state: { ...state, switchTo: null },
        modal: target,
        ...(target === 'import' ? { device: state.stagedImport?.device ?? false } : {}),
      }
    }
    case 'cancel-guard':
    case 'close-modal':
      return {
        state: {
          ...state,
          switchTo: null,
          guardApproved: false,
          backup: false,
          stagedImport: null,
          vault: { ...state.vault, autoRead: false },
        },
        modal: null,
      }
    case 'vault-read-failed':
    case 'edit-made':
      return state.guardApproved ? { state: { ...state, guardApproved: false } } : { state }
  }
}

type Props = {
  error: string
  close: () => void
  retry: () => void
  discard: () => void
  backup: () => void
  canBackup: boolean
  emergency?: boolean
  versionNote?: string
}
export function SaveGuard({
  error,
  close,
  retry,
  discard,
  backup,
  canBackup,
  emergency = false,
  versionNote,
}: Props) {
  const [confirm, setConfirm] = useState(false)
  return (
    <Modal
      title={error ? tr('当前修改尚未保存', 'Unsaved changes') : tr('正在保存修改', 'Saving changes')}
      close={close}
    >
      {error ? (
        <>
          <p className="warning" role="alert">
            {error}
          </p>
          {confirm ? (
            <p className="privacy">
              {tr(
                '切换项目会丢失本次未保存的修改，确定仍要继续吗？',
                'Switching projects will lose the unsaved changes. Continue anyway?',
              )}
            </p>
          ) : (
            <p className="privacy">
              {emergency
                ? tr(
                    '原片校验尚未完成。可先导出紧急备份并保留原始媒体文件，恢复时需校验原片大小、时长和 SHA-256。',
                    'Media verification has not finished. Export an emergency edits backup and keep the original media file to verify size, duration and SHA-256 on restore.',
                  )
                : tr(
                    '取消切换可继续编辑。备份后请保留原片，JSON 含已删文字。',
                    'Cancel to keep editing. Keep the original with your backup. JSON includes deleted words.',
                  )}
            </p>
          )}
          {!confirm && versionNote && <p className="privacy">{versionNote}</p>}
        </>
      ) : (
        <p className="privacy" role="status">
          <LoaderCircle className="spin" size={16} />
          {tr('保存完成后将继续切换。', 'The switch will continue once the latest edit is saved.')}
        </p>
      )}
      <div className="actions guard-actions">
        <button className="btn" onClick={close}>
          {tr('取消切换', 'Cancel switch')}
        </button>
        {error &&
          (confirm ? (
            <button className="btn discard" onClick={discard}>
              {tr('确认放弃修改', 'Discard changes')}
            </button>
          ) : (
            <>
              {canBackup && (
                <button className="btn" onClick={backup}>
                  {emergency
                    ? tr('导出紧急备份', 'Emergency edits backup')
                    : tr('导出 JSON 备份', 'Back up JSON')}
                </button>
              )}
              <button className="btn primary" onClick={retry}>
                {tr('重试保存', 'Retry save')}
              </button>
              <button className="danger" onClick={() => setConfirm(true)}>
                {tr('放弃修改并切换…', 'Switch without saving…')}
              </button>
            </>
          ))}
      </div>
    </Modal>
  )
}
