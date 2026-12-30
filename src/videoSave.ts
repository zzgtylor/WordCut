import { tr } from './i18n'

type SaveStage = 'open' | 'create' | 'write' | 'close'

// File system errors can contain a full path. Only classify errors raised
// by the destination itself, and never propagate its message or cause.
export function videoSaveError(stage: SaveStage, error: unknown): Error {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined
  if (name === 'AbortError') return new DOMException('', 'AbortError')
  const action = {
    open: tr('无法选择视频保存位置。', 'Could not select a location for the video. '),
    create: tr('无法创建视频文件。', 'Could not create the video file. '),
    write: tr('视频写入中断。', 'Could not write the video data. '),
    close: tr('无法提交视频文件。', 'Could not finalize the video file. '),
  }[stage]
  if (name === 'QuotaExceededError')
    return new Error(
      action +
        tr(
          '可用空间不足。请换到有足够空间的磁盘，使用普通窗口而非临时窗口，或降低分辨率后重试。',
          'Not enough space. Try another drive, use a regular window instead of a private window, or retry at a lower resolution.',
        ),
    )
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'NoModificationAllowedError')
    return new Error(
      action +
        tr(
          '请检查写入权限，或选择其他可写文件夹后重试。',
          'Check write permission or retry in another writable folder.',
        ),
    )
  return new Error(
    action + tr('请换一个文件夹或磁盘后重试。', 'Retry in another folder or on another drive.'),
  )
}
