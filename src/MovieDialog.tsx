import { useEffect, useMemo, useRef, useState } from 'react'
import { CloudUpload, Film, HardDrive, LoaderCircle, LockKeyhole } from 'lucide-react'
import { tr } from './i18n'
import { fmt, type Plan, type Token } from './edl'
import { Modal } from './Modal'
import { safeName, saveAs } from './Dialogs'
import { DeliveryButton } from './DeliveryButton'
import { activeSources } from './cloudProject'
import { LIMIT, MAX_DOCUMENT, MEDIA_SECONDS } from './cloudProtocol'
import { renderDocument, type CloudProgress } from './cloudClient'
import type { Track } from './project'
import type { useCloud } from './useCloud'
import { movieEdit, runMovie } from './movieClient'
import { canStageAudio, stageAudio } from './audioDownload'
import type { MovieResolution } from './movieProtocol'

export function isLongMovie(track: Track, seconds: number, tokens?: Token[]) {
  if (!track.video) return false
  if (seconds > MEDIA_SECONDS || track.duration > MEDIA_SECONDS) return true
  try {
    const { assets } = activeSources(track)
    const total = assets.reduce((s, t) => s + t.file.size, 0)
    if (assets.some((t) => t.duration > MEDIA_SECONDS) || total > LIMIT) return true
    if (total + MAX_DOCUMENT <= LIMIT) return false
    if (!tokens) return true
    const { docText } = renderDocument(track, tokens, false, MEDIA_SECONDS)
    return total + new Blob([docText]).size > LIMIT
  } catch {
    return false
  }
}

type Picker = (opts: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<FileSystemFileHandle>
type Props = {
  cloud: ReturnType<typeof useCloud>
  track: Track
  plan: Plan
  tokens: Token[]
  close: () => void
  local: () => void
  done: () => void
  explain: (code: string) => string
  stage: (step: CloudProgress) => string
}
function message(code: string, explain: Props['explain']) {
  switch (code) {
    case 'movie-offline':
      return tr(
        '长片服务暂不可用。可稍后重试或选择本机导出。',
        'Long export is unavailable. Retry later or export on this device.',
      )
    case 'movie-duration':
    case 'duration':
      return tr(
        '长片云导出支持 3 小时内的原片和成片。',
        'Sources and finished movies can be up to 3 hours each.',
      )
    case 'movie-size':
      return tr(
        '原片上限 8 GiB，成片上限 750 MiB。请尝试 480p 或本机导出。',
        'Up to 8 GiB in and 750 MiB out. Try 480p or export on this device.',
      )
    case 'movie-clips':
      return tr(
        '时间线过于复杂，云端最多支持 4,096 个片段和 80,000 个文字或停顿。请分段或用本机导出。',
        'Cloud export supports up to 4,096 clips and 80,000 words or pauses. Split this cut or use device export.',
      )
    case 'sources':
      return tr(
        '长片云导出一次处理一个原片。多素材工程请用本机导出。',
        'Long exports support one source. Use device export for multiple recordings.',
      )
    case 'storage':
      return tr(
        '临时磁盘空间不足，请选 480p 或改用本机导出。',
        'Temporary disk space is low. Try 480p or export on this device.',
      )
    case 'checksum':
      return tr(
        '成片校验失败，已放弃写入。请重试。',
        'The movie failed verification. No partial download was saved. Retry.',
      )
    case 'expired':
      return tr(
        '临时任务已过期或服务已重启。请重新提交。',
        'The job expired or the service restarted. Please submit again.',
      )
    case 'media':
    case 'codec':
      return tr(
        '请用带声音的 MP4、MOV、MKV 或 WebM，建议使用 1080p 以内的原片。',
        'Use an MP4, MOV, MKV or WebM with audio. Up to 1080p recommended.',
      )
    case 'network':
    case 'waiting':
      return tr(
        '连接中断。请在 4 分钟内保持相同剪辑和画质重试，以继续还在云端的任务。',
        'Connection lost. Retry this cut and resolution within 4 minutes to resume an available job.',
      )
    case 'save':
      return tr(
        '此浏览器无法流式保存。请用新版 Chrome 独立标签页或改用本机导出。',
        'Streaming save unavailable. Try a standalone Chrome tab or use device export.',
      )
    default:
      return explain(code)
  }
}
export function MovieDialog({ track, plan, tokens, cloud, local, done, close, stage, explain }: Props) {
  const [resolution, select] = useState<MovieResolution>(480)
  const [progress, setProgress] = useState<CloudProgress>()
  const [error, setError] = useState('')
  const running = useRef<AbortController | null>(null)
  const busy = !!progress
  const { prepared, problem } = useMemo(() => {
    if (!cloud.longRender) return { problem: 'movie-offline' }
    if (!plan.total) return { problem: 'empty' }
    try {
      return { prepared: movieEdit(track, tokens, resolution) }
    } catch (e) {
      return { problem: e instanceof Error ? e.message : 'source' }
    }
  }, [cloud.longRender, track, tokens, resolution, plan.total])
  useEffect(() => () => running.current?.abort(), [])
  const cancel = () => {
    running.current?.abort()
    close()
  }
  async function run() {
    if (running.current || !prepared) return
    const ac = (running.current = new AbortController())
    const signal = ac.signal
    const filename = safeName(track.title) + '-cut.mp4'
    setError('')
    setProgress({ stage: 'connecting' })
    try {
      const picker = (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker
      const handle = picker
        ? await picker.call(window, {
            suggestedName: filename,
            types: [{ description: 'MP4', accept: { 'video/mp4': ['.mp4'] } }],
          })
        : undefined
      signal.throwIfAborted()
      if (!handle && !canStageAudio()) throw Error('save')
      if ((await cloud.access()) !== 'connected') throw Error('locked')
      signal.throwIfAborted()
      const save = (stream: WritableStream<Uint8Array>) =>
        runMovie(
          prepared,
          signal,
          (p) => {
            if (!signal.aborted) setProgress(p)
          },
          stream,
        )
      if (handle) await save(await handle.createWritable())
      else await stageAudio('mp4', signal, save, (file) => saveAs(file, filename))
      if (!signal.aborted) done()
    } catch (e) {
      if (!signal.aborted) {
        if (!(e instanceof Error && e.name === 'AbortError'))
          setError(
            message(e instanceof DOMException ? 'save' : e instanceof Error ? e.message : '', explain),
          )
        setProgress(undefined)
      }
    } finally {
      running.current = null
    }
  }
  return (
    <Modal title={tr('云端导出', 'Cloud export')} className="wc-dialog cloud-job" close={cancel}>
      <div className="wc-file">
        <strong>{track.title}</strong>
        <span>{fmt(plan.total, true)} · MP4</span>
      </div>
      {cloud.longRender && (
        <>
          <label className="wc-setting">
            <span>
              <Film size={16} /> {tr('长片画质', 'Long video quality')}
            </span>
            <select
              disabled={busy}
              value={resolution}
              onChange={(e) => {
                select(Number(e.target.value) as MovieResolution)
                setError('')
              }}
            >
              <option value={480}>{tr('480p · 省流量', '480p · Smaller file')}</option>
              <option value={720}>{tr('720p · 更清晰', '720p · More detail')}</option>
            </select>
          </label>
          <p className="wc-note">
            {tr(
              '单个原片最长 3 小时、最大 8 GiB。成片上限 750 MiB，长片自动调整码率。一次处理一项，请保持此页打开。',
              'One source up to 3 hours and 8 GiB. The bitrate adapts to a 750 MiB output limit. One job at a time. Keep this tab open.',
            )}
          </p>
          <p className="wc-note">
            <LockKeyhole size={14} />{' '}
            {tr(
              '确认后，原片（含已剪内容）和剪辑时间经 Cloudflare 发送至 Railway。不另传文件名和文稿。临时分块加密，下载或取消后清理，断线约 4 分钟后过期。',
              'Send the original, including cut material, and edit timings via Cloudflare to Railway. No transcript or filename is sent separately. Temporary chunks are encrypted. Files expire after download, cancellation or about 4 minutes offline.',
            )}
          </p>
        </>
      )}
      {(error || problem) && (
        <p role="alert" className="wc-error">
          {error || message(problem!, explain)}
        </p>
      )}
      {progress ? (
        <>
          <div className="wc-progress" role="status">
            <LoaderCircle size={17} className="spin" />
            {stage(progress)}
            {progress.fraction !== undefined && <strong>{Math.floor(progress.fraction * 100)}%</strong>}
          </div>
          <button className="btn" onClick={cancel}>
            {tr('取消任务', 'Cancel job')}
          </button>
        </>
      ) : (
        <>
          <DeliveryButton track={track} tokens={tokens} plan={plan} disabled={busy} onError={setError} />
          <div className="wc-bottom">
            <button type="button" className="text-btn" onClick={() => local()}>
              <HardDrive size={16} />
              {tr('更多导出选项', 'More export options')}
            </button>
            {cloud.longRender && (
              <button className="btn primary" disabled={!prepared} onClick={run}>
                <CloudUpload size={16} />
                {tr('上传至 Railway 并导出', 'Upload to Railway & export')}
              </button>
            )}
          </div>
        </>
      )}
    </Modal>
  )
}
