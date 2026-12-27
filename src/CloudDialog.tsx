import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Cloud,
  CloudCheck,
  CloudUpload,
  HardDrive,
  LockKeyhole,
  FileAudio2,
  LoaderCircle,
  ArrowRight,
  RefreshCcw,
  ShieldCheck,
  Film,
  AudioLines,
} from 'lucide-react'
import { type Plan, type Token, fmt } from './edl'
import { tr } from './i18n'
import { Modal } from './Modal'
import { safeName, saveAs, type Project } from './Dialogs'
import { type Track, openDocument } from './project'
import { type useCloud } from './useCloud'
import { cloudInput, remoteEdit, runCloud, type CloudProgress, type VoiceLanguage } from './cloudClient'
import { qualityFor } from './exportAudio'
import { wavBytes } from './wav'
import { videoBudget, videoSettings } from './videoSettings'
import { MAX_OUTPUT, MEDIA_SECONDS, type Allowance, type RenderType } from './cloudProtocol'
import { mediaDuration } from './mediaDuration'
import { DECODER_DRIFT } from './mp3Recovery'
import { DeliveryButton } from './DeliveryButton'

type Link = ReturnType<typeof useCloud>
type Sound = { track: Track; tokens: Token[]; plan: Plan }
const size = (bytes: number) => Math.ceil(bytes / 104857.6) / 10 + ' MiB'

function Quota({ revision = 0 }: { revision?: number }) {
  const [info, setInfo] = useState<Allowance>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const ac = new AbortController()
    fetch('/api/cloud/quota', { signal: ac.signal, cache: 'no-store', redirect: 'error' })
      .then(async (r) => {
        if (!r.ok) throw Error()
        return r.json()
      })
      .then((data) => {
        if (!ac.signal.aborted) setInfo(data)
      })
      .catch(() => {
        if (!ac.signal.aborted) setInfo({ state: 'unknown', remaining: null, reserve: 125 })
      })
    return () => ac.abort()
  }, [revision, attempt])
  return (
    <div className="wc-quota">
      <span>
        <Cloud size={16} />
        Cloudflare
      </span>
      <span>
        {!info
          ? tr('正在检查…', 'Checking…')
          : info.remaining == null
            ? tr('暂无法查询额度', 'Allowance unavailable')
            : tr('今日可用 ' + info.remaining + ' 秒', info.remaining + ' s left today')}
      </span>
      <button
        type="button"
        className="icon"
        aria-label={tr('重新查询额度', 'Refresh allowance')}
        onClick={() => setAttempt((n) => n + 1)}
      >
        <RefreshCcw size={14} />
      </button>
      {info?.state === 'budget' && (
        <small>
          {tr(
            '低于启动所需的 ' + info.reserve + ' 秒，UTC 零点重置。',
            'Below the ' + info.reserve + ' s reserve. Resets at midnight UTC.',
          )}
        </small>
      )}
      {(info?.state === 'occupied' || info?.state === 'cooldown') && (
        <small>
          {tr(
            '上一任务刚启动，可先排队，空闲时再上传。',
            'The cloud is busy. Files wait on this device until a slot opens.',
          )}
        </small>
      )}
    </div>
  )
}

export function CloudSettings({
  cloud,
  close,
  vault,
}: {
  cloud: Link
  close: () => void
  vault: () => void
}) {
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const active = cloud.state === 'connected'
  const submit = async (code?: string) => {
    setError('')
    setWorking(true)
    const state = await cloud.access(code)
    if (state === 'offline')
      setError(tr('无法连接云端，请检查网络后重试。', 'Cloud unavailable. Check your connection.'))
    if (state === 'locked' && code)
      setError(tr('访问码无效或会话未保存。', 'Check the access code and allow cookies.'))
    if (state === 'connected' && code === '')
      setError(tr('未能断开，请重试。', 'Still connected. Try again.'))
    setValue('')
    setWorking(false)
  }
  return (
    <Modal title={tr('云端处理', 'Cloud processing')} className="wc-dialog" close={close}>
      <div className="wc-lead">
        {active ? <CloudCheck /> : <LockKeyhole />}
        <div>
          <strong>
            {active
              ? tr('私人工作台已连接', 'Private workspace connected')
              : tr('连接私人工作台', 'Connect your private workspace')}
          </strong>
          <p>
            {active
              ? tr(
                  '导入和导出会优先显示云端选项。每次上传都需你确认。',
                  'Cloud options appear first. You confirm every upload.',
                )
              : tr(
                  '连接后，转写和成片导出都由 Cloudflare 处理。',
                  'Use Cloudflare for transcription and media exports.',
                )}
          </p>
        </div>
      </div>
      {active ? (
        <>
          <Quota />
          <p className="wc-note">
            {tr(
              '单次上传最多 64 MiB。单个原片和成片各限 5 分钟。处理窗口最长 120 秒，每次启动预留 125 秒。授权在这台设备保留 7 天。',
              'Up to 64 MiB per upload. Each source and the finished cut can be up to 5 minutes. Jobs run for up to 120 s with a 125 s reserve. This device stays connected for 7 days.',
            )}
          </p>
        </>
      ) : (
        <form
          className="wc-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (value.trim()) void submit(value.trim())
          }}
        >
          <label>
            {tr('访问码', 'Access code')}
            <input
              className="name-field"
              autoComplete="off"
              type="password"
              maxLength={256}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={tr('使用私人启动文件内的访问码', 'From your private launcher')}
            />
          </label>
          <button className="btn primary" disabled={!value.trim() || working}>
            {tr('连接', 'Connect')}
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="wc-error">
          {error}
        </p>
      )}
      <button className="wc-linkrow" onClick={vault}>
        <ShieldCheck size={17} />
        {active && cloud.drafts
          ? tr('24 小时加密云草稿', '24-hour encrypted drafts')
          : tr('通过恢复码打开云草稿', 'Open with a recovery code')}
        <ArrowRight size={16} />
      </button>
      {active && (
        <div className="wc-bottom">
          <button className="text-btn" disabled={working} onClick={() => void submit('')}>
            {tr('断开连接', 'Disconnect')}
          </button>
          <button className="btn primary" onClick={close}>
            {tr('完成', 'Done')}
          </button>
        </div>
      )}
    </Modal>
  )
}

function explanation(code: string) {
  switch (code) {
    case 'budget':
      return tr(
        '剩余额度不足以安全启动任务，UTC 零点重置。',
        'Not enough time left for a job. Resets at midnight UTC.',
      )
    case 'busy':
      return tr(
        '云端仍在忙。文件保留在此处，可稍后重试。',
        'Cloud is busy. Keep this window open and try again shortly.',
      )
    case 'empty':
      return tr(
        '未找到可处理的人声，请检查素材和保留的片段。',
        'No speech or playable cut found. Check your media.',
      )
    case 'limit':
      return tr(
        '上传限 64 MiB，成片限 96 MiB。请缩短片段或降低画质。',
        '64 MiB upload and 96 MiB output limit. Try a shorter clip or a lower resolution.',
      )
    case 'sources':
      return tr(
        '最多可上传 8 个原片，请分段导出或使用本机导出。',
        'Use up to 8 sources. Split the cut or export on your device.',
      )
    case 'document':
      return tr(
        '时间线超过 8 MiB，请分段导出或使用本机导出。',
        'The timeline exceeds 8 MiB. Split the cut or export on your device.',
      )
    case 'wav-limit':
      return tr(
        '多声道 WAV 成片超过 96 MiB。请用 MP3，或选择本机导出。',
        'The WAV exceeds 96 MiB. Choose MP3 or export on your device.',
      )
    case 'duration':
      return tr(
        '每个原片和最终成片最长 5 分钟。',
        'Each source and the resulting cut must be at most 5 minutes.',
      )
    case 'source':
      return tr(
        '原片或时间与工程不符，请检查文件。',
        'Source or timing mismatch. Check the original recording.',
      )
    case 'media':
      return tr(
        '无法读取这个文件，请使用带声音的音频或视频。',
        'Choose a readable audio or video file with sound.',
      )
    case 'timing':
    case 'asr':
      return tr(
        '没有获取可靠的逐词时间。可重试或导入已有字幕。',
        'Could not obtain word timings. Retry or import existing subtitles.',
      )
    case 'network':
    case 'protocol':
      return tr(
        '云端连接中断。请检查网络及云端授权，任务不会自动重传。',
        'Connection interrupted. Check the network and your cloud access. No automatic re-upload.',
      )
    case 'timeout':
      return tr('任务超时，请缩短片段或降低分辨率。', 'Timed out. Try a shorter clip or lower resolution.')
    case 'locked':
      return tr('请重新连接私人工作台。', 'Reconnect to your private workspace.')
    default:
      return tr(
        '云端处理未成功。原片和剪辑仍在，可重试或选本机处理。',
        'Cloud job failed. Your original and edits are safe. Retry or use this device.',
      )
  }
}

function stageLabel(step: CloudProgress, upload: boolean) {
  switch (step.stage) {
    case 'connecting':
      return tr('正在连接云端…', 'Connecting…')
    case 'waiting':
      return tr(
        '等待空位，最多再等 ' + step.seconds + ' 秒',
        'Waiting for a slot, up to ' + step.seconds + ' s more',
      )
    case 'uploading':
      return tr('正在上传原片', 'Uploading originals')
    case 'processing':
      return upload ? tr('正在转写', 'Transcribing') : tr('正在生成成片', 'Rendering')
    case 'downloading':
      return tr('正在接收成片', 'Receiving export')
  }
}
type JobProps = Sound & {
  cloud: Link
  source?: File
  importing: boolean
  close: () => void
  load: (p: Project, note?: string) => void
  local: (file?: File) => void
  done: () => void
}
export function CloudJob({
  cloud,
  source,
  importing,
  track,
  tokens,
  plan,
  close,
  load,
  local,
  done,
}: JobProps) {
  const [file, choose] = useState<File | undefined>(source)
  const [format, setFormat] = useState<RenderType>(track.video ? 'mp4' : 'wav')
  const [resolution, setResolution] = useState<480 | 720 | 1080>(720)
  const [lang, setLang] = useState<VoiceLanguage>('auto')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<CloudProgress>()
  const [revision, recheck] = useState(0)
  const [checking, setChecking] = useState(false)
  const running = useRef<AbortController | null>(null)
  const busy = !!progress
  const { input, problem: invalid, estimate } = useMemo(() => {
    if (importing && !file) return {}
    try {
      if (!importing && plan.total > MEDIA_SECONDS) throw Error('duration')
      const input = importing ? cloudInput(file!, lang) : remoteEdit(track, tokens, format, resolution)
      if (!importing && format === 'wav') {
        const quality = qualityFor(track) ?? track.buffer
        const bytes = wavBytes(Math.round(plan.total * quality.sampleRate), quality.numberOfChannels)
        if (bytes > MAX_OUTPUT) throw Error('wav-limit')
      }
      if (!importing && format === 'mp4' && track.video && plan.total > 0) {
        const settings = videoSettings(track.video, resolution)
        return { input, estimate: { ...settings, ...videoBudget(settings, plan.total, MAX_OUTPUT) } }
      }
      return { input }
    } catch (e) {
      return { problem: explanation(e instanceof Error ? e.message : '') }
    }
  }, [file, format, importing, lang, plan.total, resolution, tokens, track])
  const candidate = importing && input ? file : undefined
  const [metadata, setMetadata] = useState<{ file: File; seconds?: number }>()
  // Guard even the render before the effect starts. A replacement can have the same filename.
  const probing = !!candidate && metadata?.file !== candidate
  const seconds = candidate && !probing ? metadata?.seconds : undefined
  const tooLong = seconds !== undefined && seconds > MEDIA_SECONDS
  const problem = tooLong
    ? tr(
        '原片超过 5 分钟，未上传。请先截短素材，或选择本机处理。',
        'Longer than 5 minutes. Nothing was uploaded. Trim the source or use this device.',
      )
    : invalid
  useEffect(() => {
    if (!candidate) return
    const ac = new AbortController()
    const finish = (seconds?: number) => {
      if (!ac.signal.aborted) setMetadata({ file: candidate, seconds })
    }
    void mediaDuration(candidate, ac.signal).then(finish, () => finish())
    return () => ac.abort()
  }, [candidate])
  const bytes = input?.files.reduce((sum, f) => sum + f.size, 0) ?? (importing ? (file?.size ?? 0) : 0)
  useEffect(() => () => running.current?.abort(), [])
  const cancel = () => {
    running.current?.abort()
    close()
  }
  async function run() {
    if (running.current || !input || probing || problem) return
    setError('')
    setProgress({ stage: 'connecting' })
    const ac = (running.current = new AbortController())
    const { signal } = ac
    let media: Track | undefined
    try {
      signal.throwIfAborted()
      if ((await cloud.access()) !== 'connected') throw Error('locked')
      const result = await runCloud(input, signal, setProgress)
      signal.throwIfAborted()
      if ('transcript' in result && file) {
        setChecking(true)
        const { makeTrack } = await import('./media')
        const { hash, duration, words, peaks } = result.transcript
        media = await makeTrack(
          file,
          false,
          signal,
          undefined,
          undefined,
          false,
          peaks ? { duration, peaks } : undefined,
        )
        if (hash !== media.hash || Math.abs(duration - media.duration) > DECODER_DRIFT)
          throw Error('source')
        const { tokens } = openDocument(words, media)
        signal.throwIfAborted()
        load(
          { track: media, tokens, unsaved: true },
          tr('云端转写完成，请试听并核对人名。', 'Cloud transcript ready. Check names while listening.'),
        )
        media = undefined
      } else if ('file' in result && !importing) {
        saveAs(result.file, safeName(track.title) + '.' + format)
        done()
      } else throw Error('protocol')
    } catch (e) {
      if (!signal.aborted) {
        setError(explanation(e instanceof Error ? e.message : ''))
        setProgress(undefined)
        setChecking(false)
        recheck((n) => n + 1)
      }
    } finally {
      media?.buffer.dispose?.()
      running.current = null
    }
  }
  const choice = (label: string, icon: ReactNode, value: RenderType) => (
    <button
      aria-pressed={format === value}
      disabled={busy}
      onClick={() => {
        setError('')
        setFormat(value)
      }}
    >
      {icon}
      {label}
    </button>
  )
  return (
    <Modal
      title={importing ? tr('云端转写', 'Cloud transcription') : tr('云端导出', 'Cloud export')}
      className="wc-dialog cloud-job"
      close={cancel}
    >
      <Quota revision={revision} />
      {importing ? (
        <div className="wc-stack">
          <label className="wc-media">
            <input
              type="file"
              accept="audio/*,video/*,.mkv,.mov,.m4a,.webm,.opus"
              disabled={busy}
              onChange={(e) => {
                choose(e.target.files?.[0])
                setError('')
              }}
            />
            {file ? <FileAudio2 /> : <CloudUpload />}
            <strong>{file?.name || tr('选择录音或视频', 'Choose audio or video')}</strong>
            <span aria-live="polite">
              {!file
                ? tr('最长 5 分钟 · 最大 64 MiB', 'Up to 5 minutes · 64 MiB')
                : (probing
                    ? tr('正在读取时长…', 'Checking duration…')
                    : seconds !== undefined
                      ? fmt(seconds, true)
                      : tr('最长 5 分钟', 'Up to 5 minutes')) + ' · ' + size(bytes)}
            </span>
          </label>
          <label className="wc-setting">
            {tr('录音语言', 'Spoken language')}
            <select value={lang} disabled={busy} onChange={(e) => setLang(e.target.value as VoiceLanguage)}>
              <option value="auto">{tr('自动识别', 'Detect automatically')}</option>
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </label>
        </div>
      ) : (
        <>
          <div className="wc-file">
            <strong>{track.title}</strong>
            <span>
              {fmt(plan.total, true)}
              {input ? ' · ' + size(bytes) : ''}
            </span>
          </div>
          <div className="wc-choice">
            {track.video && choice('MP4', <Film size={18} />, 'mp4')}
            {choice('WAV', <AudioLines size={18} />, 'wav')}
            {choice('MP3', <AudioLines size={18} />, 'mp3')}
          </div>
          {format === 'mp4' && (
            <label className="wc-setting">
              {tr('分辨率', 'Resolution')}
              <select
                disabled={busy}
                value={resolution}
                onChange={(e) => {
                  setError('')
                  setResolution(Number(e.target.value) as 480 | 720 | 1080)
                }}
              >
                {[480, 720, 1080].map((h) => (
                  <option key={h} value={h}>
                    {h}p
                  </option>
                ))}
              </select>
            </label>
          )}
          {estimate && (
            <p className="wc-note" aria-live="polite">
              {estimate.width} × {estimate.height} · {tr('预计约 ', 'Approx. ')}
              {size(estimate.estimatedBytes)}
              {estimate.reduced &&
                tr(
                  ' · 已适当降低码率，建议选较低分辨率。',
                  ' · Bitrate reduced for the size limit. A lower resolution may look better.',
                )}{' '}
              {tr(
                '成片上限 96 MiB，上传到下载共限 120 秒。',
                '96 MiB maximum. The 120-second window includes transfers.',
              )}
            </p>
          )}
          <DeliveryButton track={track} tokens={tokens} plan={plan} disabled={busy} onError={setError} />
        </>
      )}
      <p className="wc-note">
        <LockKeyhole size={14} />{' '}
        {importing
          ? tr(
              '将原片发送至 Cloudflare 转写。处理会话结束即释放，工程保存在此设备。',
              'Send the original to Cloudflare for transcription. WordCut releases the session after processing and keeps your draft on this device.',
            )
          : tr(
              '上传所需原片（含已剪内容）和剪辑时间。Cloudflare 生成成片后释放会话。',
              'Send originals, including cut material, and timings to Cloudflare. WordCut releases the processing session after rendering.',
            )}
      </p>
      {(error || problem) && (
        <p role="alert" className="wc-error">
          {error || problem}
        </p>
      )}
      {progress ? (
        <>
          <div className="wc-progress" role="status">
            <LoaderCircle size={17} className="spin" />
            {checking ? tr('正在核对原片…', 'Verifying source…') : stageLabel(progress, importing)}
            {!checking && progress.fraction !== undefined && (
              <strong>{Math.round(progress.fraction * 100)}%</strong>
            )}
          </div>
          <button className="btn" onClick={cancel}>
            {tr('取消任务', 'Cancel job')}
          </button>
        </>
      ) : (
        <div className="wc-bottom">
          <button className="text-btn" onClick={() => local(file)}>
            <HardDrive size={16} />
            {importing
              ? tr('本机或打开工程', 'Device or project')
              : tr('更多导出选项', 'More export options')}
          </button>
          <button
            className="btn primary"
            disabled={!input || probing || !!problem || (!importing && !plan.total)}
            onClick={run}
          >
            <CloudUpload size={16} />
            {importing ? tr('上传并转写', 'Upload & transcribe') : tr('上传并生成', 'Upload & render')}
          </button>
        </div>
      )}
    </Modal>
  )
}
