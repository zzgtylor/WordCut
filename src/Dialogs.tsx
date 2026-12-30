import { useState, useEffect, useRef } from 'react'
import {
  Upload,
  Music2,
  Laptop,
  Sparkles,
  Timer,
  FileJson,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  CircleAlert,
  ChevronRight,
  ExternalLink,
  Github,
  Headphones,
  LoaderCircle,
} from 'lucide-react'
import { groupImports, readGroups, resolveAssets, isScript } from './materials'
import { isPackage, unpackProject } from './projectPackage'
import { join, renderTrack, splitPlan, validateArrangement } from './sequence'
import {
  type Track,
  type Project,
  type EmergencyMedia,
  openDocument,
  relinkEmergencyBackup,
  versionScopeNote,
} from './project'
import { initial, type Plan, tokenize } from './edl'
import { tr, language, type Language } from './i18n'
import {
  availableModels,
  defaultModel,
  type LocalModel,
  modelMB,
  modelName,
  isModelCached,
} from './localModel'
import { useEarlyDownload } from './earlyDownload'
import { recognitionText } from './recognitionText'
import { diskAvailable, mediaNote, movieAdvice, useVideoCheck } from './videoCheck'
import { transcribeLocal, preferredDevice, rememberDevice, type DeviceChoice } from './localAsr'
import { clearCheckpoints, MAX_CHECKPOINT_JOBS, type PendingCheckpoints } from './localCheckpoint'
import { inspectGaps, parseCaptions, isCaptionFile } from './intake'
import { partialTokens } from './partial'
import { Modal } from './Modal'
import demoWords from './demo.json'
import demoEnglish from './demo-en.json'
export type { Project } from './project'
export type DialogName =
  | 'commands'
  | 'chapters'
  | 'versions'
  | 'cloud'
  | 'vault'
  | 'install'
  | 'guard'
  | 'append'
  | 'word'
  | 'arrange'
  | 'repair'
  | 'trim'
  | 'timing'
  | 'selection'
  | 'reviewCuts'
  | 'wave'
  | 'terms'
  | 'voices'
  | 'background'
  | 'highlights'
  | 'import'
  | 'export'
  | 'key'
  | 'correct'
  | 'rename'
  | 'help'
  | 'speaker'
  | 'drafts'
  | 'retakes'
  | 'notes'
  | 'tail'
  | 'continue'
  | 'rough'
const KEY = 'wordcut:gemini-key'
// Keep previously opted-in settings compatible. New keys are scoped to a
// single tab until the user chooses device storage in the key dialog.
function remembered() {
  try {
    return !!localStorage.getItem(KEY)
  } catch {
    return false
  }
}
export const readKey = () => {
  try {
    return sessionStorage.getItem(KEY) || localStorage.getItem(KEY) || ''
  } catch {
    return ''
  }
}
export function storeKey(value: string, remember = remembered()) {
  try {
    const text = value.trim()
    if (!text) {
      sessionStorage.removeItem(KEY)
      localStorage.removeItem(KEY)
    } else if (remember) {
      localStorage.setItem(KEY, text)
      sessionStorage.removeItem(KEY)
    } else {
      sessionStorage.setItem(KEY, text)
      if (remembered()) localStorage.removeItem(KEY)
    }
  } catch {
    throw new Error(
      tr(
        '无法访问本地存储，请在浏览器中允许此站点保存数据。',
        'Local storage is unavailable. Allow this site to save data in your browser.',
      ),
    )
  }
}
export const message = (e: unknown) =>
  e instanceof SyntaxError
    ? tr('JSON 格式有误，请检查文件内容。', 'Invalid JSON. Please check your file.')
    : e instanceof Error
      ? e.message
      : tr('操作失败，请重试。', 'Something went wrong. Please try again.')
export function BatchNotice({ count }: { count: number }) {
  if (count <= MAX_CHECKPOINT_JOBS) return null
  return (
    <p className="warning" role="note">
      {tr(
        `浏览器最多保留 ${MAX_CHECKPOINT_JOBS} 个转写任务的进度。这批素材可以一起导入，中断后部分文件可能需要重新转写。`,
        `This browser keeps progress for up to ${MAX_CHECKPOINT_JOBS} transcription jobs. You can import the whole batch, but a retry may need to transcribe some files again.`,
      )}
    </p>
  )
}

export function ErrorNote({ error }: { error: string }) {
  return error ? (
    <p className="error" role="alert">
      <CircleAlert size={17} />
      {error}
    </p>
  ) : null
}
export function KeyInput({ value, change }: { value: string; change: (v: string) => void }) {
  const [reveal, setReveal] = useState(false)
  return (
    <div>
      <div className="key-label">
        <label htmlFor="key">Google AI Studio API Key</label>
        <a className="link" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
          {tr('获取密钥', 'Get a key')} <ExternalLink size={13} />
        </a>
      </div>
      <div className="key-input">
        <KeyRound size={17} />
        <input
          id="key"
          type={reveal ? 'text' : 'password'}
          value={value}
          onChange={(e) => change(e.target.value)}
          placeholder={tr('粘贴你的 API Key', 'Paste your API key')}
          autoComplete="off"
          spellCheck={false}
        />
        <button
          type="button"
          aria-label={reveal ? tr('隐藏密钥', 'Hide API key') : tr('显示密钥', 'Show API key')}
          className="icon"
          onClick={() => setReveal(!reveal)}
        >
          {reveal ? <EyeOff /> : <Eye />}
        </button>
      </div>
    </div>
  )
}
export function KeyDialog({ close, saved }: { close: () => void; saved: () => void }) {
  const [key, setKey] = useState(readKey)
  const [error, setError] = useState('')
  const [persist, setPersist] = useState(remembered)
  function save(value: string) {
    try {
      storeKey(value, persist)
      saved()
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <Modal title={tr('API 密钥', 'API key')} close={close}>
      <KeyInput value={key} change={setKey} />
      <label className="remember-key">
        <input type="checkbox" checked={persist} onChange={(e) => setPersist(e.target.checked)} />
        {tr('在这台设备上记住密钥', 'Remember on this device')}
      </label>
      <p className="privacy">
        <LockKeyhole size={16} />
        {tr(
          '默认只在当前标签页使用。勾选后保存在此站点的本地存储中。仅在使用 Google 转写和 AI 功能时发送给 Google。只在可信设备和站点上使用。',
          'Keys stay in this tab by default. If you opt in, this site remembers the key in local storage. Only Google transcription and AI tools send it to Google. Use a trusted device and site.',
        )}
      </p>
      <ErrorNote error={error} />
      <div className="actions">
        {readKey() && (
          <button className="danger" onClick={() => save('')}>
            {tr('清除密钥', 'Remove key')}
          </button>
        )}
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        <button className="btn primary" disabled={!key.trim()} onClick={() => save(key)}>
          {tr('保存密钥', 'Save key')}
        </button>
      </div>
    </Modal>
  )
}
export function Rename({
  name,
  close,
  save,
  correction = false,
  doubt = false,
  speaker = false,
  others = [],
}: {
  name: string
  close: () => void
  save: (v: string) => void
  correction?: boolean
  /** Recognition was unsure, so saving without a change confirms the word. */
  doubt?: boolean
  speaker?: boolean
  others?: string[]
}) {
  const [value, setValue] = useState(name)
  const clash = speaker && name !== value.trim() && others.includes(value.trim())
  return (
    <Modal
      title={
        correction
          ? tr('校正文字', 'Correct word')
          : speaker
            ? tr('修改说话人', 'Rename speaker')
            : tr('重命名项目', 'Rename project')
      }
      close={close}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim() && !clash) save(value.trim())
        }}
      >
        <input
          className="name-field"
          autoFocus
          aria-label={
            correction
              ? tr('校正后的文字', 'Corrected text')
              : speaker
                ? tr('说话人名称', 'Speaker name')
                : tr('项目名称', 'Project name')
          }
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            // The key that opened the dialog may still be down.
            if (e.key === 'Enter' && e.repeat) e.preventDefault()
          }}
          maxLength={speaker ? 48 : 120}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        {correction && (
          <p className="privacy">
            {tr(
              '只更新文稿和字幕，保留原声、画面和时间戳。',
              'Changes the transcript and captions. Audio, video and timing stay the same.',
            )}
            {doubt && tr('没听错就直接保存，标记会去掉。', ' Save it unchanged if the word is right.')}
          </p>
        )}
        {speaker && (
          <p className="privacy">
            {tr(
              '所有相同说话人的段落、净稿和字幕将同步更新。',
              'This changes all of their paragraphs, captions and transcript exports.',
            )}
          </p>
        )}
        {clash && <ErrorNote error={tr('已有同名说话人，请换个名称。', 'This name is already in use.')} />}
        <div className="actions">
          <button className="btn" type="button" onClick={close}>
            {tr('取消', 'Cancel')}
          </button>
          <button className="btn primary" disabled={!value.trim() || clash}>
            {tr('保存', 'Save')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function RepositoryLink({ inHeader = false }: { inHeader?: boolean }) {
  const label = tr('GitHub 项目仓库（在新标签页打开）', 'WordCut on GitHub (opens in a new tab)')
  return (
    <a
      className={inHeader ? 'text-btn repo-link' : 'link'}
      href="https://github.com/zzgtylor/WordCut"
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={label}
    >
      {inHeader && <Github size={18} aria-hidden="true" />}
      <span>GitHub</span>
      {!inHeader && <ExternalLink size={13} aria-hidden="true" />}
    </a>
  )
}

export function FeedbackLink() {
  return (
    <a className="link" href="./feedback.html" target="_blank" rel="noopener noreferrer">
      {tr('使用反馈', 'Feedback')}
    </a>
  )
}

export function Help({ close }: { close: () => void }) {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
  const shortcuts = [
    [tr('命令与时间跳转', 'Commands and time jump'), mod + ' + K'],
    [tr('添加章节', 'Add chapter'), 'M'],
    [tr('播放 / 暂停', 'Play / pause'), 'Space'],
    [
      tr(
        '专业剪辑预览（回退或减速 / 播放暂停 / 播放或加速）',
        'Shuttle playback (back or slower / play-pause / play or faster)',
      ),
      'J / K / L',
    ],
    [tr('调慢 / 调快试听倍速（0.5×–2×）', 'Step playback speed down / up (0.5×–2×)'), '[ / ]'],
    [tr('删除 / 恢复选区', 'Cut / restore'), 'Backspace'],
    [tr('撤销', 'Undo'), mod + ' + Z'],
    [tr('重做', 'Redo'), mod + ' + Shift + Z'],
    [tr('查找文稿', 'Find text'), mod + ' + F'],
    [tr('查找并替换字幕错字', 'Find & replace transcript text'), mod + ' + H'],
    [tr('跳到下一处低置信度待核对字词', 'Jump to next doubtful word'), 'Alt + D'],
    [tr('剪切或复制片段', 'Cut or copy clip'), mod + ' + X / C'],
    [tr('在选区前粘贴片段', 'Paste clip before selection'), mod + ' + V'],
    [tr('在选区后粘贴片段', 'Paste clip after selection'), mod + ' + Shift + V'],
    [tr('移动段落（重排窗口）', 'Move in the paragraph list'), 'Alt + ↑ / ↓'],
    [tr('全选文稿', 'Select all'), mod + ' + A'],
    [tr('扩展选区', 'Extend selection'), 'Shift + ← / →'],
    [tr('编辑选中的文稿', 'Edit selected text'), 'Enter / F2'],
    [tr('在字词间移动', 'Move by word'), '← / →'],
    [tr('未选中时跳 5 秒', 'Skip 5 s without a selection'), '← / →'],
    [tr('清除选区', 'Clear selection'), 'Esc'],
  ]
  return (
    <Modal title={tr('操作与快捷键', 'Keyboard shortcuts')} close={close}>
      <p className="lede">
        {tr(
          '点词定位，拖选后用鼠标拖动已选文字可移动对应音视频。双击或回车可校正文稿和字幕。要剪掉一个字，先用逐字对齐拆分，再选字按退格。点说话人姓名可改名。',
          'Select words, then drag the selection with a mouse to move its media. Double-click or press Enter to correct text and captions. Use Align words to split a phrase before cutting individual words. Click a speaker to rename them.',
        )}
      </p>
      <div className="shortcuts">
        {shortcuts.map(([t, k]) => (
          <div key={t}>
            {t}
            <kbd>{k}</kbd>
          </div>
        ))}
      </div>
      <p className="privacy">
        {tr(
          '换浏览器或站点前，请先导出 JSON 工程并保留全部原片。草稿只在当前浏览器和站点可用。',
          'Before switching browsers or sites, export a JSON project and keep all original files. Drafts stay in this browser and site.',
        )}
      </p>
      <div className="help-footer">
        <FeedbackLink />
        <RepositoryLink />
        <a className="link" href="./NOTICE.txt" target="_blank" rel="noreferrer">
          {tr('开源许可', 'Licenses')}
        </a>
        <span>WordCut · {tr('工作室预览版', 'Studio preview')}</span>
      </div>
    </Modal>
  )
}
export async function loadDemo(lang: Language = language(), signal?: AbortSignal): Promise<Project> {
  const name = lang === 'en' ? 'demo-en.mp3' : 'demo.mp3'
  const [{ makeTrack }, res] = await Promise.all([import('./media'), fetch('./' + name, { signal })])
  if (!res.ok) throw new Error(tr('示例音频加载失败。', 'Could not load sample audio.'))
  const track = await makeTrack(new File([await res.blob()], name, { type: 'audio/mpeg' }), true, signal)
  track.demoLang = lang
  track.title = lang === 'en' ? 'City Walks · Two Stops Early' : '城市漫游 · 下班后的两站路'
  return { track, tokens: tokenize(lang === 'en' ? demoEnglish : demoWords, track.duration) }
}
export function saveAs(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const el = document.createElement('a')
  el.href = url
  el.download = name
  document.body.append(el)
  el.click()
  el.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, '-').slice(0, 120) || 'WordCut'
export function ImportDialog({
  close,
  files,
  load,
  hasEdits,
  current,
  currentPlan,
  openWord,
}: {
  close: () => void
  files: File[]
  load: (p: Project, notice?: string) => void
  hasEdits: boolean
  current?: Track
  openWord?: (file?: File) => void
  currentPlan?: Plan
}) {
  const [recordings, setRecordings] = useState(() => files.filter((f) => !isScript(f) && !isPackage(f)))
  const [scripts, setScripts] = useState(() => files.filter(isScript))
  const media = recordings[0],
    data = scripts[0]
  const [mode, setMode] = useState<'device' | 'gemini' | 'json'>(data ? 'json' : 'device')
  const [spoken, setSpoken] = useState<'auto' | 'zh' | 'en'>('auto')
  const [model, setModel] = useState<LocalModel>(defaultModel)
  const [device, setDevice] = useState(preferredDevice)
  const [cached, setCached] = useState<LocalModel>()
  const { check, loading: checking, failed } = useVideoCheck(media)
  const estimate = check
    ? movieAdvice(check.video, check.seconds, diskAvailable(), check.codecs)
    : undefined
  useEffect(() => {
    let active = true
    void isModelCached(model).then((hit) => {
      if (active) setCached(hit ? model : undefined)
    })
    return () => {
      active = false
    }
  }, [model])
  const early = useEarlyDownload(media && mode === 'device' && cached !== model ? model : undefined)
  const [scriptMeta, setScriptMeta] = useState<{
    emergency?: EmergencyMedia[]
    portableVersions?: number
  } | null>(null)
  useEffect(() => {
    if (!data || isCaptionFile(data) || data.size > 32 * 1024 * 1024) {
      setScriptMeta(null)
      return
    }
    let active = true
    void data
      .text()
      .then((text) => {
        if (!active) return
        const parsed = JSON.parse(text)
        if (parsed?.format === 'wordcut-emergency-backup') {
          const list: EmergencyMedia[] =
            Array.isArray(parsed.assets) && parsed.assets.length
              ? parsed.assets
              : parsed.media
                ? [parsed.media]
                : []
          setScriptMeta({ emergency: list })
        } else if (parsed?.format === 'wordcut-edl' && Array.isArray(parsed.versions) && parsed.versions.length) {
          setScriptMeta({ portableVersions: parsed.versions.length })
        } else {
          setScriptMeta(null)
        }
      })
      .catch(() => {
        if (active) setScriptMeta(null)
      })
    return () => {
      active = false
    }
  }, [data])
  const [rough, setRough] = useState(true)
  const [key, setKey] = useState(readKey)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [over, setOver] = useState(false)
  const ab = useRef<AbortController | null>(null)
  const sound = useRef<HTMLInputElement>(null),
    json = useRef<HTMLInputElement>(null)
  const verifying = useRef<AbortController | null>(null)
  const [verified, setVerified] = useState<number>()
  useEffect(
    () => () => {
      ab.current?.abort()
      verifying.current?.abort()
    },
    [],
  )
  function stopVerification() {
    verifying.current?.abort()
    verifying.current = null
    setVerified(undefined)
  }
  async function accept(list: File[]) {
    if (ab.current) return
    // A newer choice wins and stops any outstanding CRC reads.
    stopVerification()
    setError('')
    if (list.some((f) => /\.docx$/i.test(f.name))) {
      if (openWord && list.length === 1) openWord(list[0])
      else
        setError(
          tr(
            '先打开原工程，再单独导入一份 WordCut 文档。',
            'Open the original project, then import one WordCut document by itself.',
          ),
        )
      return
    }
    const packed = list.find(isPackage)
    if (packed) {
      const controller = (verifying.current = new AbortController())
      const { signal } = controller
      setVerified(0)
      try {
        list = await unpackProject(packed, signal, (fraction) => {
          if (!signal.aborted) setVerified(Math.floor(fraction * 100))
        })
        if (signal.aborted) return
      } catch (e) {
        if (!signal.aborted) setError(message(e))
        return
      } finally {
        if (verifying.current === controller) {
          verifying.current = null
          setVerified(undefined)
        }
      }
    }
    const audio = list.filter((f) => !isScript(f)),
      docs = list.filter(isScript)
    if (audio.length || packed) setRecordings(audio)
    if (docs.length) {
      setScripts(docs)
      setMode('json')
    }
  }
  // A package that was dropped on the page before this dialog opened.
  const dropped = useRef(files.some(isPackage) ? files : undefined)
  useEffect(() => {
    const list = dropped.current
    dropped.current = undefined
    if (list) void accept(list)
  })
  function cancel() {
    ab.current?.abort()
    ab.current = null
    setStatus('')
  }
  async function start(demo?: Language, trial = false) {
    if (ab.current) return
    stopVerification()
    const controller = (ab.current = new AbortController()),
      signal = controller.signal
    let track: Track | undefined
    let extras: Track[] = []
    const existing = current?.assets ?? (current ? [current] : [])
    let used = false
    const progress = (s: string) => {
      if (!signal.aborted) setStatus(s)
    }
    const warnings: string[] = []
    const pendingCheckpoints: PendingCheckpoints = []
    function commit(p: Project) {
      signal.throwIfAborted()
      used = true
      load(p, warnings.join(' '))
      void clearCheckpoints(pendingCheckpoints)
    }
    try {
      setError('')
      progress(tr('正在读取媒体…', 'Reading media…'))
      if (demo) {
        const proj = await loadDemo(demo, signal)
        track = proj.track
        commit(proj)
        return
      }
      const { makeTrack, transcriptionAudio } = await import('./media')
      signal.throwIfAborted()
      if (mode === 'gemini' && recordings.length > 1)
        throw new Error(
          tr(
            '云端转写每次选择一份素材，多素材请用本地转写。',
            'Choose one file for cloud transcription or use local mode for multiple recordings.',
          ),
        )
      if ((mode === 'device' && recordings.length > 1) || (mode === 'json' && scripts.length > 1)) {
        const batch = groupImports(mode === 'device' ? recordings : recordings.concat(scripts))
        // Two downloads of one file at the same time can both fail in Chrome.
        if (mode === 'device') await early.wait(progress, signal)
        const result = await readGroups(
          batch,
          0,
          signal,
          progress,
          mode === 'device' ? { language: spoken, model, device, pendingCheckpoints } : undefined,
        )
        warnings.push(...result.warnings)
        track = result.sources[0]
        extras = result.sources.slice(1)
        const combined = join(result.clips)
        commit({
          track,
          extras,
          tokens: combined.tokens,
          history: { ...initial(combined.tokens), sequence: combined.sequence },
          unsaved: true,
          previewRough: mode === 'device' && rough,
        })
        return
      }
      if (mode === 'json' && data) {
        const captions = isCaptionFile(data)
        const raw = await data.text()
        const doc = captions ? undefined : JSON.parse(raw)
        // A sidecar for the current arrangement uses the edited clock.
        // Keep original buffers and source spans, not a nested virtual track.
        const sidecar = captions || Array.isArray(doc)
        if (doc?.format === 'wordcut-emergency-backup') {
          if (!recordings.length)
            throw new Error(
              tr(
                '这是未完成校验的紧急备份。请同时选择原始音频或视频文件以校验并重连。',
                'This is an unverified emergency backup. Select the matching original audio or video file to verify and relink.',
              ),
            )
          progress(tr('正在校验原片并重连紧急备份…', 'Verifying original media and relinking emergency backup…'))
          const relinked = await relinkEmergencyBackup(doc, recordings, {
            signal,
            onProgress: progress,
            decode: (file, hash, sig, onStatus) => makeTrack(file, false, sig, onStatus, hash),
          })
          track = relinked.track
          extras = relinked.extras ?? []
          commit(relinked)
          return
        }
        let timeline: Track | undefined
        if (!media && sidecar && current?.sequence && currentPlan) {
          const spans = splitPlan(current.sequence, currentPlan).map(({ asset, start, end }) => ({
            asset,
            start,
            end,
          }))
          if (!spans.length)
            throw new Error(
              tr('请先恢复要配字幕的片段。', 'Restore some media before importing a transcript.'),
            )
          track = existing[0]
          extras = existing.slice(1)
          timeline = renderTrack(existing, spans)
        } else if (doc?.format === 'wordcut-edl' && doc.version === 5) {
          progress(tr('正在按内容匹配原片…', 'Matching original media…'))
          const linked = await resolveAssets(doc.assets, recordings, existing, signal)
          track = linked[0]
          extras = linked.slice(1)
        } else if (recordings.length > 1) {
          throw new Error(
            tr(
              '请为每份素材选择同名文稿，或改用本地转写。',
              'Match each recording with its own script or use local transcription.',
            ),
          )
        } else if (media) track = await makeTrack(media, false, signal, progress)
        else if (current && (sidecar || doc?.audio?.sha256 === current.hash)) track = existing[0]
        else if (['demo.mp3', 'demo-en.mp3'].includes(doc?.audio?.name))
          track = (await loadDemo(doc.audio.name === 'demo-en.mp3' ? 'en' : 'zh', signal)).track
        if (!track)
          throw new Error(
            tr(
              '请同时选择匹配的原始音频或视频。',
              'Choose the matching source audio or video along with this project.',
            ),
          )
        const source = timeline ?? track
        const opened = openDocument(captions ? parseCaptions(raw, source.duration) : doc, source, extras)
        const tokens = sidecar ? await inspectGaps(opened.tokens, source.buffer, signal) : opened.tokens
        if (timeline?.sequence) {
          opened.sequence = timeline.sequence
          validateArrangement(
            { tokens, sequence: timeline.sequence },
            existing.map((t) => t.duration),
          )
        }
        if (captions)
          warnings.push(
            tr(
              '已按字幕整句导入，可选中一句重新转写以获得词级时间。',
              'Imported whole cues. Retranscribe a cue for word-level timing.',
            ),
          )
        commit({
          track: {
            ...track,
            title: opened.title,
            partial: opened.partial,
            duration: opened.assetDurations?.[0] ?? track.duration,
          },
          ...(opened.sequence
            ? {
                extras: extras.map((source, i) => ({
                  ...source,
                  duration: opened.assetDurations?.[i + 1] ?? source.duration,
                })),
                history: {
                  ...initial(tokens),
                  sequence: opened.sequence,
                  ...(opened.versions?.length ? { versions: opened.versions } : {}),
                },
              }
            : opened.versions?.length
              ? {
                  history: { ...initial(tokens), versions: opened.versions },
                }
              : {}),
          tokens,
          unsaved: true,
        })
      } else if (media && mode === 'device') {
        track = await makeTrack(media, false, signal, progress, undefined, trial)
        const seconds = trial && track.duration > 60 ? 60 : undefined
        signal.throwIfAborted()
        await early.wait(progress, signal)
        const raw = await transcribeLocal(track.buffer, {
          signal,
          device,
          language: spoken,
          model,
          mediaHash: track.pendingHash ?? track.hash,
          pendingCheckpoints,
          maxSeconds: seconds,
          onProgress: progress,
        })
        const words = await recognitionText(raw, spoken, (message) => warnings.push(message))
        if (seconds) track.partial = { seconds, language: spoken, model }
        const tokens = seconds
          ? partialTokens(words, track.duration, seconds)
          : tokenize(words, track.duration)
        commit({
          track,
          tokens: await inspectGaps(tokens, track.buffer, signal),
          unsaved: true,
          previewRough: rough,
        })
      } else if (media && key.trim() && mode === 'gemini') {
        storeKey(key)
        track = await makeTrack(media, false, signal, progress)
        const file = await transcriptionAudio(track, signal, progress)
        signal.throwIfAborted()
        const { transcribe } = await import('./gemini')
        const words = await transcribe(file, key, progress, signal, track.duration, (s) => warnings.push(s))
        commit({
          track,
          tokens: await inspectGaps(tokenize(words, track.duration), track.buffer, signal),
          unsaved: true,
          previewRough: rough,
        })
      }
    } catch (e) {
      if (!signal.aborted) setError([message(e), ...warnings].join(' '))
      // A cancelled upload may still be on Google's servers.
      else if (mode === 'gemini' && warnings.length && !ab.current) setError(warnings.join(' '))
    } finally {
      if (!used) {
        controller.abort()
        for (const candidate of new Set([track, ...extras]))
          if (candidate && !existing.includes(candidate)) candidate.buffer.dispose?.()
      }
      if (ab.current === controller) {
        ab.current = null
        setStatus('')
      }
    }
  }
  return (
    <Modal
      className="import-dialog"
      title={tr('导入音频或视频', 'Import media')}
      close={() => {
        cancel()
        close()
      }}
    >
      <div className="tabs">
        {(['device', 'gemini', 'json'] as const).map((option) => (
          <button
            key={option}
            disabled={!!status}
            aria-pressed={mode === option}
            onClick={() => {
              setError('')
              setMode(option)
            }}
          >
            {option === 'device' ? (
              <>
                <Laptop size={15} />
                {tr('本地转写', 'On device')}
              </>
            ) : option === 'gemini' ? (
              'Gemini'
            ) : (
              tr('项目 / JSON', 'Project / JSON')
            )}
          </button>
        ))}
      </div>
      {openWord && !status && (
        <button type="button" className="word-entry link" onClick={() => openWord()}>
          {tr('导入改过的 Word 文档', 'Edited Word document')}
        </button>
      )}
      <div
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          void accept([...e.dataTransfer.files])
        }}
        onDragLeave={() => setOver(false)}
      >
        <button
          className={'drop' + (over ? ' over' : '')}
          disabled={!!status}
          onClick={() => sound.current?.click()}
        >
          {media ? <Music2 size={25} /> : <Upload size={25} />}
          <strong>
            {recordings.length > 1
              ? tr(recordings.length + ' 份素材', recordings.length + ' recordings')
              : media
                ? media.name
                : tr('拖入文件，或点击选择', 'Drop a file or click to browse')}
          </strong>
          <small>
            {media
              ? (media.size / 1048576).toFixed(2) + ' MB · ' + tr('更换文件', 'Change file')
              : 'MP4 · MOV · MP3 · WAV · M4A · FLAC'}
          </small>
        </button>
        <input
          hidden
          type="file"
          accept="audio/*,video/mp4,video/quicktime,.mp4,.mov,.wav,.m4a,.flac,.mp3,.ogg,.aac,.webm,.opus,.zip,.docx"
          multiple
          ref={sound}
          onChange={(e) => {
            void accept([...(e.target.files || [])])
            e.target.value = ''
          }}
        />
        <input
          hidden
          type="file"
          accept=".json,application/json,.srt,.vtt,text/vtt,application/x-subrip,.zip"
          multiple
          ref={json}
          onChange={(e) => {
            void accept([...(e.target.files || [])])
            e.target.value = ''
          }}
        />
        {checking && (
          <p className="video-estimate">{tr('正在检查视频导出能力…', 'Checking video export…')}</p>
        )}
        {failed && (
          <p className="video-estimate">
            {tr(
              '暂时无法预估成片大小，导出时将再次检查。',
              'File size estimate unavailable. Export will check again.',
            )}
          </p>
        )}
        {mediaNote(check) && <p className="video-estimate caution">{mediaNote(check)}</p>}
        {estimate && (
          <p className={'video-estimate' + (estimate.message ? ' caution' : '')}>
            {check &&
              check.seconds > 0 &&
              tr(
                '原时长按默认尺寸导出约 ' + Math.ceil(estimate.rows[0].mb) + ' MB。',
                'At full length, about ' + Math.ceil(estimate.rows[0].mb) + ' MB at default size. ',
              )}
            {estimate.message ||
              (diskAvailable()
                ? tr('大文件可直接保存到磁盘。', 'Large files can save directly to disk.')
                : tr('内存下载上限 400 MB。', '400 MB download limit.'))}
          </p>
        )}
        {mode === 'device' ? (
          <>
            <div className="local-engine">
              <div>
                <label>
                  {tr('模型', 'Model')}
                  <select
                    value={model}
                    aria-label={tr('本地模型', 'Local model')}
                    disabled={!!status}
                    onChange={(e) => setModel(e.target.value as LocalModel)}
                  >
                    {availableModels.map((id) => (
                      <option key={id} value={id}>
                        {
                          {
                            tiny: tr('Whisper Tiny · 下载最小', 'Whisper Tiny · Smallest download'),
                            base: tr('Whisper Base · 多语言', 'Whisper Base · Many languages'),
                            sense: tr('SenseVoice · 中文最准', 'SenseVoice · Best for Chinese'),
                          }[id]
                        }
                      </option>
                    ))}
                  </select>
                </label>
                <span>{cached === model ? tr('已缓存', 'Cached') : tr('免密钥', 'No key')}</span>
              </div>
              <label>
                {tr('录音语言', 'Speech')}
                <select
                  disabled={!!status}
                  value={spoken}
                  onChange={(e) => setSpoken(e.target.value as typeof spoken)}
                >
                  <option value="auto">{tr('自动识别', 'Auto-detect')}</option>
                  <option value="zh">{tr('中文 · 简体', 'Chinese · Simplified')}</option>
                  <option value="en">{tr('英语', 'English')}</option>
                </select>
              </label>
              <label>
                {tr('运行模式', 'Processing mode')}
                <select
                  aria-label={tr('运行模式', 'Processing mode')}
                  value={device}
                  disabled={!!status}
                  onChange={(e) => {
                    const value = e.target.value as DeviceChoice
                    setDevice(value)
                    rememberDevice(value)
                  }}
                >
                  <option value="cpu">{tr('CPU 兼容 · 推荐', 'CPU compatibility · Recommended')}</option>
                  <option value="auto">
                    {tr('尝试 WebGPU · 失败转 CPU', 'Try WebGPU · CPU fallback')}
                  </option>
                </select>
              </label>
            </div>
            <p className="privacy">
              <LockKeyhole size={16} />
              <span>
                {tr('素材不上传。', 'Media stays local. ')}
                {cached === model || early.done
                  ? tr(`${modelName(model)} 已缓存。`, `${modelName(model)} is cached. `)
                  : tr(
                      `首次加载 ${modelName(model)} 约 ${modelMB(model)} MB，将尽量缓存。`,
                      `${modelName(model)} downloads about ${modelMB(model)} MB on first use and caches when possible. `,
                    )}
                {model === 'sense'
                  ? tr(
                      '适合普通话、粤语、英语、日语和韩语，其他语言请用 Whisper。请复核人名和专业词。',
                      'For Mandarin, Cantonese, English, Japanese and Korean. Use Whisper for others. Check names and technical terms. ',
                    )
                  : tr(
                      '中文录音建议用 SenseVoice。请复核人名和专业词。',
                      'SenseVoice is more accurate for Chinese. Check names and technical terms. ',
                    )}
                {tr('逐词时间为估计值。', 'Word timings are approximate.')}{' '}
                {model === 'sense' && (
                  <>
                    {tr('SenseVoice 来自阿里巴巴 FunASR，', 'SenseVoice is by FunASR, Alibaba Group. ')}
                    <a
                      className="link"
                      href="./licenses/FunASR-model-license.txt"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {tr('查看模型许可', 'Model license')}
                    </a>
                    {tr('。', '. ')}
                  </>
                )}
                <button
                  className="link subtitle-link"
                  disabled={!!status}
                  onClick={() => json.current?.click()}
                >
                  {tr('已有字幕？选择 SRT / VTT', 'Have subtitles? Choose SRT / VTT')}
                </button>
              </span>
            </p>
          </>
        ) : mode === 'json' ? (
          <>
            <button className="choose" disabled={!!status} onClick={() => json.current?.click()}>
              <FileJson size={19} />
              {data
                ? data.name
                : tr(
                    '选择项目、工程包、逐词 JSON 或字幕',
                    'Choose a project, package, timed JSON or SRT / VTT',
                  )}
              <ChevronRight size={16} />
            </button>
            <p className="privacy">
              {tr(
                '只在本机读取。选择原片和对应文稿，或使用当前录音。SRT / VTT 按整句剪辑，逐词 JSON 使用秒级 text、start 和 end 字段。',
                'Everything stays local. Use original media or the current recording. SRT / VTT edits whole cues. Timed JSON uses text, start and end in seconds.',
              )}
            </p>
            {!media && current?.sequence && !scriptMeta?.emergency && (
              <p className="privacy">
                {tr(
                  '只导入字幕或逐词 JSON 时，会按当前剪辑后的时间轴新建工程，保留剪辑顺序和原始素材。',
                  'Importing only captions or timed words creates a project on the edited timeline, keeping the original media and clip order.',
                )}
              </p>
            )}
            {scriptMeta?.emergency && (
              <p className="warning" role="status">
                {tr(
                  '这是未完成校验的紧急备份。请同时选择原始媒体文件（',
                  'Unverified emergency backup. Choose the matching original media file (',
                ) +
                  scriptMeta.emergency
                    .map((m) => `${m.name} · ${(m.size / 1048576).toFixed(2)} MB`)
                    .join(' · ') +
                  tr(
                    '），校验大小、时长和 SHA-256 后才能恢复剪辑。',
                    ') to verify size, duration and SHA-256 before restoring.',
                  )}
              </p>
            )}
            {scriptMeta?.portableVersions ? (
              <p className="privacy" role="status">
                {versionScopeNote(scriptMeta.portableVersions, 0)}
              </p>
            ) : null}
          </>
        ) : (
          <>
            <KeyInput value={key} change={setKey} />
            <p className="privacy">
              <LockKeyhole size={16} />
              {tr(
                '新密钥默认只在当前标签页使用。确认转写后，音轨直传 Google，视频画面留在本地。可能计费，免费层数据可能用于改进产品。结束后会请求删除远端文件。',
                'New keys stay in this tab by default. Transcription sends the audio track to Google. Video frames stay local. Charges may apply and free-tier data may be used to improve products. WordCut requests file deletion afterwards.',
              )}
            </p>
          </>
        )}
      </div>
      {mode !== 'json' && (
        <label className="auto-rough">
          <input
            type="checkbox"
            checked={rough}
            disabled={!!status}
            onChange={(e) => setRough(e.target.checked)}
          />
          {tr('转写后预览智能粗剪', 'Preview rough cut after transcription')}
          <Sparkles size={15} />
        </label>
      )}
      <p className="local-save">
        {tr(
          '剪辑自动存入浏览器草稿箱。空间不足时需重选原片，请保留原文件。',
          'Edits save to this browser. Keep your originals in case storage is limited.',
        )}
        {mode === 'device' &&
          tr(
            ' 长转写中断后，用相同模型和语言重新导入原片可接续。',
            ' Reimport the same file with matching language and model to resume a long job.',
          )}
      </p>
      {mode === 'device' && <BatchNotice count={recordings.length} />}
      {hasEdits && (
        <p className="warning">
          {tr(
            '当前剪辑尚未保存，打开新项目之前请先导出 JSON。',
            'Unsaved edits may be lost. Export your current project as JSON before switching.',
          )}
        </p>
      )}
      {verified !== undefined && (
        <p className="early-download">
          <span role="status">
            {tr('正在校验工程包', 'Verifying project package')} · {verified}%
          </span>
          <button className="link" onClick={stopVerification}>
            {tr('停止校验', 'Stop verification')}
          </button>
        </p>
      )}
      {early.text && !status && (
        <p className="early-download">
          <LoaderCircle className="spin" size={15} />
          <span>
            {tr('正在提前下载识别模型：', 'Downloading the speech model in advance: ')}
            {early.text}
          </span>
          <button className="link" onClick={early.stop}>
            {tr('停止下载', 'Stop download')}
          </button>
        </p>
      )}
      <ErrorNote error={error} />
      {!status && !media && (
        <p className="local-save">
          {tr(
            '第一次用？先用内置示例练习剪辑，无需下载模型。',
            'New here? Practice editing with a built-in demo. No model download needed.',
          )}
        </p>
      )}
      {status ? (
        <div className="actions progress" role="status">
          <LoaderCircle className="spin" size={19} />
          {status}
          <button className="btn" onClick={cancel}>
            {tr('取消', 'Cancel')}
          </button>
        </div>
      ) : (
        <div className="actions import-actions">
          <div className="demo-links">
            <Headphones size={16} />
            <button className="link" onClick={() => start('zh')}>
              {tr('中文示例', '中文')}
            </button>
            <button className="link" onClick={() => start('en')}>
              {tr('英文示例', 'EN demo')}
            </button>
          </div>
          {mode === 'device' && recordings.length <= 1 && (
            <button
              className="btn"
              disabled={!media}
              onClick={() => start(undefined, true)}
              title={tr(
                '只转写前 60 秒，可以稍后继续。短素材会完整转写。',
                'Transcribe the first minute and continue later. Shorter files are transcribed in full.',
              )}
            >
              <Timer size={15} />
              {tr('试剪前 60 秒', 'Try 60 s')}
            </button>
          )}
          <button
            className="btn primary"
            disabled={
              mode === 'json'
                ? !data || (!!scriptMeta?.emergency && recordings.length < scriptMeta.emergency.length)
                : !media || (mode === 'gemini' && !key.trim())
            }
            onClick={() => start()}
          >
            {mode === 'json'
              ? scriptMeta?.emergency
                ? tr('校验原片并恢复', 'Verify original & restore')
                : tr('打开项目', 'Open project')
              : mode === 'device'
                ? tr('本地转写', 'Transcribe locally')
                : tr('上传并转写', 'Upload & transcribe')}
          </button>
        </div>
      )}
    </Modal>
  )
}
