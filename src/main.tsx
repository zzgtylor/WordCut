import {
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import { createRoot } from 'react-dom/client'
import { Upload, X, LoaderCircle, CircleAlert, LockKeyhole } from 'lucide-react'
import { defaultPauses, planPauseEdit, type DeleteEdit } from './autoPause'
import { hideWords, quietPassages } from './backgroundVoices'
import { wholeOverview } from './source'
import { type Impact } from './SelectionDialog'
import { rematch } from './matches'
import { clipMove, replaceText, fineTiming, selectionIssue, wordUnits, type Part } from './textTiming'
import { EditBar, type ClipOperation } from './EditBar'
import {
  capture,
  fromTrack,
  place,
  removeSelection,
  renderTrack,
  sequenceLength,
  validateArrangement,
} from './sequence'
import { doubtful, nextDoubt } from './doubt'
import { textOf } from './terms'
import { sourceAt, editedAt, type Arrangement, type Token } from './edl'
import { resolveNleKeyAction } from './nleShortcuts'
import { Transcript, bounds, span, type Sel } from './Transcript'
import { selectedText, copySelection, copied, noCopy } from './cleanCopy'
import { VideoPreview } from './VideoPreview'
import { activePreviewPlan, inDeletedCut, syncedSourceAfterCut } from './videoSync'
import { SaveGuard, initialSwitchGuard, stepSwitchGuard, type SwitchGuardAction } from './SaveGuard'
import { Timeline } from './Timeline'
import { Tools } from './Tools'
import { type RoughOptions } from './RoughDialog'

import { localRetakes } from './rough'
import { defaultFillers, initial, edit, buildPlan, lastBefore, needsGapReview, fmt } from './edl'
import {
  KeyDialog,
  Help,
  Rename,
  ImportDialog,
  readKey,
  loadDemo,
  safeName,
  saveAs,
  type Project,
  type DialogName,
} from './Dialogs'
import { usePlayer } from './player'
import './style.css'
import './v2.css'
import './rough.css'
import './onDevice.css'
import './studio.css'
import './document.css'
// SaveGuard and the warning bar can appear before the drafts dialog is loaded.
import './drafts.css'
import './workspace.css'
import './workbench.css'
import { Logo, StudioHeader, StudioRail } from './StudioRail'
import { DialogHost } from './DialogHost'
import { markers, nearestCut } from './studio'
import { cloudEnabled, useCloud } from './useCloud'
import { watchInstall } from './installation'
import { tr, language, setLanguage, type Language } from './i18n'
import { ExportFeedback } from './ExportFeedback'
import { Modal } from './Modal'
import { demoTools } from './demoTools'
import type { Suggestion } from './ai'
import { canStageAudio, cleanAudioFiles } from './audioDownload'
import { releaseOnExit } from './source'
import { latestDraft, NeedsOriginal } from './drafts'
import { useDrafts } from './useDrafts'
import {
  emergencyBackupData,
  fingerprintEmergencyBackup,
  fingerprint,
  partitionPortableVersions,
  versionScopeNote,
  type Track,
} from './project'
const WordDialog = lazy(() => import('./WordDialog').then((m) => ({ default: m.WordDialog })))
const HighlightsDialog = lazy(() =>
  import('./HighlightsDialog').then((m) => ({ default: m.HighlightsDialog })),
)
const SpeakerDialog = lazy(() => import('./SpeakerDialog').then((m) => ({ default: m.SpeakerDialog })))
const BackgroundDialog = lazy(() =>
  import('./BackgroundDialog').then((m) => ({ default: m.BackgroundDialog })),
)
const TermsDialog = lazy(() => import('./TermsDialog').then((m) => ({ default: m.TermsDialog })))
const WaveDialog = lazy(() => import('./WaveDialog').then((m) => ({ default: m.WaveDialog })))
const CutReviewDialog = lazy(() =>
  import('./CutReviewDialog').then((m) => ({ default: m.CutReviewDialog })),
)
const SelectionDialog = lazy(() =>
  import('./SelectionDialog').then((m) => ({ default: m.SelectionDialog })),
)
const TimingDialog = lazy(() => import('./TimingDialog').then((m) => ({ default: m.TimingDialog })))
const TrimDialog = lazy(() => import('./TrimDialog').then((m) => ({ default: m.TrimDialog })))
const RepairDialog = lazy(() => import('./RepairDialog').then((m) => ({ default: m.RepairDialog })))
const ArrangeDialog = lazy(() => import('./ArrangeDialog').then((m) => ({ default: m.ArrangeDialog })))
const AppendDialog = lazy(() => import('./AppendDialog').then((m) => ({ default: m.AppendDialog })))
const RoughDialog = lazy(() => import('./RoughDialog').then((m) => ({ default: m.RoughDialog })))
const ContinueDialog = lazy(() => import('./ContinueDialog').then((m) => ({ default: m.ContinueDialog })))
const ExportDialog = lazy(() => import('./ExportDialog').then((m) => ({ default: m.ExportDialog })))
const AiDialog = lazy(() => import('./AiDialog').then((m) => ({ default: m.AiDialog })))
const DraftDialog = lazy(() => import('./DraftDialog').then((m) => ({ default: m.DraftDialog })))
const Chapters = lazy(() => import('./StudioActions').then((m) => ({ default: m.Chapters })))
const Versions = lazy(() => import('./StudioActions').then((m) => ({ default: m.Versions })))
const Commands = lazy(() => import('./StudioActions').then((m) => ({ default: m.Commands })))
const InstallDialog = lazy(() => import('./InstallDialog').then((m) => ({ default: m.InstallDialog })))
const CloudJob = cloudEnabled
  ? lazy(() => import('./CloudDialog').then((m) => ({ default: m.CloudJob })))
  : () => null
const CloudSettings = cloudEnabled
  ? lazy(() => import('./CloudDialog').then((m) => ({ default: m.CloudSettings })))
  : () => null
const VaultDialog = cloudEnabled
  ? lazy(() => import('./VaultDialog').then((m) => ({ default: m.VaultDialog })))
  : () => null
watchInstall()
setLanguage(language(), false)

function useStableCallback<Args extends unknown[], Result>(callback: (...args: Args) => Result) {
  const latest = useRef(callback)
  useLayoutEffect(() => {
    latest.current = callback
  })
  return useCallback((...args: Args) => latest.current(...args), [])
}

function Editor({
  project,
  load,
  retain,
  notice,
}: {
  project: Project
  retain: (assets: Track[]) => void
  load: (p: Project, s?: string) => void
  notice: string
}) {
  const [base, setTrack] = useState(project.track)
  const [extras, setExtras] = useState<Track[]>(project.extras ?? [])
  const [clipboard, setClipboard] = useState<Arrangement | null>(null)
  const [history, dispatch] = useReducer(edit, project, (p) => p.history ?? initial(p.tokens))
  const assets = useMemo(() => [base, ...extras], [base, extras])
  const track = useMemo(() => renderTrack(assets, history.sequence), [assets, history.sequence])
  const doc = useMemo<Arrangement>(
    () =>
      history.sequence
        ? { tokens: history.tokens, sequence: history.sequence }
        : fromTrack(history.tokens, base.duration),
    [history.tokens, history.sequence, base.duration],
  )
  const locked = !!base.pendingHash || !!base.partial
  const [locale, setLocale] = useState(language)
  const [speaker, setSpeaker] = useState('')
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [roughOptions, setRoughOptions] = useState<RoughOptions | undefined>(() =>
    project.previewRough ? { threshold: 0.8, keep: 0.3, fillers: [...defaultFillers] } : undefined,
  )
  function startRough(options: RoughOptions) {
    setHighlights(null)
    setToast('')
    setRoughOptions(options)
    open('rough')
  }
  const [notes, setNotes] = useState<string | null>(null)
  const [replaceSignal, setReplaceSignal] = useState(0)
  const [jump, setJump] = useState<{ idx: number; focus?: true } | null>(null)
  const lastDoubt = useRef(-1)
  const { tokens } = history
  const [sel, setSel] = useState<Sel | null>(null)
  const [show, setShow] = useState(true)
  const [original, setOriginal] = useState(false)
  const narrow = useMemo(() => window.matchMedia('(max-width: 900px)'), [])
  const [mobile, setMobile] = useState(narrow.matches)
  useLayoutEffect(() => {
    const resize = () => setMobile(narrow.matches)
    resize()
    narrow.addEventListener('change', resize)
    return () => narrow.removeEventListener('change', resize)
  }, [narrow])
  const [mobileTools, setMobileTools] = useState(false)
  const [toast, setToast] = useState(notice)
  const tail = tokens.at(-1)?.kind === 'pause' && tokens.at(-1)?.protected ? tokens.at(-1) : undefined
  const [modal, setModal] = useState<DialogName | null>(
    tail && !track.partial ? 'tail' : project.previewRough ? 'rough' : null,
  )
  const [drop, setDrop] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [dirty, setDirty] = useState(!!project.unsaved)
  const cloud = useCloud()
  const [destination, setDestination] = useState<'checking' | 'cloud' | 'device'>('device')
  const remote = destination === 'cloud'
  useEffect(() => {
    // Resolve once per action. A delayed session response must never replace
    // a device dialog the user already chose or a file they have selected.
    if (destination === 'checking' && cloud.state !== 'checking')
      setDestination(cloud.state === 'connected' ? 'cloud' : 'device')
  }, [cloud.state, destination])
  // Only remember an explicit layout choice. Opening a cloud project should
  // leave room for text and video even on a small laptop.
  const [panel, setPanel] = useState<boolean | null>(() => {
    try {
      const setting = localStorage.getItem('wordcut:quick-edits')
      return setting === 'open' ? true : setting === 'closed' ? false : null
    } catch {
      return null
    }
  })
  const showPanel = panel ?? (cloud.state !== 'checking' && cloud.state !== 'connected')
  function togglePanel() {
    setPanel(!showPanel)
    setHighlights(null)
    try {
      localStorage.setItem('wordcut:quick-edits', showPanel ? 'closed' : 'open')
    } catch {
      // Layout controls must still work in private sessions.
    }
  }
  const [hashError, setHashError] = useState('')
  const [switchGuard, setSwitchGuard] = useState(initialSwitchGuard)
  const saved = useDrafts(track, history, project.draftId, dirty)
  const seenEdit = useRef({ history, title: track.title })
  useEffect(() => {
    if (seenEdit.current.history === history && seenEdit.current.title === track.title) return
    seenEdit.current = { history, title: track.title }
    setSwitchGuard((current) => stepSwitchGuard(current, { type: 'edit-made' }).state)
  }, [history, track.title])
  useEffect(() => {
    const promise = track.pendingHash
    if (!promise) return
    let active = true
    void promise.then(
      (hash) => {
        if (active)
          setTrack((current) =>
            current.pendingHash === promise ? { ...current, hash, pendingHash: undefined } : current,
          )
      },
      () => {
        if (active)
          setHashError(
            tr(
              '原片校验未完成，可重试校验，或先导出紧急备份并保留原片。',
              'File verification failed. Retry verification, or export an emergency edits backup and keep the original file.',
            ),
          )
      },
    )
    return () => {
      active = false
    }
  }, [track.pendingHash])
  const drafts = track.pendingHash
    ? { id: saved.id, status: hashError ? 'error' : 'saving', error: hashError }
    : saved
  function retrySave() {
    if (!track.pendingHash) return saved.retry()
    setHashError('')
    const pendingHash = fingerprint(track.file)
    void pendingHash.catch(() => {})
    setTrack((current) => ({ ...current, pendingHash }))
  }
  function updateDestination(dialog: 'import' | 'export', device = false) {
    const eligible = !device && cloudEnabled && (dialog === 'import' || !locked)
    setDestination(
      !eligible
        ? 'device'
        : cloud.state === 'checking'
          ? 'checking'
          : cloud.state === 'connected'
            ? 'cloud'
            : 'device',
    )
  }
  function dispatchGuard(action: SwitchGuardAction) {
    const step = stepSwitchGuard(switchGuard, action)
    setSwitchGuard(step.state)
    if (step.modal !== undefined) {
      if (step.modal === 'import' || step.modal === 'export')
        updateDestination(step.modal, !!step.device)
      setModal(step.modal)
    }
  }
  function openBackup() {
    p.pause()
    setMobileTools(false)
    dispatchGuard({ type: 'start-backup' })
  }
  const emergencyTask = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => emergencyTask.current?.abort(), [history, switchGuard, track.file])

  async function saveEmergencyBackup() {
    if (emergencyTask.current) return
    const task = (emergencyTask.current = new AbortController())
    try {
      let verified = true
      const raw = await fingerprintEmergencyBackup(track, history, task.signal).catch(() => {
        verified = false
        return emergencyBackupData(track, history)
      })
      if (task.signal.aborted) return
      saveAs(
        new Blob([raw], { type: 'application/json' }),
        safeName(track.title) + '.emergency.wordcut.json',
      )
      if (!verified) {
        notify(tr(
          '已保存剪辑记录，但无法读取原片指纹，备份不能自动重连。请保留原片并重试校验。',
          'Edits saved without a source fingerprint. Automatic relinking is unavailable. Keep the original and retry verification.',
        ))
        return
      }
      dispatchGuard({ type: 'finish-backup' })
      notify(
        tr(
          '已导出紧急备份，请保留原始媒体文件；恢复时需同时选择原片完成校验与重连。',
          'Emergency edits backup saved. Keep the original media file to verify and relink when restoring.',
        ),
      )
    } catch (e) {
      notify(e instanceof Error ? e.message : tr('无法导出紧急备份。', 'Could not create emergency backup.'))
    } finally {
      emergencyTask.current = null
    }
  }
  const pending = (dirty || !track.demo || !!project.draftId) && drafts.status !== 'saved'
  const saving = pending && drafts.status === 'saving'
  const [slowSave, setSlowSave] = useState(false)
  useEffect(() => {
    if (!saving) {
      setSlowSave(false)
      return
    }
    // A delayed IndexedDB transaction can still complete. Offer a backup
    // without cancelling the write or asserting that it succeeded or failed.
    const timer = window.setTimeout(() => setSlowSave(true), 30000)
    return () => window.clearTimeout(timer)
  }, [saving])
  useEffect(() => {
    if (!pending && switchGuard.switchTo && !switchGuard.backup) {
      dispatchGuard({ type: 'saved-automatically' })
    }
  }, [pending, switchGuard.switchTo, switchGuard.backup])
  const [highlights, setHighlights] = useState<Set<number> | null>(null)
  const [hasKey, setHasKey] = useState(() => !!readKey())
  const timer = useRef<number | undefined>(undefined)
  const [postExport, setPostExport] = useState(false)
  function notify(s: string) {
    showNotice(s, false)
  }
  function showNotice(s: string, afterExport: boolean) {
    setPostExport(afterExport)
    window.clearTimeout(timer.current)
    setToast(s)
    timer.current = window.setTimeout(() => setToast(''), afterExport ? 15500 : s.length > 30 ? 7500 : 2600)
  }
  useEffect(() => {
    if (notice) notify(notice)
    return () => clearTimeout(timer.current)
  }, [])
  useEffect(() => {
    if (!pending) return
    const prevent = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', prevent)
    return () => window.removeEventListener('beforeunload', prevent)
  }, [pending])
  const edited = useMemo(() => buildPlan(tokens, track.duration), [tokens, track.duration])
  // The volume of a long recording is read in the background, but not during an export.
  const chapterItems = useMemo(
    () => markers(tokens, edited).map((m) => ({ ...m, source: tokens[m.index]?.start ?? 0 })),
    [tokens, edited],
  )
  const chapters = useMemo(() => chapterItems.map((m) => m.source), [chapterItems])
  const [heard, setHeard] = useState<typeof track.buffer>()
  const exporting = modal === 'export'
  useEffect(() => {
    if (exporting) return
    const controller = new AbortController()
    wholeOverview(track.buffer, controller.signal).then(
      () => setHeard(track.buffer),
      () => {},
    )
    return () => controller.abort()
  }, [track.buffer, exporting])
  const quiet = useMemo(
    () => (locked || heard !== track.buffer ? 0 : quietPassages(doc, track.buffer.peaks).length),
    [locked, heard, track.buffer, doc],
  )
  const preset = useMemo(
    () => demoTools(track, tokens, edited, hasKey),
    [track, tokens, edited, hasKey, locale],
  )
  const uncut = useMemo(
    () => buildPlan(project.tokens, track.duration, true),
    [project.tokens, track.duration],
  )
  const p = usePlayer(track.buffer, original ? uncut : edited, notify)
  const current = Math.max(
    0,
    lastBefore(tokens, (t) => t.start <= p.source),
  )
  const [a, b] = sel ? bounds(sel) : [-1, -1]
  const [impact, setImpact] = useState<Impact & { planned?: DeleteEdit }>()
  const [autoPause, setAutoPause] = useState(true)
  const [pauses, setPauses] = useState(defaultPauses)
  const [checking, setChecking] = useState<AbortController>()
  useLayoutEffect(() => () => checking?.abort(), [checking, doc, track.buffer])
  const [alignment, setAlignment] = useState<{ first: number; last: number; parts: Part[] }>()
  const canEditText = useMemo(() => !locked && a >= 0 && !selectionIssue(doc, a, b), [doc, a, b, locked])
  const canAlign = useMemo(
    () =>
      canEditText && (a !== b || (tokens[a].text.length <= 1200 && wordUnits(tokens[a].text).length > 1)),
    [tokens, canEditText, a, b],
  )
  function align(first: number, last: number) {
    try {
      const parts = fineTiming(doc, first, last)
      if (parts.length < 2) return tr('请再选相邻的字词。', 'Include another word to adjust timing.')
      setAlignment({ first, last, parts })
      if (first !== a || last !== b) setSel({ anchor: first, edge: last })
      open('timing')
      return ''
    } catch (e) {
      return e instanceof Error ? e.message : tr('无法对齐。', 'Cannot align this selection.')
    }
  }
  const [loadingDemo, setLoadingDemo] = useState<AbortController>()
  useEffect(() => () => loadingDemo?.abort(), [loadingDemo])
  async function switchLanguage(next: Language) {
    if (loadingDemo) return
    setLanguage(next)
    setLocale(next)
    setToast('')
    if (track.demo && drafts.status === 'idle' && !dirty && track.demoLang !== next) {
      const request = new AbortController()
      setLoadingDemo(request)
      p.pause()
      try {
        const sample = await loadDemo(next, request.signal)
        if (request.signal.aborted) sample.track.buffer.dispose?.()
        else load(sample)
      } catch {
        if (!request.signal.aborted)
          notify(tr('切换示例失败，请重新载入。', 'Unable to load sample. Try again.'))
      } finally {
        setLoadingDemo((active) => (active === request ? undefined : active))
      }
    }
  }
  // Saving the first key while generating chapters does not invalidate the result.
  const usingPresetNotes = !!preset
  useEffect(() => {
    setNotes(null)
  }, [tokens, locale, usingPresetNotes])
  function presentSuggestions(list: Suggestion[], sample = false) {
    setSuggestions(list)
    if (list.length) {
      review(list[0], 'jump')
      notify(
        sample
          ? tr('示例标记已显示，采纳后才会剪掉。', 'Demo suggestion · Accept to cut.')
          : tr(
              '找到 ' + list.length + ' 处建议，点击虚线文字可查看',
              list.length +
                (list.length === 1 ? ' suggestion.' : ' suggestions.') +
                ' Select an underlined phrase to review.',
            ),
      )
    } else {
      setSel(null)
      notify(
        sample
          ? tr('示例标记的内容已剪去。', 'The marked demo passage is already cut.')
          : tr('未找到明显的重录片段', 'No clear retakes found.'),
      )
    }
  }
  function stageImport(incoming: File[], device = false, recovered = false) {
    p.pause()
    setMobileTools(false)
    dispatchGuard({ type: 'stage-import', files: incoming, device, recovered, pending })
  }
  function open(dialog: DialogName, device = false) {
    p.pause()
    setMobileTools(false)
    if (dialog === 'import' || dialog === 'drafts') {
      dispatchGuard({ type: 'request-switch', target: dialog, device, pending })
      return
    }
    if (dialog === 'export') updateDestination('export', device)
    if (dialog === 'retakes' && preset) {
      presentSuggestions(preset.suggestions, true)
      return
    }
    if (dialog === 'retakes' && !readKey()) {
      presentSuggestions(localRetakes(tokens))
      return
    }
    setModal(dialog)
  }
  function close() {
    dispatchGuard({ type: 'close-modal' })
    setFiles([])
    setHasKey(!!readKey())
  }
  function shorten(indices: number[], keep: number, threshold?: number) {
    setHighlights(null)
    p.pause()
    setSel(null)
    setDirty(true)
    setSuggestions([])
    dispatch({ type: 'shorten', indices, keep, threshold })
    notify(
      keep
        ? tr(
            '已缩短 ' + indices.length + ' 处停顿，保留 ' + keep + ' 秒',
            'Shortened ' + indices.length + ' gaps to ' + keep + ' s',
          )
        : tr('已恢复原始停顿', 'Original gaps restored'),
    )
  }
  function checkWord() {
    // Listening clears the selection. Go on from the last word all the same.
    const next = nextDoubt(tokens, sel ? Math.max(sel.anchor, sel.edge) : lastDoubt.current)
    if (!next) return
    lastDoubt.current = next.index
    review({ start: next.index, end: next.index, reason: '' }, 'jump')
    // Enter corrects the word and Space plays it, instead of pressing the button again.
    setJump({ idx: next.index, focus: true })
  }
  function review(s: Suggestion, action: 'jump' | 'apply' | 'dismiss') {
    if (action === 'jump') {
      p.pause()
      p.seek(tokens[s.start].start)
      setJump({ idx: s.start })
      setSel({ anchor: s.start, edge: s.end })
      return
    }
    if (action === 'dismiss') setSel(null)
    if (action === 'apply') {
      const range = span(s.start, s.end)
      if (
        range.some(
          (i) => !tokens[i] || tokens[i].protected || tokens[i].mediaOnly || needsGapReview(tokens[i]),
        )
      ) {
        setSuggestions([])
        notify(
          tr('建议涉及待复核的停顿，已保留原音。', 'Suggestion spans a gap that needs review. Audio kept.'),
        )
        return
      }
      return change(range.filter((i) => !tokens[i].deleted))
    }
    setSuggestions((prev) => prev.filter((v) => v !== s))
  }
  function change(indices: number[], batch = false, partial = false) {
    if (checking) return
    const overlaps = indices.some((i) => tokens[i].kind === 'word' && tokens[i].protected)
    if (overlaps)
      notify(
        tr(
          '重叠发言共用同一音轨，已保留这部分原音。',
          'Overlapping voices share one track. Their audio was kept.',
        ),
      )
    indices = indices.filter((i) => !tokens[i].protected)
    if (overlaps && !indices.length) return
    if (!indices.length) {
      if (track.partial)
        notify(tr('尾段已锁定，请先继续转写。', 'Continue transcription to edit the protected tail.'))
      else if (tail) open('tail')
      return
    }
    const check = new AbortController()
    let pauseUnverified = false
    const action: DeleteEdit | Promise<DeleteEdit> =
      autoPause && !locked
        ? planPauseEdit(doc, indices, track.buffer, pauses, check.signal, () => {
            pauseUnverified = true
          })
        : { type: 'toggle', indices }
    const accept = (planned: DeleteEdit) => {
      if (partial) {
        const next = edit(history, planned)
        if (next === history) return
        setImpact({
          delta: edited.total - buildPlan(next.tokens, track.duration).total,
          clip: false,
          restore: indices.every((i) => tokens[i].deleted),
          planned,
        })
        open('selection')
      } else commitDeletion(planned, batch, overlaps, pauseUnverified)
    }
    if (!(action instanceof Promise)) return accept(action)
    p.pause()
    setChecking(check)
    void action
      .then(
        (planned) => {
          if (!check.signal.aborted) accept(planned)
        },
        () => {
          if (!check.signal.aborted) accept({ type: 'toggle', indices })
        },
      )
      .finally(() => setChecking((current) => (current === check ? undefined : current)))
  }
  function commitDeletion(planned: DeleteEdit, batch = false, overlaps = false, pauseUnverified = false) {
    // A change to the second take can invalidate the suggestion on the first.
    setSuggestions([])
    setHighlights(null)
    const wasPaused = !p.playing
    p.pause()
    const nextHistory = edit(history, planned)
    dispatch(planned)
    if (!original && wasPaused && nextHistory !== history) {
      const nextPlan = buildPlan(nextHistory.tokens, track.duration)
      if (inDeletedCut(nextPlan, p.source)) p.seek(syncedSourceAfterCut(nextPlan, p.source, original))
    }
    setSel(null)
    setDirty(true)
    if (overlaps) return
    if (planned.type === 'compose') {
      const n = planned.gaps.length
      notify(
        tr(
          '已剪去文字，自动缩短 ' + n + ' 处停顿，可一起撤销',
          'Cut applied. ' +
            n +
            (n === 1 ? ' pause tightened.' : ' pauses tightened.') +
            ' Undo both together.',
        ),
      )
    } else if (pauseUnverified) {
      notify(
        tr(
          '已剪去文字；相邻停顿因无法读取全部原始声道，已保守保留原时长。',
          'Cut applied. Nearby pauses were kept at full length because original channels could not be verified.',
        ),
      )
    } else if (batch) {
      notify(
        tr(
          '已剪去 ' + planned.indices.length + ' 处，可随时撤销',
          planned.indices.length + ' cuts applied. Undo at any time.',
        ),
      )
    }
  }
  const selectionIndices = () => span(a, b).filter((i) => show || !tokens[i].deleted)
  const mixedSearch = () =>
    notify(
      tr(
        '搜索结果同时包含已删和保留的片段。请直接选择要修改的文字。',
        'This match includes a previous cut. Select just the words you want to change.',
      ),
    )
  const apply = () => {
    if (!sel) return
    if (sel.mixed) return mixedSearch()
    change(selectionIndices(), false, !!sel.partial)
  }
  const jumpAfter = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (jumpAfter.current === null) return
    const idx = Math.max(0, Math.min(tokens.length - 1, jumpAfter.current))
    jumpAfter.current = null
    p.seek(tokens[idx].start)
    setJump({ idx })
  }, [tokens])
  function compose(next: Arrangement, add: Track[] = [], at = 0, notice = '', undoFocus = at) {
    if (locked)
      throw new Error(tr('请先完成转写和原片校验。', 'Finish transcription and verification first.'))
    // An unchanged operation on a single recording must not promote its
    // implicit sequence to a new history entry and discard the redo stack.
    if (
      !add.length &&
      next.sequence === doc.sequence &&
      next.tokens.length === tokens.length &&
      next.tokens.every((t, i) => t === tokens[i])
    ) {
      close()
      notify(tr('内容没有变化，已保留原剪辑。', 'No changes. Your edit was kept.'))
      return
    }
    const library = [...assets, ...add]
    validateArrangement(
      next,
      library.map((t) => t.duration),
    )
    if (add.length) {
      setExtras([...extras, ...add])
      retain(library)
    }
    p.pause()
    setDirty(true)
    setOriginal(false)
    setHighlights(null)
    setSuggestions([])
    setSel(null)
    jumpAfter.current = at
    dispatch({ type: 'compose', document: next, focus: at, undoFocus })
    close()
    notify(notice || tr('已更新剪辑，可撤销', 'Edit applied. Undo at any time.'))
  }
  function operate(op: ClipOperation, confirmed = false) {
    try {
      if (locked) {
        if (op === 'copy' || op === 'cut') setClipboard(null)
        if (sel && op === 'copy') void copySelection(selectedText(tokens, a, b), notify)
        else notify(tr('请先完成转写和原片校验。', 'Finish transcription and verification first.'))
        return
      }
      if (op === 'copy' || op === 'cut') {
        if (!sel) return
        if (op === 'cut' && sel.mixed) return mixedSearch()
        const part = capture(doc, a, b)
        const next = op === 'cut' ? removeSelection(doc, a, b) : undefined
        if (next && sel.partial && !confirmed) {
          const total = buildPlan(next.tokens, sequenceLength(next.sequence)).total
          setImpact({ clip: true, restore: false, delta: edited.total - total })
          open('selection')
          return
        }
        setClipboard(part)
        const text = selectedText(tokens, a, b)
        if (next) compose(next, [], a)
        const result =
          op === 'cut'
            ? tr('片段已剪切，选中目标位置后粘贴', 'Clip cut. Select a destination to paste.')
            : tr('已复制片段，可在当前项目粘贴', 'Clip copied. Paste it in this project.')
        notify(text || op === 'cut' ? result : noCopy() + ' · ' + result)
        if (text)
          void copySelection(text, (msg, ok) => {
            if (!ok) notify(msg + ' · ' + result)
          })
      } else if (clipboard) {
        const at = sel ? (op === 'after' ? b + 1 : a) : op === 'after' ? tokens.length : current
        compose(place(doc, at, clipboard), [], at)
      }
    } catch (err) {
      if (op === 'copy' || op === 'cut') setClipboard(null)
      if (op === 'copy' && sel) void copySelection(selectedText(tokens, a, b), notify)
      else notify(err instanceof Error ? err.message : tr('片段不可用。', 'Clip unavailable.'))
    }
  }
  function travel(type: 'undo' | 'redo') {
    const patch = history[type].at(-1)
    if (!patch) return
    if (patch.type === 'splice') {
      const target = type === 'undo' ? (patch.undoFocus ?? patch.focus) : patch.focus
      jumpAfter.current =
        target !== undefined && Number.isSafeInteger(target) && target >= 0 ? target : patch.at
    }
    p.pause()
    setHighlights(null)
    setSel(null)
    setDirty(true)
    dispatch({ type })
    setSuggestions([])
    notify(type === 'undo' ? tr('已撤销', 'Undone') : tr('已重做', 'Redone'))
  }
  const handleWindowKey = useEffectEvent((e: KeyboardEvent) => {
    if (modal || loadingDemo || checking || e.isComposing) return
    const el = e.target as HTMLElement
    if (e.key === 'Escape') {
      setMobileTools(false)
      setHighlights(null)
      setSel(null)
      setToast('')
      return
    }
    if (
      (el instanceof HTMLInputElement && el.type !== 'range') ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement ||
      el.isContentEditable
    )
      return
    const mod = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    const act = resolveNleKeyAction({
      key: e.key,
      code: e.code,
      mod,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      repeat: e.repeat,
      playing: p.playing,
      rate: p.rate,
    })
    if (act) {
      e.preventDefault()
      if (act.type === 'open-replace') setReplaceSignal((n) => n + 1)
      else if (act.type === 'next-doubt') checkWord()
      else if (act.type === 'rate') {
        p.changeRate(act.rate)
        notify(tr(`倍速 ${act.rate}×`, `Speed ${act.rate}×`))
      } else if (act.type === 'shuttle-pause') {
        setSel(null)
        p.toggle()
      } else if (act.type === 'shuttle-play') {
        setSel(null)
        if (!p.playing) p.toggle()
      } else if (act.type === 'shuttle-back') {
        setSel(null)
        p.jump(act.seconds)
      }
      return
    }
    if (mod && !e.altKey && k === 'h') {
      e.preventDefault()
      return
    }
    if (mod && k === 'k') {
      e.preventDefault()
      open('commands')
    } else if (!mod && !e.altKey && k === 'm' && !e.repeat) {
      e.preventDefault()
      open('chapters')
    } else if (mod && k === 's') {
      e.preventDefault()
      open('export')
    } else if (mod && k === 'z') {
      e.preventDefault()
      travel(e.shiftKey ? 'redo' : 'undo')
    } else if (mod && k === 'y') {
      e.preventDefault()
      travel('redo')
    } else if (mod && k === 'a') {
      e.preventDefault()
      setSel({ anchor: 0, edge: tokens.length - 1 })
    } else if (mod && (k === 'c' || k === 'x') && sel) {
      e.preventDefault()
      if (!e.repeat) operate(k === 'c' ? 'copy' : 'cut')
    } else if (mod && k === 'v' && clipboard) {
      e.preventDefault()
      if (!e.repeat) operate(e.shiftKey ? 'after' : 'paste')
    } else if (e.code === 'Space' && !mod) {
      // Preserve native Space activation when a control has keyboard focus.
      if (el instanceof HTMLButtonElement && el.matches(':focus-visible')) return
      e.preventDefault()
      if (!e.repeat) {
        setSel(null)
        p.toggle()
      }
    } else if (k === 'backspace' || k === 'delete') {
      e.preventDefault()
      if (sel) apply()
      else if (!e.repeat)
        notify(tr('先在文稿中划选要剪掉的文字或停顿', 'Select words or a pause to cut first.'))
    } else if ((k === 'arrowleft' || k === 'arrowright') && !(el instanceof HTMLInputElement)) {
      e.preventDefault()
      const dir = k === 'arrowleft' ? -1 : 1
      if (e.shiftKey || (sel && !mod && !e.altKey)) {
        p.pause()
        const here = sel?.edge ?? current
        let edge = here + dir
        while (!show && tokens[edge]?.deleted) edge += dir
        if (!tokens[edge]) return
        setSel({ anchor: e.shiftKey ? (sel?.anchor ?? current) : edge, edge })
        if (!e.shiftKey) p.seek(tokens[edge].start)
      } else {
        setSel(null)
        p.jump(5 * dir)
      }
    } else if (k === '?' && !mod) {
      open('help')
    }
  })
  const handleWindowCopy = useEffectEvent((e: ClipboardEvent) => {
    if (modal || !sel || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      return
    e.preventDefault()
    let clip: Arrangement | null = null
    if (!locked) {
      try {
        clip = capture(doc, a, b)
      } catch {
        /* protected speech can still copy as text */
      }
    }
    setClipboard(clip)
    const s = selectedText(tokens, a, b)
    if (!s)
      return notify(
        clip
          ? noCopy() + ' · ' + tr('片段可以在本工程中粘贴', 'Clip available to paste in this project.')
          : noCopy(),
      )
    if (e.clipboardData) {
      e.clipboardData.setData('text/plain', s)
      notify(copied())
    } else void copySelection(s, notify)
  })
  useEffect(() => {
    const key = (e: KeyboardEvent) => handleWindowKey(e)
    const copy = (e: ClipboardEvent) => handleWindowCopy(e)
    window.addEventListener('keydown', key)
    window.addEventListener('copy', copy)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('copy', copy)
    }
  }, [])
  const handleWindowDragOver = useEffectEvent((e: DragEvent) => {
    e.preventDefault()
    if (!loadingDemo && e.dataTransfer?.types.includes('Files')) setDrop(true)
  })
  const handleWindowDrop = useEffectEvent((e: DragEvent) => {
    e.preventDefault()
    setDrop(false)
    if (!loadingDemo && e.dataTransfer?.files.length) {
      const dropped = [...e.dataTransfer.files]
      if (dropped.some((f) => /\.docx$/i.test(f.name))) {
        setFiles(dropped)
        open('word')
      } else {
        stageImport(dropped, dropped.length !== 1 || /\.(zip|json|vtt|srt)$/i.test(dropped[0].name))
      }
    }
  })
  const handleWindowDragLeave = useEffectEvent((e: DragEvent) => {
    if (!e.relatedTarget) setDrop(false)
  })
  const dragBlocked = !!modal || !!checking
  useEffect(() => {
    if (dragBlocked) return
    const over = (e: DragEvent) => handleWindowDragOver(e)
    const handle = (e: DragEvent) => handleWindowDrop(e)
    const leave = (e: DragEvent) => handleWindowDragLeave(e)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', handle)
    window.addEventListener('dragleave', leave)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', handle)
      window.removeEventListener('dragleave', leave)
    }
  }, [dragBlocked])
  const onOpen = useStableCallback(open)
  const stableOpen = useCallback((name: DialogName, device?: boolean) => onOpen(name, device), [])
  const onOperate = useStableCallback(operate)
  const stableOperate = useCallback((op: ClipOperation) => onOperate(op), [])
  const onStartRough = useStableCallback(startRough)
  const stableStartRough = useCallback((options: RoughOptions) => onStartRough(options), [])
  const onShorten = useStableCallback(shorten)
  const stableShorten = useCallback(
    (indices: number[], keep: number, threshold?: number) => onShorten(indices, keep, threshold),
    [],
  )
  const onReview = useStableCallback(review)
  const stableReview = useCallback(
    (s: Suggestion, action: 'jump' | 'apply' | 'dismiss') => onReview(s, action),
    [],
  )
  const onCheckWord = useStableCallback(checkWord)
  const stableCheckWord = useCallback(() => onCheckWord(), [])
  const onClearFillers = useStableCallback((indices: number[]) => change(indices, true))
  const stableClearFillers = useCallback((indices: number[]) => onClearFillers(indices), [])
  const stableCloseTools = useCallback(() => {
    setHighlights(null)
    setMobileTools(false)
  }, [])
  const onApply = useStableCallback(apply)
  const stableApply = useCallback(() => onApply(), [])
  const onTravel = useStableCallback(travel)
  const stableTravel = useCallback((type: 'undo' | 'redo') => onTravel(type), [])
  const onTogglePanel = useStableCallback(togglePanel)
  const stableTogglePanel = useCallback(() => onTogglePanel(), [])
  const onSeek = useStableCallback(p.seek)
  const stableSeek = useCallback((time: number) => onSeek(time), [])
  const onPause = useStableCallback(p.pause)
  const stablePause = useCallback(() => onPause(), [])
  const stableOpenRepair = useCallback(() => onOpen('repair'), [])
  const stableOpenCorrect = useCallback(() => onOpen('correct'), [])
  const stableOpenCommands = useCallback(() => onOpen('commands'), [])
  const stableOpenTools = useCallback(() => setMobileTools(true), [])
  const stableRename = useCallback((name: string) => {
    setSpeaker(name)
    onOpen('speaker')
  }, [])
  const stableResetGap = useCallback((i: number) => onShorten([i], 0), [])
  const onAlignSelection = useStableCallback(() => {
    const issue = align(a, b)
    if (issue) notify(issue)
  })
  const stableAlignSelection = useCallback(() => onAlignSelection(), [])
  const onMoveClip = useStableCallback((first: number, last: number, at: number) => {
    try {
      const result = clipMove(doc, first, last, at)
      if (result.doc !== doc)
        compose(
          result.doc,
          [],
          result.at,
          tr('已移动选区和对应音视频。', 'Moved the selected text and media.'),
          first,
        )
    } catch (e) {
      notify(e instanceof Error ? e.message : tr('无法移动片段。', 'Cannot move this clip.'))
    }
  })
  const stableMoveClip = useCallback((first: number, last: number, at: number) => onMoveClip(first, last, at), [])
  const onCorrectText = useStableCallback((value: string) => {
    const next = replaceText(doc, a, b, value)
    if (next !== doc)
      compose(
        next,
        [],
        a,
        value.trim() === textOf(tokens, a, b)
          ? tr('已确认，标记已去掉。', 'Confirmed. The mark is gone.')
          : tr(
              '已校正文稿和字幕，原声未改变。',
              'Transcript and captions corrected. Audio unchanged.',
            ),
      )
  })
  const stableCorrectText = useCallback((value: string) => onCorrectText(value), [])
  const onReplaceTokens = useStableCallback((nextTokens: Token[], count: number, focusIndex: number) => {
    setNotes(null)
    compose(
      { ...doc, tokens: nextTokens },
      [],
      focusIndex,
      tr(
        `已替换 ${count} 处文字，原声保持不变，可撤销`,
        `Replaced ${count} ${count === 1 ? 'match' : 'matches'}. Audio unchanged.`,
      ),
    )
  })
  const stableReplaceTokens = useCallback(
    (nextTokens: Token[], count: number, focusIndex: number) =>
      onReplaceTokens(nextTokens, count, focusIndex),
    [],
  )
  const onChapterClick = useStableCallback((idx: number, source: number) => {
    setSel(null)
    p.seek(source)
    setJump({ idx, focus: true })
  })
  const stableChapterClick = useCallback((idx: number, source: number) => onChapterClick(idx, source), [])
  const onCutMatchesEvent = useStableCallback((indices: number[], _matches: number) => change(indices, true))
  const stableCutMatches = useCallback(
    (indices: number[], matches: number) => onCutMatchesEvent(indices, matches),
    [],
  )
  const onSwitchLanguage = useStableCallback(switchLanguage)
  const stableSwitchLanguage = useCallback((next: Language) => void onSwitchLanguage(next), [])
  const onPreviewToggle = useStableCallback(() => {
    setSel(null)
    p.toggle()
  })
  const stablePreviewToggle = useCallback(() => onPreviewToggle(), [])
  const onPreviewSeek = useStableCallback((x: number) => {
    setSel(null)
    p.seek(x)
  })
  const stablePreviewSeek = useCallback((x: number) => onPreviewSeek(x), [])
  const onPreviewJump = useStableCallback((d: number) => {
    setSel(null)
    p.jump(d)
  })
  const stablePreviewJump = useCallback((d: number) => onPreviewJump(d), [])
  const cutCount = edited.cuts.length
  const nearby = track.video && !locked ? nearestCut(edited.cuts, p.source) : -1
  const practice = !locked && !suggestions.length && !cutCount ? preset?.suggestions.at(-1) : undefined
  const onPractice = useStableCallback(() => {
    if (!practice) return
    review(practice, 'jump')
    setJump({ idx: practice.start, focus: true })
  })
  const stablePractice = useCallback(() => onPractice(), [])
  const hasSelection = !!sel
  const hasClipboard = !!clipboard
  const editBarNode = useMemo(
    () => (
      <EditBar
        locale={locale}
        autoPause={autoPause}
        setAutoPause={setAutoPause}
        pauses={pauses}
        open={stableOpen}
        operate={stableOperate}
        selected={hasSelection}
        cutCount={cutCount}
        clipboard={hasClipboard}
        locked={locked}
      />
    ),
    [locale, autoPause, pauses, stableOpen, stableOperate, hasSelection, cutCount, hasClipboard, locked],
  )
  const preview = {
    ...p,
    toggle: stablePreviewToggle,
    seek: stablePreviewSeek,
    jump: stablePreviewJump,
  }
  const statusText =
    drafts.status === 'saving'
      ? track.pendingHash
        ? tr('后台校验中', 'Verifying…')
        : tr('正在保存', 'Saving…')
      : drafts.status === 'saved'
        ? saved.editsOnly
          ? tr('剪辑已保存', 'Edits saved')
          : tr('已保存', 'Saved')
        : drafts.status === 'error'
          ? saved.stale
            ? tr('草稿已变更', 'Draft changed')
            : tr('保存失败', 'Save failed')
          : tr('草稿箱', 'Drafts')
  return (
    <div className="studio" data-locale={locale}>
      <StudioRail open={stableOpen} state={cloud.state} locale={locale} />
      <StudioHeader
        title={track.title}
        demo={track.demo}
        preferImport={track.demo && !cutCount && !history.undo.length}
        locale={locale}
        loadingDemo={!!loadingDemo}
        draftStatus={drafts.status}
        draftError={drafts.error}
        statusText={statusText}
        hasKey={hasKey}
        open={stableOpen}
        switchLanguage={stableSwitchLanguage}
      />
      {saving && slowSave && (
        <div className="warning-bar save-slow" role="status">
          {track.pendingHash ? (
            <>
              {tr(
                '仍在校验原片，请保持页面打开并保留原片。可先导出紧急备份。',
                'Still verifying the original. Keep this tab open and keep the original file. You can export an emergency edits backup now.',
              )}
              <button onClick={saveEmergencyBackup}>
                {tr('导出紧急备份', 'Emergency edits backup')}
              </button>
            </>
          ) : (
            <>
              {tr(
                '草稿仍在保存中。请保持页面打开，保留原片，并先备份剪辑。',
                'Still saving. Keep this tab open and keep your original media. You can back up your edits now.',
              )}
              <button onClick={openBackup}>{tr('导出 JSON 备份', 'Back up JSON')}</button>
            </>
          )}
        </div>
      )}
      {drafts.status === 'saved' && saved.editsOnly && (
        <div className="warning-bar save-compact" role="status">
          {tr(
            '空间不足，已保存剪辑，部分原片未缓存。请保留原片，关闭临时会话前备份 JSON。',
            'Edits saved. Storage could not fit all media. Keep the originals and back up JSON before closing a private session.',
          )}
          <button onClick={openBackup}>{tr('导出 JSON 备份', 'Back up JSON')}</button>
        </div>
      )}
      {drafts.error && (
        <div className="warning-bar save-failed" role="alert">
          <CircleAlert size={16} />
          {drafts.error}
          <button onClick={retrySave}>{tr('重试保存', 'Retry save')}</button>
          {track.pendingHash ? (
            <button onClick={saveEmergencyBackup}>
              {tr('导出紧急备份', 'Emergency edits backup')}
            </button>
          ) : (
            <button onClick={openBackup}>{tr('导出 JSON 备份', 'Back up JSON')}</button>
          )}
        </div>
      )}
      {track.partial ? (
        <div className="warning-bar preview-banner">
          <LockKeyhole size={16} />
          <span>
            {tr(
              '试剪前 ' + track.partial.seconds + ' 秒 · 其余内容已锁定保留',
              'First ' + track.partial.seconds + ' s preview · Remaining media protected',
            )}
          </span>
          <button
            disabled={!!track.pendingHash}
            title={
              track.pendingHash
                ? tr('正在校验原片，可先试剪。', 'Verifying the file. You can start editing.')
                : undefined
            }
            onClick={() => open('continue')}
          >
            {tr('继续转写', 'Continue transcription')}
          </button>
        </div>
      ) : (
        tail && (
          <div className="warning-bar">
            <LockKeyhole size={16} />
            {tr(
              '末尾 ' + fmt(tail.end - tail.start) + ' 未转写，已锁定保护',
              'Last ' + fmt(tail.end - tail.start) + ' is untranscribed and protected',
            )}
            <button
              onClick={() => {
                setSel(null)
                p.seek(tail.start)
                setJump({ idx: tokens.length - 1 })
              }}
            >
              {tr('定位试听', 'Go to tail')}
            </button>
          </div>
        )
      )}
      <div className={showPanel ? 'workspace' : 'workspace focused'}>
        {track.video && (
          <VideoPreview
            track={track}
            p={p}
            tokens={tokens}
            editedTotal={edited.total}
            toggle={original || edited.total ? stablePreviewToggle : undefined}
            review={
              nearby < 0
                ? undefined
                : {
                    index: nearby,
                    count: cutCount,
                    time: editedAt(edited, edited.cuts[nearby].start),
                    open: () => open('reviewHere'),
                  }
            }
            inspectingDeleted={!original && !p.playing && inDeletedCut(edited, p.source)}
            plan={activePreviewPlan(edited, uncut, {
              original,
              playing: p.playing,
              showCuts: show,
              selectedDeleted: !!sel && !!tokens[a]?.deleted,
              source: p.source,
            })}
          />
        )}
        <Transcript
          locale={locale}
          editBar={editBarNode}
          practice={practice ? stablePractice : undefined}
          repair={locked ? undefined : stableOpenRepair}
          align={canAlign ? stableAlignSelection : undefined}
          moveClip={locked || sel?.partial || sel?.mixed ? undefined : stableMoveClip}
          onCorrect={canEditText ? stableCorrectText : undefined}
          openReplaceSignal={replaceSignal}
          onReplace={locked ? undefined : stableReplaceTokens}
          onCutMatches={locked ? undefined : stableCutMatches}
          correct={stableOpenCorrect}
          rename={stableRename}
          jump={jump}
          suggestions={suggestions}
          review={stableReview}
          resetGap={stableResetGap}
          preview={highlights}
          history={history}
          current={current}
          sel={sel}
          setSel={setSel}
          apply={stableApply}
          travel={stableTravel}
          show={show}
          setShow={setShow}
          demo={track.demo}
          playing={p.playing}
          seek={stableSeek}
          pause={stablePause}
          mobileTools={mobileTools}
          openTools={stableOpenTools}
          showPanel={showPanel}
          togglePanel={stableTogglePanel}
          openHelp={stableOpenCommands}
        />
        <Tools
          active={mobile ? mobileTools : showPanel}
          locale={locale}
          pauses={pauses}
          setPauses={setPauses}
          toolsLocked={locked}
          studio={stableOpen}
          rough={stableStartRough}
          localRetakes={!hasKey && !preset}
          shorten={stableShorten}
          ai={stableOpen}
          sample={!!preset}
          suggestions={suggestions}
          review={stableReview}
          preview={setHighlights}
          checkWord={stableCheckWord}
          tokens={tokens}
          duration={track.duration}
          quiet={quiet}
          edited={edited}
          clear={stableClearFillers}
          opened={mobileTools}
          close={stableCloseTools}
        />
      </div>
      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          {postExport && <ExportFeedback />}
          <button aria-label={tr('关闭提示', 'Dismiss notification')} onClick={() => setToast('')}>
            <X size={15} />
          </button>
        </div>
      )}
      <Timeline
        chapters={chapters}
        chapterItems={chapterItems}
        onChapterClick={stableChapterClick}
        navigate={stableOpenCommands}
        suspendPeaks={modal === 'export'}
        waveCut={locked ? undefined : () => open('wave')}
        buffer={track.buffer}
        p={preview}
        edited={edited}
        original={original}
        swap={() => {
          setOriginal(!original)
          p.changePlan(original ? edited : uncut)
        }}
        selection={sel ? { start: tokens[a].start, end: tokens[b].end } : undefined}
      />
      {drop && (
        <div className="drag-mask">
          <Upload size={42} />
          {tr('松开鼠标，导入音频、视频或项目文件', 'Drop media or a project file here')}
        </div>
      )}
      {checking && (
        <Modal
          className="pause-check"
          title={tr('正在检查剪口', 'Checking the cut')}
          close={() => {
            checking.abort()
            setChecking(undefined)
          }}
        >
          <p className="privacy" role="status">
            <LoaderCircle className="spin" size={16} />
            {tr(
              '正在本机检查停顿中的声音，关闭可取消本次剪辑。',
              'Listening for sound in the gaps on this device. Close to cancel the cut.',
            )}
          </p>
        </Modal>
      )}
      {loadingDemo && (
        <Modal
          title={tr('正在载入示例', 'Loading sample')}
          close={() => {
            loadingDemo.abort()
            setLoadingDemo(undefined)
          }}
        >
          <p className="privacy" role="status">
            <LoaderCircle className="spin" size={16} />
            {tr('关闭可保留当前录音。', 'Close to keep the current recording.')}
          </p>
        </Modal>
      )}
      <DialogHost key={modal ?? 'none'} close={close}>
        {modal === 'commands' && (
          <Commands
            open={open}
            plan={edited}
            tokens={tokens}
            locked={locked}
            close={close}
            focus={(idx) => {
              setSel(null)
              if (original) {
                setOriginal(false)
                p.changePlan(edited)
              }
              p.seek(tokens[idx].start)
              setJump({ idx, focus: true })
              close()
            }}
            seek={(time) => {
              const pos = sourceAt(edited, time)
              if (original) {
                setOriginal(false)
                p.changePlan(edited)
              }
              p.seek(pos)
              setSel(null)
              setJump({
                idx: Math.max(
                  0,
                  lastBefore(tokens, (t) => t.start <= pos),
                ),
                focus: true,
              })
              close()
            }}
          />
        )}
        {modal === 'chapters' && (
          <Chapters
            tokens={tokens}
            plan={edited}
            index={a >= 0 ? a : current}
            locked={locked}
            close={close}
            focus={(idx) => {
              setSel(null)
              p.seek(tokens[idx].start)
              setJump({ idx, focus: true })
              close()
            }}
            save={(index, label) => {
              dispatch({ type: 'chapter', index, label })
              setDirty(true)
              close()
              notify(
                label
                  ? tr('章节已保存', 'Chapter saved')
                  : tr('章节已移除，可撤销', 'Chapter removed. Undo is available.'),
              )
            }}
          />
        )}
        {modal === 'versions' && (
          <Versions
            history={history}
            assets={assets}
            track={track}
            locked={locked}
            close={close}
            update={(next) => {
              dispatch({ type: 'complete', history: next })
              setDirty(true)
              close()
              notify(tr('版本列表已更新', 'Versions updated'))
            }}
            restore={(next) =>
              compose(next, [], 0, tr('已恢复版本，可撤销', 'Version restored. Undo is available.'))
            }
          />
        )}
        {modal === 'install' && <InstallDialog close={close} />}
        {cloudEnabled && modal === 'cloud' && (
          <CloudSettings cloud={cloud} close={close} vault={() => open('vault')} />
        )}
        {cloudEnabled && modal === 'vault' && (
          <VaultDialog
            connected={cloud.drafts}
            unavailable={cloud.state === 'connected' && !cloud.drafts}
            track={track}
            tokens={tokens}
            versions={history.versions}
            hasUnsaved={pending && !switchGuard.guardApproved}
            initialMode={switchGuard.vault.code ? 'read' : undefined}
            initialCode={switchGuard.vault.code}
            autoRead={switchGuard.vault.autoRead}
            onAutoReadStart={() => dispatchGuard({ type: 'vault-read-started' })}
            onReadFailed={() =>
              setSwitchGuard((current) => stepSwitchGuard(current, { type: 'vault-read-failed' }).state)
            }
            recovered={switchGuard.recoveredDraft}
            onCodeChange={(code) => dispatchGuard({ type: 'set-vault-code', code })}
            requestGuard={(code) => dispatchGuard({ type: 'request-vault-decrypt', code, pending })}
            close={close}
            open={(project) => stageImport([project], true, true)}
          />
        )}
        {cloudEnabled && destination === 'checking' && (modal === 'import' || modal === 'export') && (
          <Modal title={modal === 'import' ? tr('导入', 'Import') : tr('导出', 'Export')} className="wc-dialog" close={close}>
            <p role="status" className="wc-note">{tr('正在检查云端连接…', 'Checking your cloud connection…')}</p>
            <button className="btn" onClick={() => setDestination('device')}>
              {tr('使用本机处理', 'Use this device')}
            </button>
          </Modal>
        )}
        {cloudEnabled && remote && (modal === 'import' || modal === 'export') && (
          <CloudJob
            key={modal}
            importing={modal === 'import'}
            track={track}
            tokens={tokens}
            plan={edited}
            cloud={cloud}
            close={close}
            source={(switchGuard.stagedImport?.files ?? files)[0]}
            load={load}
            local={(file) => {
              if (file) {
                setSwitchGuard((current) => ({
                  ...current,
                  stagedImport: { files: [file], device: true },
                }))
              }
              setDestination('device')
            }}
            done={() => {
              close()
              showNotice(tr('已生成云端导出文件', 'Cloud export ready'), true)
            }}
          />
        )}
        {modal === 'continue' && track.partial && (
          <ContinueDialog
            history={history}
            track={track}
            close={close}
            finish={(next, notice) => {
              setTrack((current) => ({ ...current, partial: undefined }))
              dispatch({ type: 'complete', history: next })
              setDirty(true)
              setSel(null)
              setJump(null)
              setHighlights(null)
              setSuggestions([])
              if (next.tokens.at(-1)?.kind === 'pause' && next.tokens.at(-1)?.protected) setModal('tail')
              else {
                close()
                notify(
                  notice ??
                    tr('全文转写完成，已保留试剪记录', 'Full transcript ready. Your edits are preserved.'),
                )
              }
            }}
          />
        )}
        {modal === 'tail' && tail && (
          <Modal title={tr('转写可能提前结束', 'Transcription may be incomplete')} close={close}>
            <p className="ai-info">
              {tr(
                '原音从 ' +
                  fmt(tail.start) +
                  ' 起的 ' +
                  fmt(tail.end - tail.start) +
                  ' 可能仍含人声，已保留并锁定，不会被批量缩短或删除。请试听或重新转写这部分。',
                'The recording from ' +
                  fmt(tail.start) +
                  ' to ' +
                  fmt(tail.end) +
                  ' may contain speech. This section is locked against cuts and gap shortening. Listen to it or transcribe it separately.',
              )}
            </p>
            <div className="actions">
              <button className="btn" onClick={close}>
                {tr('知道了', 'Got it')}
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  close()
                  p.seek(tail.start)
                  setJump({ idx: tokens.length - 1 })
                }}
              >
                {tr('定位尾段', 'Go to tail')}
              </button>
            </div>
          </Modal>
        )}
        {modal === 'rough' && roughOptions && (
          <RoughDialog
            options={roughOptions}
            current={edited}
            history={history}
            track={track}
            demo={!!preset}
            initialSuggestions={preset?.suggestions ?? suggestions}
            align={locked ? undefined : (i) => align(i, i)}
            close={close}
            apply={(action, count) => {
              p.pause()
              setSel(null)
              setOriginal(false)
              setSuggestions([])
              setDirty(true)
              dispatch(action)
              close()
              notify(
                tr(`已应用 ${count} 处粗剪，可一次撤销`, `Applied ${count} changes. Undo in one step.`),
              )
            }}
          />
        )}
        {modal === 'word' && (
          <WordDialog
            autoPause={autoPause}
            pauses={pauses}
            doc={doc}
            track={track}
            assets={assets}
            files={files}
            close={close}
            locked={locked}
            align={locked ? undefined : (i) => align(i, i)}
            apply={(next, at, before) =>
              compose(
                next,
                [],
                at,
                tr('已应用 Word 剪辑，可一次撤销', 'Word edits applied. Undo in one step.'),
                before,
              )
            }
            done={() => {
              close()
              notify(tr('已导出标黄片段，原工程未变', 'Highlights exported. Your edit is unchanged.'))
            }}
          />
        )}
        {modal === 'highlights' && (
          <HighlightsDialog
            doc={doc}
            track={track}
            assets={assets}
            plan={edited}
            close={close}
            apply={compose}
            select={(clip) => {
              close()
              p.pause()
              p.seek(tokens[clip.first].start)
              setJump({ idx: clip.first })
              setSel({ anchor: clip.first, edge: clip.last })
            }}
            done={() => {
              close()
              notify(tr('已单独导出片段，原工程不变', 'Highlights exported. Your edit is unchanged.'))
            }}
          />
        )}
        {modal === 'voices' && (
          <SpeakerDialog doc={doc} buffer={track.buffer} close={close} apply={compose} />
        )}
        {modal === 'background' && (
          <BackgroundDialog
            doc={doc}
            buffer={track.buffer}
            close={close}
            cut={(passages) => {
              close()
              change(
                passages.flatMap((v) => span(v.first, v.last)),
                true,
              )
            }}
            hide={(passages) =>
              compose(
                hideWords(doc, passages),
                [],
                passages[0].first,
                tr(
                  '已去掉这些文字，声音保留，可撤销',
                  'Words removed. Their sound was kept. Undo at any time.',
                ),
              )
            }
          />
        )}
        {modal === 'terms' && (
          <TermsDialog doc={doc} close={close} apply={(d, index) => compose(d, [], index)} />
        )}
        {modal === 'wave' && (
          <WaveDialog
            doc={doc}
            buffer={track.buffer}
            at={sel ? tokens[a].start : p.source}
            close={close}
            apply={(d, i) => compose(d, [], i)}
          />
        )}
        {modal === 'selection' && impact && sel && (
          <SelectionDialog
            tokens={tokens}
            a={a}
            b={b}
            buffer={track.buffer}
            impact={impact}
            align={canAlign ? align : undefined}
            close={close}
            confirm={() => {
              close()
              if (impact.clip) operate('cut', true)
              else if (impact.planned) commitDeletion(impact.planned)
            }}
          />
        )}
        {modal === 'timing' && alignment && (
          <TimingDialog
            initial={alignment.parts}
            a={alignment.first}
            b={alignment.last}
            doc={doc}
            buffer={track.buffer}
            close={close}
            apply={(d, selectOffset) => {
              const targetUnit =
                selectOffset !== undefined ? alignment.first + selectOffset : undefined
              const hit =
                targetUnit !== undefined && d.tokens[targetUnit]
                  ? { anchor: targetUnit, edge: targetUnit }
                  : sel?.partial
                    ? rematch(d.tokens, alignment.first, alignment.parts.length, sel.partial)
                    : null
              compose(
                d,
                [],
                hit?.anchor ?? alignment.first,
                targetUnit !== undefined
                  ? tr(
                      '已拆开字词并选中目标字，试听确认后按退格即可剪声。',
                      'Split applied and unit selected. Listen, then press Backspace to cut.',
                    )
                  : hit
                    ? tr(
                        '已定位匹配的文字，请试听后决定是否剪掉。',
                        'Matched text selected. Listen before cutting.',
                      )
                    : tr(
                        '已更新字词时间，可单独选择剪辑。',
                        'Timing updated. Select individual units to cut.',
                      ),
                alignment.first,
              )
              if (hit) setSel(hit)
            }}
          />
        )}
        {(modal === 'reviewCuts' || modal === 'reviewHere') && edited.cuts.length > 0 && (
          <CutReviewDialog
            initialIndex={modal === 'reviewHere' ? nearby : 0}
            doc={doc}
            track={track}
            close={close}
            apply={(next, i) =>
              compose(
                next,
                [],
                i,
                tr('已应用复核结果，可一次撤销。', 'Review applied. Undo to revert the batch.'),
              )
            }
          />
        )}
        {modal === 'trim' && edited.cuts.length > 0 && (
          <TrimDialog
            doc={doc}
            buffer={track.buffer}
            at={sel ? tokens[a].start : p.source}
            close={close}
            apply={(d, i) => compose(d, [], i)}
          />
        )}
        {modal === 'repair' && sel && (
          <RepairDialog
            doc={doc}
            a={a}
            b={b}
            buffer={track.buffer}
            close={close}
            apply={(d) => compose(d, [], a)}
          />
        )}
        {modal === 'arrange' && <ArrangeDialog doc={doc} close={close} apply={compose} />}
        {modal === 'append' && (
          <AppendDialog
            doc={doc}
            close={close}
            count={assets.length}
            files={files}
            apply={(d, newSources, notice) => compose(d, newSources, tokens.length, notice)}
          />
        )}
        {modal === 'guard' && switchGuard.switchTo && (
          <SaveGuard
            close={() => dispatchGuard({ type: 'cancel-guard' })}
            error={drafts.error}
            retry={retrySave}
            backup={track.pendingHash ? saveEmergencyBackup : openBackup}
            canBackup={true}
            emergency={!!track.pendingHash}
            versionNote={
              !track.pendingHash
                ? (() => {
                    const s = partitionPortableVersions(track, history.versions)
                    return versionScopeNote(s.portable.length, s.omitted.length, !!track.partial)
                  })()
                : undefined
            }
            discard={() => dispatchGuard({ type: 'discard-unsaved' })}
          />
        )}
        {modal === 'drafts' && (
          <DraftDialog currentId={drafts.id} currentRevision={saved.revision} close={close} load={load} />
        )}
        {(modal === 'retakes' || modal === 'notes') && (
          <AiDialog
            mode={modal}
            close={close}
            title={track.title}
            plan={edited}
            tokens={tokens}
            sample={!!preset}
            cached={notes ?? preset?.notes ?? null}
            onNotes={setNotes}
            accept={(list) => {
              close()
              presentSuggestions(list)
            }}
          />
        )}
        {modal === 'correct' && a === b && tokens[a]?.kind === 'word' && (
          <Rename
            correction
            doubt={doubtful(tokens[a])}
            name={tokens[a].text}
            close={close}
            save={(to) => {
              if (to !== tokens[a].text || doubtful(tokens[a])) {
                setSuggestions([])
                setNotes(null)
                dispatch({ type: 'correct', index: a, to })
                setDirty(true)
                setSel(null)
              }
              close()
            }}
          />
        )}
        {modal === 'speaker' && (
          <Rename
            name={speaker}
            speaker
            others={[...new Set(tokens.map((t) => t.speaker))]}
            close={close}
            save={(to) => {
              if (to !== speaker) {
                setSuggestions([])
                dispatch({ type: 'rename', from: speaker, to })
                setDirty(true)
              }
              close()
            }}
          />
        )}
        {modal === 'key' && (
          <KeyDialog
            close={close}
            saved={() => {
              close()
              notify(
                readKey()
                  ? tr('密钥已保存到本机', 'API key saved locally')
                  : tr('已清除本机密钥', 'Local API key removed'),
              )
            }}
          />
        )}
        {modal === 'help' && <Help close={close} />}
        {modal === 'rename' && (
          <Rename
            name={track.title}
            close={close}
            save={(title) => {
              setTrack((current) => ({ ...current, title }))
              setDirty(true)
              close()
            }}
          />
        )}
        {modal === 'import' && destination === 'device' && (
          <ImportDialog
            close={close}
            files={switchGuard.stagedImport?.files ?? files}
            load={load}
            hasEdits={pending}
            current={track}
            currentPlan={edited}
            openWord={
              locked
                ? undefined
                : (file) => {
                    setFiles(file ? [file] : [])
                    open('word')
                  }
            }
          />
        )}
        {modal === 'export' && destination === 'device' && (
          <ExportDialog
            track={history.versions?.length ? { ...track, versions: history.versions } : track}
            tokens={tokens}
            plan={edited}
            sample={!!preset}
            backup={switchGuard.backup}
            openNotes={() => open('notes')}
            openWord={
              locked
                ? undefined
                : () => {
                    setFiles([])
                    open('word')
                  }
            }
            close={() => {
              dispatchGuard({ type: 'cancel-export' })
              setHasKey(!!readKey())
            }}
            done={(_backup, note) => {
              const scope = _backup
                ? (() => {
                    const s = partitionPortableVersions(track, history.versions)
                    return versionScopeNote(s.portable.length, s.omitted.length, !!track.partial)
                  })()
                : ''
              if (_backup) dispatchGuard({ type: 'finish-backup' })
              else close()
              showNotice(
                [tr('已生成导出文件', 'Export ready'), note, scope].filter(Boolean).join(' · '),
                !_backup,
              )
            }}
          />
        )}
      </DialogHost>
    </div>
  )
}
function App() {
  const latest = useRef<Track[]>([])
  useEffect(() => {
    if (canStageAudio()) void cleanAudioFiles()
  }, [])
  useEffect(() => releaseOnExit(window, () => latest.current.map((t) => t.buffer)), [])
  const [project, setProject] = useState<Project | null>(null)
  const [error, setError] = useState(false)
  const [version, setVersion] = useState(0)
  const [notice, setNotice] = useState('')
  const [relink, setRelink] = useState<NeedsOriginal>()
  async function startDemo(warning = '') {
    setRelink(undefined)
    try {
      load(await loadDemo(), warning)
    } catch {
      setError(true)
    }
  }
  function load(project: Project, toast = '') {
    const incoming = [project.track, ...(project.extras ?? [])]
    const keep = new Set(incoming.map((t) => t.buffer))
    for (const src of new Set(latest.current.map((t) => t.buffer))) if (!keep.has(src)) src.dispose?.()
    latest.current = incoming
    setVersion((v) => v + 1)
    setNotice(toast)
    setProject(project)
  }
  useEffect(() => {
    void (async () => {
      let warning = ''
      try {
        const draft = await latestDraft()
        if (draft) {
          load(draft)
          return
        }
      } catch (e) {
        if (e instanceof NeedsOriginal) {
          setRelink(e)
          return
        }
        warning =
          e instanceof Error ? e.message : tr('无法恢复上次草稿。', 'Could not reopen the last draft.')
      }
      await startDemo(warning)
    })()
  }, [])
  if (!project && relink)
    return (
      <div className="loading">
        <Logo />
        <DraftDialog currentId="" relink={relink} close={() => void startDemo()} load={load} />
      </div>
    )
  if (!project)
    return (
      <div className="loading">
        <Logo />
        {error ? (
          <>
            <p>
              {tr(
                '示例音频加载失败，可以直接导入自己的录音。',
                'Could not load the demo. You can import your own media.',
              )}
            </p>
            <ImportDialog close={() => location.reload()} load={load} hasEdits={false} files={[]} />
          </>
        ) : (
          <LoaderCircle className="spin" />
        )}
      </div>
    )
  return (
    <Editor
      key={version}
      project={project}
      load={load}
      retain={(assets) => {
        latest.current = assets
      }}
      notice={notice}
    />
  )
}
createRoot(document.getElementById('root')!).render(<App />)
