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
import { type Track } from './project'
import { type useCloud } from './useCloud'
import {
  cloudInput,
  openCloudTranscript,
  remoteEdit,
  runCloud,
  type CloudProgress,
  type VoiceLanguage,
} from './cloudClient'
import { qualityFor } from './exportAudio'
import { wavBytes } from './wav'
import { videoBudget, videoSettings } from './videoSettings'
import {
  MAX_OUTPUT,
  MEDIA_SECONDS,
  type Allowance,
  type CloudCaptionStyle,
  type RenderType,
} from './cloudProtocol'
import { cropAxis, framedVideo, wholePicture, type Framing, type Shape } from './framing'
import type { Cleanup } from './cleanTrack'
import { defaultStyle, type CaptionStyle } from './captionStyle'
import { cues } from './exports'
import { SoundOptions } from './SoundOptions'
import { mediaDuration } from './mediaDuration'
import { DeliveryButton } from './DeliveryButton'
import { chooseLong } from './longJob'
import { isLongMovie, MovieDialog } from './MovieDialog'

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
                  '连接后可用 Cloudflare 转写。长片可选 Railway 导出，上传前需确认。',
                  'Transcribe on Cloudflare. Optional long exports use Railway with your confirmation.',
                )}
          </p>
        </div>
      </div>
      {active ? (
        <>
          <Quota />
          <p className="wc-note">
            {tr(
              '上方为短片额度。长片转写按段发送音频，支持中断后续传。工作台授权在这台设备保留 7 天。',
              'The allowance above covers short jobs. Longer recordings use resumable audio windows. This device stays connected for 7 days.',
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
    case 'speech-budget':
      return tr(
        '云端语音额度已到上限或请求过快。稍后重新选择同一原片和语言，继续已保存的进度。',
        'Speech allowance or rate limit reached. Retry with the same file and language to resume saved progress.',
      )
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
    case 'consent':
      return tr(
        '请先勾选确认上传保留的字幕文字，或关闭烧录字幕。',
        'Confirm uploading retained caption text first, or turn off burned-in captions.',
      )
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
export type CloudJobInitialOptions = {
  format?: RenderType
  resolution?: 480 | 720 | 1080
  framing?: Framing
  cleanup?: Cleanup
  burn?: boolean
  style?: Partial<CloudCaptionStyle>
  captionConsent?: boolean
}
type JobProps = Sound & {
  cloud: Link
  source?: File
  importing: boolean
  close: () => void
  load: (p: Project, note?: string) => void
  local: (file?: File) => void
  done: () => void
  initialOptions?: CloudJobInitialOptions
}
export function CloudJob(props: JobProps) {
  if (!props.importing && isLongMovie(props.track, props.plan.total, props.tokens))
    return <MovieDialog {...props} explain={explanation} stage={(s) => stageLabel(s, false)} />
  return <StandardJob {...props} />
}

function StandardJob({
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
  initialOptions,
}: JobProps) {
  const [file, choose] = useState<File | undefined>(source)
  const [format, setFormat] = useState<RenderType>(initialOptions?.format ?? (track.video ? 'mp4' : 'wav'))
  const [resolution, setResolution] = useState<480 | 720 | 1080>(initialOptions?.resolution ?? 720)
  const [framing, setFraming] = useState<Framing>(initialOptions?.framing ?? wholePicture)
  const [cleanup, setCleanup] = useState<Cleanup>(
    initialOptions?.cleanup ?? { noise: false, loudness: false },
  )
  const [burn, setBurn] = useState(initialOptions?.burn ?? false)
  const [chosenStyle, setStyle] = useState<CloudCaptionStyle>({
    theme: initialOptions?.style?.theme ?? defaultStyle.theme,
    size: initialOptions?.style?.size ?? defaultStyle.size,
    position: initialOptions?.style?.position ?? defaultStyle.position,
    names: false,
    ...(initialOptions?.style?.safe !== undefined ? { safe: initialOptions.style.safe } : {}),
  })
  const [captionConsent, setCaptionConsent] = useState(initialOptions?.captionConsent ?? false)
  const [lang, setLang] = useState<VoiceLanguage>('auto')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<CloudProgress>()
  const [revision, recheck] = useState(0)
  const [checking, setChecking] = useState(false)
  const running = useRef<AbortController | null>(null)
  const busy = !!progress
  const timed = useMemo(() => (importing ? [] : cues(tokens, plan)), [importing, tokens, plan])
  const framed = useMemo(
    () => (track.video ? framedVideo(track.video, framing) : undefined),
    [track.video, framing],
  )
  const mp4Settings = useMemo(
    () => (!importing && format === 'mp4' && framed ? videoSettings(framed, resolution) : undefined),
    [importing, format, framed, resolution],
  )
  const axis =
    !importing && format === 'mp4' && track.video ? cropAxis(track.video, framing.shape) : undefined
  const upright = !!mp4Settings && mp4Settings.height > 1.6 * mp4Settings.width
  const style = useMemo(
    (): CloudCaptionStyle => ({
      ...chosenStyle,
      names: false,
      safe: upright && (chosenStyle.safe ?? true),
    }),
    [chosenStyle, upright],
  )
  const wantBurn = !importing && format === 'mp4' && !!track.video && burn && timed.length > 0
  const needsConsent = wantBurn && !captionConsent
  const hasOriginalAudio = useMemo(() => !!qualityFor(track), [track])
  const candidate = importing ? file : undefined
  const [metadata, setMetadata] = useState<{ file: File; seconds?: number }>()
  // Guard even the render before the effect starts. A replacement can have the same filename.
  const probing = !!candidate && metadata?.file !== candidate
  const seconds = candidate && !probing ? metadata?.seconds : undefined
  const long = !!candidate && !probing && chooseLong(candidate.size, seconds)
  const {
    input,
    previewBytes,
    problem: invalid,
    estimate,
  } = useMemo(() => {
    if (importing && (!file || long || probing)) return {}
    try {
      if (!importing && plan.total > MEDIA_SECONDS) throw Error('duration')
      const baseOptions = {
        ...(format === 'mp4' && framing.shape !== 'source' ? { framing } : {}),
        ...(cleanup.noise || cleanup.loudness ? { cleanup } : {}),
      }
      const prepared = importing
        ? cloudInput(file!, lang)
        : remoteEdit(
            track,
            tokens,
            format,
            resolution,
            wantBurn && captionConsent
              ? { ...baseOptions, burn: style, captionConsent: true }
              : baseOptions,
          )
      const totalBytes = prepared.files.reduce((sum, f) => sum + f.size, 0)
      const readyInput = needsConsent ? undefined : prepared
      if (!importing && format === 'wav') {
        const quality = qualityFor(track) ?? track.buffer
        const bytes = wavBytes(Math.round(plan.total * quality.sampleRate), quality.numberOfChannels)
        if (bytes > MAX_OUTPUT) throw Error('wav-limit')
      }
      if (!importing && format === 'mp4' && mp4Settings && plan.total > 0) {
        return {
          input: readyInput,
          previewBytes: totalBytes,
          estimate: { ...mp4Settings, ...videoBudget(mp4Settings, plan.total, MAX_OUTPUT) },
        }
      }
      return { input: readyInput, previewBytes: totalBytes }
    } catch (e) {
      return { problem: explanation(e instanceof Error ? e.message : '') }
    }
  }, [
    long,
    probing,
    captionConsent,
    cleanup,
    file,
    format,
    framing,
    importing,
    lang,
    mp4Settings,
    needsConsent,
    plan.total,
    resolution,
    style,
    tokens,
    track,
    wantBurn,
  ])
  const problem = invalid
  useEffect(() => {
    if (!candidate) return
    const ac = new AbortController()
    const finish = (seconds?: number) => {
      if (!ac.signal.aborted) setMetadata({ file: candidate, seconds })
    }
    void mediaDuration(candidate, ac.signal).then(finish, () => finish())
    return () => ac.abort()
  }, [candidate])
  const bytes =
    input?.files.reduce((sum, f) => sum + f.size, 0) ?? previewBytes ?? (importing ? (file?.size ?? 0) : 0)
  useEffect(() => () => running.current?.abort(), [])
  const cancel = () => {
    running.current?.abort()
    close()
  }
  async function run() {
    if (running.current || (!input && !long) || probing || problem || needsConsent) return
    setError('')
    setProgress({ stage: 'connecting' })
    const ac = (running.current = new AbortController())
    const { signal } = ac
    let project: Awaited<ReturnType<typeof openCloudTranscript>> | undefined
    try {
      signal.throwIfAborted()
      if ((await cloud.access()) !== 'connected') throw Error('locked')
      if (long && file) {
        const { openLong } = await import('./longSpeech')
        const { clear, ...opened } = await openLong(file, lang, signal, (step) => {
          if (!signal.aborted) {
            setProgress(step)
            if (step.stage === 'processing' && step.fraction === 1) setChecking(true)
          }
        })
        project = opened
        signal.throwIfAborted()
        load(
          project,
          tr(
            '长片已转写。点文字试听，选中后删除即可剪片。',
            'Transcript ready. Select and delete words to cut the recording.',
          ),
        )
        project = undefined
        void clear?.().catch(() => {})
        return
      }
      if (!input) throw Error('protocol')
      const result = await runCloud(input, signal, setProgress)
      signal.throwIfAborted()
      if ('transcript' in result && file) {
        setChecking(true)
        project = await openCloudTranscript(file, result.transcript, signal)
        load(
          project,
          tr('云端转写完成，请试听并核对人名。', 'Cloud transcript ready. Check names while listening.'),
        )
        project = undefined
      } else if ('file' in result && !importing) {
        saveAs(result.file, safeName(track.title) + '.' + format)
        done()
      } else throw Error('protocol')
    } catch (e) {
      if (!signal.aborted) {
        setError(
          long && e instanceof Error && e.message === 'network'
            ? tr(
                '转写中断。重新选择同一原片和语言，可从保存的位置继续。',
                'Transcription interrupted. Retry with the same file and language to resume saved progress.',
              )
            : explanation(e instanceof Error ? e.message : ''),
        )
        setProgress(undefined)
        setChecking(false)
        recheck((n) => n + 1)
      }
    } finally {
      project?.track.buffer.dispose?.()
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
      {long ? (
        <div className="wc-quota">
          <span>
            <Cloud size={16} /> Cloudflare
          </span>
          <span>{tr('长片 · 分段转写', 'Long recording · audio only')}</span>
        </div>
      ) : (
        <Quota revision={revision} />
      )}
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
                ? tr('支持一小时以上录音和视频', 'Recordings and videos over an hour supported')
                : (probing
                    ? tr('正在读取时长…', 'Checking duration…')
                    : seconds !== undefined
                      ? fmt(seconds, true)
                      : tr('按段读取', 'Read in sections')) +
                  ' · ' +
                  size(bytes)}
            </span>
          </label>
          <label className="wc-setting">
            {tr('录音语言', 'Spoken language')}
            <select value={lang} disabled={busy} onChange={(e) => setLang(e.target.value as VoiceLanguage)}>
              <option value="auto">{tr('自动识别', 'Detect automatically')}</option>
              <option value="zh">{tr('中文 · 简体', 'Chinese · Simplified')}</option>
              <option value="en">English</option>
            </select>
          </label>
          <p className="wc-note">
            {tr(
              '自动识别保留模型原始字形；需要转为简体字请选择「中文 · 简体」。',
              'Automatic detection keeps the model’s original script. Choose Chinese · Simplified to convert to simplified characters.',
            )}
          </p>
        </div>
      ) : (
        <>
          <div className="wc-file">
            <strong>{track.title}</strong>
            <span>
              {fmt(plan.total, true)}
              {bytes > 0 ? ' · ' + size(bytes) : ''}
            </span>
          </div>
          <div className="wc-choice">
            {track.video && choice('MP4', <Film size={18} />, 'mp4')}
            {choice('WAV', <AudioLines size={18} />, 'wav')}
            {choice('MP3', <AudioLines size={18} />, 'mp3')}
          </div>
          {format === 'mp4' && track.video && (
            <>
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
              <label className="wc-setting">
                {tr('画面比例', 'Picture shape')}
                <select
                  disabled={busy}
                  value={framing.shape}
                  onChange={(e) => {
                    setError('')
                    setFraming({ ...framing, shape: e.target.value as Shape })
                  }}
                >
                  <option value="source">{tr('原片比例', 'As recorded')}</option>
                  <option value="9:16">{tr('9:16 竖屏', '9:16 vertical')}</option>
                  <option value="4:5">4:5</option>
                  <option value="1:1">{tr('1:1 方形', '1:1 square')}</option>
                  <option value="16:9">{tr('16:9 横屏', '16:9 landscape')}</option>
                </select>
              </label>
              {axis && (
                <label className="wc-setting">
                  <span>{tr('保留的部分', 'Visible part')}</span>
                  <span aria-hidden="true">{axis === 'x' ? tr('左', 'Left') : tr('上', 'Top')}</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    disabled={busy}
                    aria-label={tr('保留的部分', 'Visible part')}
                    value={Math.round(framing.focus * 100)}
                    onChange={(e) => {
                      setError('')
                      setFraming({ shape: framing.shape, focus: Number(e.target.value) / 100 })
                    }}
                  />
                  <span aria-hidden="true">{axis === 'x' ? tr('右', 'Right') : tr('下', 'Bottom')}</span>
                </label>
              )}
            </>
          )}
          <div className="audio-choice">
            <div className="audio-summary">
              <span>{tr('音频精处理', 'Audio cleanup')}</span>
            </div>
            <SoundOptions
              track={track}
              tokens={tokens}
              plan={plan}
              original={hasOriginalAudio}
              how={cleanup}
              change={(next) => {
                setError('')
                setCleanup(next)
              }}
              busy={busy}
            />
          </div>
          {format === 'mp4' && track.video && timed.length > 0 && (
            <div className="audio-choice">
              <label>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={burn}
                  onChange={(e) => {
                    const checked = e.target.checked
                    setError('')
                    setBurn(checked)
                    if (!checked) setCaptionConsent(false)
                  }}
                />
                {tr('将字幕烧录到 MP4', 'Burn captions into MP4')}
              </label>
              {burn && (
                <>
                  <label className="wc-setting">
                    {tr('字幕样式', 'Caption style')}
                    <select
                      disabled={busy}
                      aria-label={tr('字幕样式', 'Caption style')}
                      value={style.theme}
                      onChange={(e) =>
                        setStyle((s) => ({ ...s, theme: e.target.value as CaptionStyle['theme'] }))
                      }
                    >
                      <option value="ink">{tr('半透明底', 'Soft box')}</option>
                      <option value="outline">{tr('白字描边', 'Outline')}</option>
                      <option value="gold">{tr('金色描边', 'Gold')}</option>
                    </select>
                  </label>
                  <label className="wc-setting">
                    {tr('字号', 'Caption size')}
                    <select
                      disabled={busy}
                      aria-label={tr('字号', 'Caption size')}
                      value={style.size}
                      onChange={(e) =>
                        setStyle((s) => ({ ...s, size: e.target.value as CaptionStyle['size'] }))
                      }
                    >
                      <option value="small">{tr('小', 'Small')}</option>
                      <option value="medium">{tr('中', 'Medium')}</option>
                      <option value="large">{tr('大', 'Large')}</option>
                    </select>
                  </label>
                  <label className="wc-setting">
                    {tr('位置', 'Caption position')}
                    <select
                      disabled={busy}
                      aria-label={tr('位置', 'Caption position')}
                      value={style.position}
                      onChange={(e) =>
                        setStyle((s) => ({ ...s, position: e.target.value as CaptionStyle['position'] }))
                      }
                    >
                      <option value="top">{tr('上方', 'Top')}</option>
                      <option value="middle">{tr('中央', 'Middle')}</option>
                      <option value="bottom">{tr('下方', 'Bottom')}</option>
                    </select>
                  </label>
                  {upright && (
                    <label>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={!!style.safe}
                        onChange={(e) => setStyle((s) => ({ ...s, safe: e.target.checked }))}
                      />
                      {tr('避开短视频平台的按钮', 'Keep clear of short-video buttons')}
                    </label>
                  )}
                  <small>
                    {tr(
                      '开启云端烧录会把保留的字幕文字发送到你的私人云工作台用于渲染画面；已删字词、说话人姓名、校正原词、章节标题、原文件名、密钥和历史记录绝不上传。',
                      'Cloud burn-in uploads retained caption text to your private cloud worker for video rendering. Deleted words, speaker names, original corrections, chapters, filenames, keys and history are never uploaded.',
                    )}
                  </small>
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={captionConsent}
                      onChange={(e) => {
                        setError('')
                        setCaptionConsent(e.target.checked)
                      }}
                    />
                    {tr(
                      '我了解并同意将保留的字幕文字上传至私人云工作台用于烧录（不含已删字词与说话人姓名）',
                      'I understand and agree to upload retained caption text to my private cloud worker for video burn-in (excludes deleted words and speaker names)',
                    )}
                  </label>
                </>
              )}
            </div>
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
          <p className="wc-note">
            {tr(
              'HDR、说话人字幕、XML 时间轴和 Word 文档可在「更多导出选项」中找到。',
              'Find HDR, speaker-name captions, XML timelines and Word documents under More export options.',
            )}
          </p>
        </>
      )}
      <p className="wc-note">
        <LockKeyhole size={14} />{' '}
        {long
          ? tr(
              '只把音频分段发送至 Cloudflare，视频画面留在本机。中断后选择相同原片和语言可续传。浏览器可保存最多 7 天的转写进度，请保留原片。',
              'Send audio only to Cloudflare. Video stays on this device. Keep your original. This browser can save progress for up to 7 days. Use the same file and language to resume.',
            )
          : importing
            ? tr(
                '将原片发送至 Cloudflare 转写。处理会话结束即释放，工程保存在此设备。',
                'Send the original to Cloudflare for transcription. WordCut releases the session after processing and keeps your draft on this device.',
              )
            : wantBurn && captionConsent
              ? tr(
                  '上传所需原片（含已剪内容）、剪辑时间和已确认保留的字幕文字（不含已删内容与姓名）。Cloudflare 生成成片后释放会话。',
                  'Send originals (including cut material), timings, and consented retained caption text (without deleted words or speaker names) to Cloudflare. WordCut releases the processing session after rendering.',
                )
              : tr(
                  '上传所需原片（含已剪内容）和剪辑时间，默认剥离全部文字与姓名。Cloudflare 生成成片后释放会话。',
                  'Send originals, including cut material, and timings to Cloudflare with all transcript text and speaker names stripped by default. WordCut releases the processing session after rendering.',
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
          <button type="button" className="text-btn" onClick={() => local(file)}>
            <HardDrive size={16} />
            {importing
              ? tr('本机或打开工程', 'Device or project')
              : tr('更多导出选项', 'More export options')}
          </button>
          <button
            className="btn primary"
            disabled={
              (!input && !long) || probing || !!problem || (!importing && !plan.total) || needsConsent
            }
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
