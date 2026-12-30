import { InlineCorrection } from './InlineCorrection'
import { textOf } from './terms'
import type { ReactNode } from 'react'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { tr, type Language } from './i18n'
import type { Suggestion } from './ai'
import {
  memo,
  useState,
  useDeferredValue,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useEffectEvent,
  type PointerEvent,
} from 'react'
import {
  ChevronsDown,
  Pencil,
  LockKeyhole,
  Check,
  Search,
  Replace,
  Bookmark,
  CircleAlert,
  Undo2,
  Redo2,
  AudioLines,
  ChevronUp,
  ChevronDown,
  X,
  Scissors,
  RotateCcw,
  SlidersHorizontal,
  SquareCheckBig,
  Command,
} from 'lucide-react'
import { doubtful } from './doubt'
import { fmt, lastBefore, type Token, paragraphs, needsSpace, type Paragraph, type History } from './edl'
import {
  collectCutMatchIndices,
  findMatches,
  planMatchReplacements,
  quickStepIndex,
  resumeMatch,
  stepMatch,
  type QuickStepKind,
  type Sel,
} from './matches'
export type { Sel } from './matches'
export function bounds(sel: Sel) {
  return [Math.min(sel.anchor, sel.edge), Math.max(sel.anchor, sel.edge)]
}
export function span(a: number, b: number) {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i)
}
function Avatar({ index, name }: { index: number; name: string }) {
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase()
  return (
    <span aria-hidden="true" className={'initial color-' + (index % 4)}>
      {initial || index + 1}
    </span>
  )
}

// A pointer can land in the margin around an inline pause, or between line boxes.
// Resolve the nearest visible fragment, including wrapped words, in the same paragraph.
function tokenAt(target: Element | null, x: number, y: number, dragging = false) {
  const direct = target?.closest<HTMLElement>('[data-idx]')
  if (direct) return direct
  const words = target?.closest('.words')
  if (!words) return null
  let nearest: HTMLElement | null = null,
    best = dragging ? Infinity : 11
  for (const word of words.querySelectorAll<HTMLElement>('[data-idx]')) {
    for (const rect of word.getClientRects()) {
      const dx = Math.max(0, rect.left - x, x - rect.right)
      const dy = Math.max(0, rect.top - y, y - rect.bottom)
      const distance = dx + dy * 6
      if (distance < best) {
        best = distance
        nearest = word
      }
    }
  }
  return nearest
}

type DropPoint = { at: number; left: number; top: number; height: number }
function dropAt(e: PointerEvent<HTMLDivElement>, a: number, b: number) {
  const { clientX: x, clientY: y } = e
  const el = tokenAt(document.elementFromPoint(x, y), x, y)
  if (!el || !e.currentTarget.contains(el)) return null
  const rects = Array.from(el.getClientRects())
  if (!rects.length) return null
  const rect = rects.find((r) => r.top <= y && r.bottom >= y) ?? rects[0]
  const after = x >= rect.left + rect.width / 2
  const at = Number(el.dataset.idx) + (after ? 1 : 0)
  if (at >= a && at <= b + 1) return null
  return { at, left: after ? rect.right : rect.left, top: rect.top, height: rect.height }
}
interface LineProps {
  editField?: ReactNode
  movable: boolean
  edge: number
  locale: Language
  marked: Set<number>
  row: Paragraph
  demo: boolean
  tokens: Token[]
  show: boolean
  current: number
  playing: boolean
  start: number
  end: number
  hits: Set<number>
  active: boolean
  preview: Set<number> | null
}
const Line = memo(function Line({
  editField,
  movable,
  edge,
  marked,
  row,
  demo,
  tokens,
  show,
  current,
  playing,
  start,
  end,
  hits,
  active,
  preview,
}: LineProps) {
  const items = []
  let prev = ''
  for (let i = row.first; i <= row.last; i++) {
    const t = tokens[i]
    if (!show && t.deleted) continue
    const pause = t.kind === 'pause'
    const overlap = t.protected && !pause
    const doubt = doubtful(t)
    const seconds = t.keep ? String(t.keep) : (t.end - t.start).toFixed(1)
    const selected = i >= start && i <= end
    if (selected && editField) {
      if (i === start) items.push(<span key={'editing-' + i}>{editField}</span>)
      prev = t.text
      continue
    }
    const cls = [
      'token',
      selected && movable ? 'draggable' : '',
      selected && edge === i ? 'text-caret' : '',
      pause ? 'silence' : '',
      t.audible ? 'audible' : '',
      t.mediaOnly ? 'asset-token' : '',
      t.protected ? 'guarded' : '',
      t.keep ? 'trimmed' : '',
      marked.has(i) ? 'suggested' : '',
      doubt ? 'unsure' : '',
      t.deleted ? 'deleted' : '',
      hits.has(i) ? 'hit' : '',
      preview?.has(i) ? 'highlight' : '',
      i === current ? 'current' : '',
      selected ? 'selected' : '',
    ].join(' ')
    items.push(
      <span
        key={i}
        data-idx={i}
        className={cls}
        role="button"
        aria-pressed={selected}
        aria-label={
          overlap
            ? tr('重叠发言，音频已锁定', 'Overlapping speech, audio locked') + ' · ' + t.text
            : t.protected
              ? tr('未转写尾段', 'Untranscribed tail')
              : pause
                ? (t.audible ? tr('可能有人声，请试听 ', 'Possible speech, review ') : '') +
                  tr('停顿 ' + seconds + ' 秒', seconds + ' second gap')
                : doubt
                  ? tr('可能听错 · ', 'Possibly misheard · ') + t.text
                  : undefined
        }
        title={
          (overlap
            ? tr('重叠发言，共用音轨，已锁定 · ', 'Overlapping speech on one track · Audio locked · ')
            : t.reviewBefore
              ? tr('转写时间不确定，请试听 · ', 'Uncertain timing · Listen first · ')
              : t.protected
                ? tr('未转写，已锁定 · ', 'Protected tail · ')
                : pause
                  ? tr('原始停顿 · ', 'Source gap · ')
                  : doubt
                    ? tr('可能听错，请试听核对 · ', 'Possibly misheard · Listen and check · ')
                    : '') +
          fmt(t.start, true) +
          ' – ' +
          fmt(t.end, true) +
          (t.deleted ? tr(' · 已删除', ' · Cut') : '')
        }
      >
        {t.protected && pause ? (
          <>
            <LockKeyhole size={13} />
            {tr('未转写', 'Untranscribed')} {fmt(t.end - t.start)}
          </>
        ) : pause ? (
          <>
            <i /> {t.audible ? tr('可能有人声 ', 'Check audio ') : ''}
            {seconds}s
          </>
        ) : (
          <>
            {needsSpace(prev, t.text, t.spaceBefore) ? ' ' : ''}
            {overlap && <LockKeyhole size={12} aria-hidden="true" />}
            {t.text}
          </>
        )}
      </span>,
    )
    prev = t.text
  }
  if (!items.length) return null
  return (
    <section className={'line' + (active ? ' active' : '')} data-row={row.first}>
      <div className="speaker">
        <button
          className="rename-speaker"
          data-rename={row.speaker}
          title={tr('修改说话人', 'Rename speaker')}
        >
          <Avatar index={row.speakerIndex} name={row.speaker} />
          <strong>{row.speaker}</strong>
          <Pencil size={12} />
        </button>
        <button className="jump" title={tr('定位到本段', 'Go to paragraph')} data-jump={row.start}>
          <time>{fmt(row.start)}</time>
        </button>
        {active && <AudioLines size={17} className={playing ? 'vibrate' : ''} />}
      </div>
      <div className="words">{items}</div>
    </section>
  )
})

interface Props {
  editBar: import('react').ReactNode
  locale: Language
  suggestions: Suggestion[]
  review: (s: Suggestion, a: 'apply' | 'dismiss' | 'jump') => void
  repair?: () => void
  align?: () => void
  onCorrect?: (value: string) => void
  onReplace?: (nextTokens: Token[], count: number, focusIndex: number) => void
  onCutMatches?: (indices: number[], matchCount: number) => void
  openReplaceSignal?: number
  moveClip?: (a: number, b: number, at: number) => void
  correct: () => void
  rename: (s: string) => void
  jump: { idx: number; focus?: true } | null
  practice?: () => void
  resetGap: (i: number) => void
  history: History
  preview: Set<number> | null
  demo: boolean
  current: number
  playing: boolean
  sel: Sel | null
  setSel: (v: Sel | null) => void
  seek: (x: number) => void
  pause: () => void
  apply: () => void
  travel: (t: 'undo' | 'redo') => void
  showPanel: boolean
  togglePanel: () => void
  mobileTools: boolean
  openTools: () => void
  openHelp: () => void
  show: boolean
  setShow: (s: boolean) => void
}
const emptyHits = new Set<number>()
const tipPref = 'wordcut.practice.dismissed'

function PracticeTip({ select }: { select: () => void }) {
  const [dismissed, dismiss] = useState(() => {
    try {
      return localStorage.getItem(tipPref) === '1'
    } catch {
      return false
    }
  })
  if (dismissed) return null
  return (
    <div className="practice-tip" onPointerDown={(event) => event.stopPropagation()}>
      <span className="practice-mark">
        <Scissors size={17} aria-hidden />
      </span>
      <div>
        <strong>{tr('像改 Word 一样剪音视频', 'Edit the recording like a document')}</strong>
        <p>
          {tr(
            '选中文字，点「删除」就能剪掉对应片段。校正只改文字。',
            'Select words and choose Cut to remove the clip. Correct only changes the text.',
          )}
        </p>
      </div>
      <button className="practice-select" onClick={select}>
        {tr('试选一处', 'Select a sample')}
      </button>
      <button
        className="icon"
        aria-label={tr('关闭提示', 'Dismiss tip')}
        onClick={() => {
          dismiss(true)
          try {
            localStorage.setItem(tipPref, '1')
          } catch {
            /* The tip can still be closed for this session. */
          }
        }}
      >
        <X size={15} />
      </button>
    </div>
  )
}
export const Transcript = memo(function Transcript({
  editBar,
  practice,
  locale,
  suggestions,
  review,
  rename,
  repair,
  align,
  onCorrect,
  onReplace,
  onCutMatches,
  openReplaceSignal,
  moveClip,
  correct,
  jump,
  resetGap,
  history,
  preview,
  demo,
  current,
  playing,
  sel,
  setSel,
  seek,
  pause,
  apply,
  travel,
  showPanel,
  togglePanel,
  openTools,
  mobileTools,
  openHelp,
  show,
  setShow,
}: Props) {
  const { tokens } = history
  const [search, setSearch] = useState(false)
  const [showReplace, setShowReplace] = useState(false)
  const [q, setQ] = useState('')
  const deferredQ = useDeferredValue(q)
  const [replacement, setReplacement] = useState('')
  const [match, setMatch] = useState(0)
  const [stepState, setStepState] = useState<{ kind: QuickStepKind; ordinal: number; total: number } | null>(
    null,
  )
  const [follow, setFollow] = useState(true)
  const input = useRef<HTMLInputElement>(null)
  const replaceInput = useRef<HTMLInputElement>(null)
  const seenReplaceSignal = useRef(openReplaceSignal ?? 0)
  const resumeAfterReplace = useRef(false)
  const scroller = useRef<HTMLDivElement>(null)
  const [inline, setInline] = useState<{ tokens: Token[]; first: number; last: number } | null>(null)
  const [drop, setDrop] = useState<DropPoint | null>(null)
  const drag = useRef<{
    tokens: Token[]
    original?: { a: number; b: number }
    moving?: boolean
    id: number
    anchor: number
    x: number
    y: number
    index: number
    touch: boolean
    active: boolean
  } | null>(null)
  const rows = useMemo(() => {
    const list = paragraphs(tokens)
    return show ? list : list.filter((r) => tokens.slice(r.first, r.last + 1).some((t) => !t.deleted))
  }, [tokens, show])
  // A key command may replace the document while a pointer is captured.
  useLayoutEffect(() => {
    drag.current = null
    setDrop(null)
    setInline(null)
    return () => {
      drag.current = null
    }
  }, [tokens, show])
  const large = rows.length > 110 || tokens.length > 1800
  const editingRow =
    large && inline?.tokens === tokens ? lastBefore(rows, (row) => row.first <= inline.first) : -1
  // Filtering whole rows must not transfer their measured heights to survivors.
  const getItemKey = useCallback((i: number) => rows[i].first, [rows])
  const virtual = useVirtualizer({
    getItemKey,
    count: large ? rows.length : 0,
    getScrollElement: () => scroller.current,
    estimateSize: () => 151,
    overscan: 5,
    // A focused draft must survive the row scrolling out of the window.
    rangeExtractor:
      editingRow < 0
        ? defaultRangeExtractor
        : (range) => {
            const visible = defaultRangeExtractor(range)
            return visible.includes(editingRow) ? visible : [...visible, editingRow].sort((x, y) => x - y)
          },
  })
  const marked = useMemo(() => new Set(suggestions.flatMap((s) => span(s.start, s.end))), [suggestions])
  const count = useMemo(
    () =>
      tokens.reduce(
        (s, t) => s + (t.deleted || t.kind !== 'word' ? 0 : locale === 'en' ? 1 : t.text.length),
        0,
      ),
    [tokens, locale],
  )
  const matches = useMemo(() => findMatches(tokens, deferredQ, show), [tokens, deferredQ, show])
  const hits = useMemo(
    () => (matches.length ? new Set(matches.flatMap((m) => span(m.anchor, m.edge))) : emptyHits),
    [matches],
  )
  const cuttableMatches = useMemo(
    () =>
      deferredQ.trim()
        ? collectCutMatchIndices(tokens, deferredQ)
        : { indices: [] as number[], matches: 0, skipped: 0 },
    [tokens, deferredQ],
  )
  const filterCounts = useMemo(() => {
    let doubt = 0,
      cut = 0,
      chapter = 0
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      if (t.kind === 'word' && !t.protected && !t.mediaOnly && doubtful(t)) doubt++
      if (t.deleted && (i === 0 || !tokens[i - 1].deleted)) cut++
      if (t.kind === 'word' && !t.mediaOnly && Boolean(t.chapter?.trim()) && (show || !t.deleted)) chapter++
    }
    return { doubt, cut, chapter }
  }, [tokens, show])
  const [a, b] = sel ? bounds(sel) : [-1, -1]
  const restore = useMemo(
    () => a >= 0 && tokens.slice(a, b + 1).every((t) => t.protected || t.deleted),
    [tokens, a, b],
  )
  const focusSuggestion =
    sel && !sel.partial && !sel.mixed ? suggestions.find((s) => s.start <= a && s.end >= b) : null
  const activeEditor =
    inline && inline.tokens === tokens && inline.first === a && inline.last === b && onCorrect
  const movable = useMemo(
    () =>
      !!moveClip &&
      a >= 0 &&
      (a !== 0 || b !== tokens.length - 1) &&
      tokens.slice(a, b + 1).every((t) => !t.protected && (show || !t.deleted)),
    [a, b, tokens, !!moveClip, show],
  )
  const editField = activeEditor ? (
    <InlineCorrection
      text={textOf(tokens, a, b)}
      doubt={tokens.slice(a, b + 1).some(doubtful)}
      commit={activeEditor}
      close={(focus) => {
        setInline(null)
        if (focus) scroller.current?.focus({ preventScroll: true })
      }}
    />
  ) : undefined
  function beginCorrection() {
    if (!onCorrect || a < 0) return
    // F2 or Enter may arrive while a selected clip still owns the pointer.
    // Releasing that gesture must never move media under a text editor.
    const pending = drag.current
    drag.current = null
    setDrop(null)
    const sc = scroller.current
    if (pending && sc?.hasPointerCapture(pending.id)) sc.releasePointerCapture(pending.id)
    pause()
    setInline({ tokens, first: a, last: b })
    if (large) reveal(a, true)
  }
  const onlyGuarded = !!sel && a === b && tokens[a].protected
  // A virtual scroll targets a paragraph, not the word inside it. A newer
  // request or user gesture must win even if the old callback is queued.
  const revealId = useRef(0)
  function cancelReveal() {
    revealId.current++
    virtual.cancelScroll()
  }
  useLayoutEffect(() => cancelReveal, [rows, search, q])
  function reveal(i: number, force = false, behavior: ScrollBehavior = 'smooth') {
    const sc = scroller.current
    if (!sc) return
    cancelReveal()
    if (!tokens[i] || (!show && tokens[i].deleted)) return
    const id = revealId.current
    const selector = `[data-idx="${i}"]`
    function position(el: HTMLElement, view: HTMLElement, motion: ScrollBehavior) {
      const r = el.getBoundingClientRect(),
        v = view.getBoundingClientRect()
      if (force || r.top < v.top + 8 || r.bottom > v.bottom - 42)
        view.scrollTo({ top: view.scrollTop + r.top - v.top - v.height * 0.34, behavior: motion })
    }
    const el = sc.querySelector<HTMLElement>(selector)
    // During a width change the virtualizer may still compensate for
    // remeasured rows above us. Let it settle before aligning the word.
    if (el && (!large || behavior !== 'instant')) return position(el, sc, behavior)
    if (!large) return
    const row = lastBefore(rows, (r) => r.first <= i)
    if (row < 0 || rows[row].last < i) return
    virtual.scrollToIndex(row, {
      align: 'center',
      onSettled(reached) {
        if (!reached || id !== revealId.current) return
        requestAnimationFrame(() => {
          if (id !== revealId.current || drag.current || scroller.current !== sc) return
          const word = sc.querySelector<HTMLElement>(selector)
          if (word) position(word, sc, 'instant')
        })
      },
    })
  }
  useLayoutEffect(() => {
    // Make room for the selection bar only after the pointer is released.
    // Keep the active end of a range visible without moving text mid-drag.
    if (!sel || drag.current || playing || search) return
    const sc = scroller.current
    const edge = sc?.querySelector<HTMLElement>('[data-idx="' + sel.edge + '"]')
    if (!sc) return
    if (!edge) {
      if (large) reveal(sel.edge, true)
      return
    }
    const box = sc.getBoundingClientRect()
    const r = edge.getBoundingClientRect()
    if (r.bottom > box.bottom) sc.scrollTop += r.bottom - box.bottom + 8
    else if (r.top < box.top) sc.scrollTop += r.top - box.top - 8
  }, [sel, playing, search])
  useEffect(() => {
    if (jump) {
      setFollow(true)
      reveal(jump.idx, true)
      if (jump.focus) scroller.current?.focus({ preventScroll: true })
    }
  }, [jump])
  useEffect(() => {
    if (follow && !drag.current && (playing || !sel) && !search) reveal(current)
  }, [current, playing, follow, show])
  const refollow = useEffectEvent(() => {
    if (playing && follow && !drag.current && !search && !inline) reveal(current, false, 'instant')
  })
  useEffect(() => {
    const lines = scroller.current!.querySelector('.lines')!
    let width = lines.clientWidth
    let frame = 0
    const observer = new ResizeObserver(([{ contentRect }]) => {
      if (width !== contentRect.width) {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => refollow())
      }
      width = contentRect.width
    })
    observer.observe(lines)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
  // Remember the place, not the index. A cut can remove the visited hit.
  const visited = useRef<Sel | undefined>(undefined)
  function selectMatch(index: number) {
    setMatch(index)
    const hit = matches[index]
    visited.current = hit
    setSel(hit ?? null)
    if (hit) reveal(hit.anchor, true)
  }
  // Edits refresh highlights, but must not override the selection cleared by a cut.
  const selectFirst = useEffectEvent(() => selectMatch(0))
  useEffect(() => {
    if (search) selectFirst()
  }, [deferredQ, search])
  // Showing or hiding cuts must not send a long search back to the start.
  const keepPlace = useEffectEvent(() => selectMatch(Math.max(0, resumeMatch(matches, visited.current))))
  useEffect(() => {
    if (search) keepPlace()
  }, [show])
  useEffect(() => {
    setStepState(null)
  }, [tokens])
  useEffect(() => {
    if (resumeAfterReplace.current && search) {
      resumeAfterReplace.current = false
      keepPlace()
    }
  }, [matches, search])
  const openReplaceBar = useEffectEvent(() => {
    setSearch(true)
    setShowReplace(true)
    requestAnimationFrame(() => {
      if (q.trim()) replaceInput.current?.select()
      else input.current?.select()
    })
  })
  useEffect(() => {
    if (!openReplaceSignal || openReplaceSignal === seenReplaceSignal.current) return
    seenReplaceSignal.current = openReplaceSignal
    openReplaceBar()
  }, [openReplaceSignal])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector('dialog[open]')) return
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setSearch(true)
        requestAnimationFrame(() => input.current?.select())
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        openReplaceBar()
      }
      if (e.key === 'Escape') {
        drag.current = null
        setDrop(null)
        setInline(null)
        setQ('')
        setShowReplace(false)
        setStepState(null)
        setSearch(false)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const cycle = (step: 1 | -1) => {
    if (matches.length) selectMatch(stepMatch(matches, visited.current, step))
  }
  const activeMatchIndex = matches.length ? ((match % matches.length) + matches.length) % matches.length : -1
  const activeHit = activeMatchIndex >= 0 ? matches[activeMatchIndex] : undefined
  const cleanRep = replacement.trim()
  const validRep = !!cleanRep && cleanRep.length <= 120 && !/[\r\n]/u.test(replacement)
  const replacePreview = useMemo(() => {
    if (!search || !showReplace || !validRep || !matches.length) return { single: 0, all: 0 }
    const single = activeHit
      ? planMatchReplacements(tokens, deferredQ, replacement, { target: activeHit }).count
      : 0
    const all = planMatchReplacements(tokens, deferredQ, replacement).count
    return { single, all }
  }, [search, showReplace, validRep, matches.length, activeHit, tokens, deferredQ, replacement])
  function runReplace(single: boolean) {
    if (!onReplace || !validRep) return
    const liveMatches = q === deferredQ ? matches : findMatches(tokens, q, show)
    if (!liveMatches.length) return
    const target = single
      ? liveMatches[Math.min(liveMatches.length - 1, Math.max(0, activeMatchIndex))]
      : undefined
    const res = planMatchReplacements(tokens, q, replacement, target ? { target } : undefined)
    if (res.count <= 0 || res.firstIndex < 0) return
    if (single) resumeAfterReplace.current = true
    onReplace(res.tokens, res.count, res.firstIndex)
  }
  function stepFilter(kind: QuickStepKind, dir: -1 | 1) {
    const includeDeleted = kind === 'cut' ? true : show
    const from = sel
      ? dir > 0
        ? Math.max(sel.anchor, sel.edge)
        : Math.min(sel.anchor, sel.edge)
      : dir > 0 && current === 0 && !playing
        ? -1
        : current
    const hit = quickStepIndex(tokens, kind, from, dir, includeDeleted)
    if (!hit) return
    let edge = hit.index
    if (kind === 'cut') {
      while (tokens[edge + 1]?.deleted) edge++
    }
    const needShow = kind === 'cut' && !show
    if (needShow) setShow(true)
    if (playing) pause()
    setStepState({ kind, ordinal: hit.ordinal, total: hit.total })
    setSel({ anchor: hit.index, edge })
    setFollow(true)
    seek(tokens[hit.index].start)
    if (needShow) requestAnimationFrame(() => reveal(hit.index, true))
    else reveal(hit.index, true)
  }
  // Reading ahead during playback must not be undone by the next word.
  function scrollAway() {
    cancelReveal()
    if (playing) setFollow(false)
  }
  function startDrag(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0) return
    cancelReveal()
    const target = e.target as Element
    if (target.closest('.inline-correction')) return
    setInline(null)
    const el = tokenAt(target, e.clientX, e.clientY)
    if (target.closest('[data-rename]')) return
    const jump = target.closest<HTMLElement>('[data-jump]')
    if (jump) {
      setSel(null)
      seek(Number(jump.dataset.jump))
      return
    }
    if (!el) {
      setSel(null)
      const view = e.currentTarget
      const right = view.getBoundingClientRect().left + view.clientLeft + view.clientWidth
      // Overlay scrollbars have no width of their own.
      if (target === view && e.clientX >= right - 16) scrollAway()
      return
    }
    const idx = Number(el.dataset.idx),
      anchor = e.shiftKey && sel ? sel.anchor : idx
    const touch = e.pointerType === 'touch'
    const point: NonNullable<typeof drag.current> = (drag.current = {
      id: e.pointerId,
      tokens,
      original: movable && !touch && !e.shiftKey && idx >= a && idx <= b ? { a, b } : undefined,
      anchor,
      x: e.clientX,
      y: e.clientY,
      index: idx,
      touch,
      active: !touch,
    })
    if (!touch) {
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      e.currentTarget.setPointerCapture(e.pointerId)
      if (playing) pause()
      if (!point.original) setSel({ anchor, edge: idx })
    } else {
      setTimeout(() => {
        if (drag.current === point && !point.active) {
          point.active = true
          if (playing) pause()
          setSel({ anchor, edge: idx })
        }
      }, 260)
    }
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.tokens !== tokens || e.pointerId !== d.id) return
    if (d.touch && !d.active) {
      if (Math.abs(e.clientY - d.y) > 10) {
        drag.current = null
        return
      }
      if (Math.abs(e.clientX - d.x) < 6) return
      d.active = true
      pause()
    }
    const r = e.currentTarget.getBoundingClientRect()
    if (e.clientY > r.bottom - 25) e.currentTarget.scrollTop += 12
    if (e.clientY < r.top + 25) e.currentTarget.scrollTop -= 12
    const el = tokenAt(document.elementFromPoint(e.clientX, e.clientY), e.clientX, e.clientY, true)
    if (d.original) {
      if (!d.moving && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return
      d.moving = true
      setDrop(dropAt(e, d.original.a, d.original.b))
    } else if (el) {
      const edge = Number(el.dataset.idx)
      if (edge !== d.index) {
        d.index = edge
        setSel({ anchor: d.anchor, edge })
      }
    }
  }
  const finish = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    setDrop(null)
    if (d.tokens !== tokens || !tokens[d.anchor] || !tokens[d.index]) return
    if (d.original && d.moving) {
      const { a: first, b: last } = d.original
      const point = dropAt(e, first, last)
      if (point && drop?.at === point.at && a === first && b === last) moveClip?.(first, last, point.at)
      return
    }
    const [start] = bounds({ anchor: d.anchor, edge: d.index })
    setSel({ anchor: d.anchor, edge: d.index })
    setFollow(true)
    seek(tokens[start].start)
  }
  const hideSearch = () => {
    setSearch(false)
    setShowReplace(false)
    setStepState(null)
    setQ('')
    setSel(null)
  }
  function renderRow(row: Paragraph) {
    const active = current >= row.first && current <= row.last,
      include = sel && b >= row.first && a <= row.last
    return (
      <Line
        key={row.first}
        {...{ tokens, demo, show, hits, row, active, preview, locale, marked }}
        edge={include ? sel.edge : -1}
        movable={!!include && movable}
        editField={include ? editField : undefined}
        playing={active && playing}
        current={active ? current : -1}
        start={include ? a : -1}
        end={include ? b : -1}
      />
    )
  }
  return (
    <main className="document">
      <div className="doc-top">
        <div className="doc-title">
          <h2>{tr('文稿', 'Transcript')}</h2>
          <span>
            {count} {tr('字', 'words')}
          </span>
        </div>
        <div className="doc-actions">
          <button
            className="icon"
            title={tr('撤销（⌘ / Ctrl + Z）', 'Undo (⌘ / Ctrl + Z)')}
            aria-label={tr('撤销', 'Undo')}
            disabled={!history.undo.length}
            onClick={() => travel('undo')}
          >
            <Undo2 />
          </button>
          <button
            className="icon"
            title={tr('重做（⌘ / Ctrl + Shift + Z）', 'Redo (⌘ / Ctrl + Shift + Z)')}
            aria-label={tr('重做', 'Redo')}
            disabled={!history.redo.length}
            onClick={() => travel('redo')}
          >
            <Redo2 />
          </button>
          <i className="sep" />
          <button
            className={'icon' + (search ? ' on' : '')}
            title={tr('搜索文稿（⌘ / Ctrl + F）', 'Find (⌘ / Ctrl + F)')}
            aria-label={tr('搜索文稿', 'Find text')}
            aria-expanded={search}
            onClick={() => (search ? hideSearch() : setSearch(true))}
          >
            <Search />
          </button>
          <button
            className="icon mobile-studio"
            aria-label={tr('命令', 'Commands')}
            title={tr('命令', 'Commands')}
            onClick={openHelp}
          >
            <Command />
          </button>
          <i className="sep" />
          <button
            className="show-del"
            title={tr('显示已删除的文字', 'Show deleted words')}
            aria-label={tr('显示已删', 'Show cuts')}
            role="switch"
            aria-checked={show}
            onClick={() => {
              setSel(null)
              setShow(!show)
            }}
          >
            <span className="toggle" />
            {tr('显示已删', 'Show cuts')}
          </button>
          <button
            className="panel-toggle"
            aria-label={tr('快捷剪辑', 'Quick edits')}
            aria-controls="quick-edits"
            aria-expanded={showPanel}
            title={
              showPanel ? tr('收起快捷剪辑', 'Hide quick edits') : tr('展开快捷剪辑', 'Show quick edits')
            }
            onClick={togglePanel}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            <span>{tr('快捷剪辑', 'Quick edits')}</span>
          </button>
          <button
            className="icon mobile-tools"
            aria-controls="quick-edits"
            aria-expanded={mobileTools}
            aria-label={tr('快捷剪辑', 'Quick edits')}
            onClick={openTools}
          >
            <SlidersHorizontal />
          </button>
        </div>
      </div>
      {editBar}
      {search && (
        <div className="search-panel">
          <div className="search-bar">
            <Search size={16} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label={tr('在文稿中查找', 'Search the transcript')}
              placeholder={tr('在文稿中查找', 'Search the transcript')}
              autoFocus
              ref={input}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) cycle(e.shiftKey ? -1 : 1)
                if (e.key === 'Escape') hideSearch()
              }}
            />
            <small>
              {matches.length ? activeMatchIndex + 1 : 0} / {matches.length}
            </small>
            <button
              className="icon"
              aria-label={tr('上一处', 'Previous match')}
              disabled={!matches.length}
              onClick={() => cycle(-1)}
            >
              <ChevronUp />
            </button>
            <button
              className="icon"
              aria-label={tr('下一处', 'Next match')}
              disabled={!matches.length}
              onClick={() => cycle(1)}
            >
              <ChevronDown />
            </button>
            {onCutMatches && deferredQ.trim() && (
              <button
                className="cut-matches-btn"
                disabled={cuttableMatches.matches === 0}
                title={
                  cuttableMatches.skipped > 0
                    ? tr(
                        `一键剪掉 ${cuttableMatches.matches} 处完整匹配原声（已跳过 ${cuttableMatches.skipped} 处跨说话人、剪接点、复合词或锁定项）`,
                        `Cut audio for ${cuttableMatches.matches} full-word matches (${cuttableMatches.skipped} cross-speaker, splice, partial or locked matches skipped)`,
                      )
                    : tr('一键剪掉所有完整匹配字词的原声', 'Cut audio for all full-word matches')
                }
                onClick={() => {
                  const live = q === deferredQ ? cuttableMatches : collectCutMatchIndices(tokens, q)
                  if (live.matches > 0) onCutMatches(live.indices, live.matches)
                }}
              >
                <Scissors size={14} />
                <span>{tr('批量剪除', 'Cut all')}</span>
                <em>{cuttableMatches.matches}</em>
              </button>
            )}
            <button
              className={'replace-toggle' + (showReplace ? ' on' : '')}
              aria-expanded={showReplace}
              aria-controls="transcript-replace-row"
              title={tr('展开或收起替换（⌘ / Ctrl + H）', 'Toggle replace (⌘ / Ctrl + H)')}
              onClick={() => {
                const next = !showReplace
                setShowReplace(next)
                if (next) requestAnimationFrame(() => replaceInput.current?.focus())
              }}
            >
              <Replace size={15} />
              <span>{tr('替换', 'Replace')}</span>
            </button>
            <button className="icon" aria-label={tr('关闭搜索', 'Close search')} onClick={hideSearch}>
              <X />
            </button>
          </div>
          {showReplace && (
            <div className="replace-bar" id="transcript-replace-row">
              <Replace size={15} />
              <input
                ref={replaceInput}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                placeholder={tr('替换为（不改原声）…', 'Replace with (audio unchanged)…')}
                aria-label={tr('替换为', 'Replace with')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    runReplace(!(e.metaKey || e.ctrlKey))
                  }
                  if (e.key === 'Escape') hideSearch()
                }}
              />
              <button
                className="replace-btn"
                disabled={!onReplace || !validRep || replacePreview.single <= 0}
                onClick={() => runReplace(true)}
              >
                {tr('替换', 'Replace')}
              </button>
              <button
                className="replace-btn primary"
                disabled={!onReplace || !validRep || replacePreview.all <= 0}
                onClick={() => runReplace(false)}
              >
                {tr('全部替换', 'Replace All')}
                {replacePreview.all > 0 && <em>{replacePreview.all}</em>}
              </button>
            </div>
          )}
          <div className="quick-stepper" role="group" aria-label={tr('快速定位', 'Quick jump')}>
            <button
              className={'step-pill' + (stepState?.kind === 'doubt' ? ' active' : '')}
              disabled={!filterCounts.doubt}
              title={tr(
                '跳到下一处待核对字词（Shift + 点击跳到上一处）',
                'Next doubtful word (Shift + click for previous)',
              )}
              onClick={(e) => stepFilter('doubt', e.shiftKey ? -1 : 1)}
            >
              <CircleAlert size={13} />
              <span>{tr('待核对', 'Doubt')}</span>
              <em>
                {stepState?.kind === 'doubt' && filterCounts.doubt
                  ? `${Math.min(stepState.ordinal, filterCounts.doubt)}/${filterCounts.doubt}`
                  : filterCounts.doubt}
              </em>
            </button>
            <button
              className={'step-pill' + (stepState?.kind === 'cut' ? ' active' : '')}
              disabled={!filterCounts.cut}
              title={tr(
                '跳到下一处剪口（Shift + 点击跳到上一处）',
                'Next cut (Shift + click for previous)',
              )}
              onClick={(e) => stepFilter('cut', e.shiftKey ? -1 : 1)}
            >
              <Scissors size={13} />
              <span>{tr('剪口', 'Cuts')}</span>
              <em>
                {stepState?.kind === 'cut' && filterCounts.cut
                  ? `${Math.min(stepState.ordinal, filterCounts.cut)}/${filterCounts.cut}`
                  : filterCounts.cut}
              </em>
            </button>
            <button
              className={'step-pill' + (stepState?.kind === 'chapter' ? ' active' : '')}
              disabled={!filterCounts.chapter}
              title={tr(
                '跳到下一处章节（Shift + 点击跳到上一处）',
                'Next chapter (Shift + click for previous)',
              )}
              onClick={(e) => stepFilter('chapter', e.shiftKey ? -1 : 1)}
            >
              <Bookmark size={13} />
              <span>{tr('章节', 'Chapters')}</span>
              <em>
                {stepState?.kind === 'chapter' && filterCounts.chapter
                  ? `${Math.min(stepState.ordinal, filterCounts.chapter)}/${filterCounts.chapter}`
                  : filterCounts.chapter}
              </em>
            </button>
          </div>
        </div>
      )}
      <div
        className={drop ? 'page reordering' : 'page'}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          // A focused timestamp button scrolls the page too. A text field does not.
          if (
            ['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(e.key) &&
            !(e.target as Element).closest('input, textarea, select, [contenteditable]')
          )
            scrollAway()
          if (e.target !== e.currentTarget) return
          if ((e.key === 'Enter' || e.key === 'F2') && onCorrect && !e.repeat) {
            e.preventDefault()
            beginCorrection()
          }
        }}
        onDoubleClick={(e) => {
          if (e.shiftKey || activeEditor) return
          const el = tokenAt(document.elementFromPoint(e.clientX, e.clientY), e.clientX, e.clientY)
          if (el && a === b && Number(el.dataset.idx) === a) beginCorrection()
        }}
        tabIndex={-1}
        ref={scroller}
        onPointerDown={startDrag}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={() => {
          drag.current = null
          setDrop(null)
        }}
        onLostPointerCapture={(e) => {
          if (drag.current?.id === e.pointerId) {
            drag.current = null
            setDrop(null)
          }
        }}
        onWheel={scrollAway}
        onTouchMove={scrollAway}
        onClick={(e) => {
          const speaker = (e.target as HTMLElement).closest<HTMLElement>('[data-rename]')
          if (speaker?.dataset.rename) {
            rename(speaker.dataset.rename)
            return
          }
          if (e.detail !== 0) return
          const j = (e.target as HTMLElement).closest<HTMLElement>('[data-jump]')
          if (j) seek(Number(j.dataset.jump))
        }}
      >
        {practice && !large && !search && <PracticeTip select={practice} />}
        <div className="lines">
          {large ? (
            <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
              {virtual.getVirtualItems().map((v) => (
                <div
                  key={v.key}
                  className="virtual-line"
                  data-index={v.index}
                  ref={virtual.measureElement}
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: '100%',
                    transform: 'translateY(' + v.start + 'px)',
                  }}
                >
                  {renderRow(rows[v.index])}
                </div>
              ))}
            </div>
          ) : (
            rows.map(renderRow)
          )}
          {!show && !count && (
            <div className="empty">
              {tr('文稿已全部剪去。', 'All words have been cut. ')}
              <button className="link" onClick={() => setShow(true)}>
                {tr('显示已删内容', 'Show cuts')}
              </button>
            </div>
          )}
        </div>
      </div>

      {sel && !activeEditor && (
        <div className="selection">
          <span>
            <SquareCheckBig size={15} />
            {b - a + 1} {tr('项', a === b ? 'item' : 'items')}
            <span className="sel-time">
              {' '}
              · {(tokens[b].end - tokens[a].start).toFixed(1)} {tr('秒', 's')}
            </span>
          </span>
          {a === b && tokens[a].kind === 'word' && !tokens[a].deleted && !tokens[a].mediaOnly && (
            <button
              title={tr('只改文字，保留原声', 'Change text only. Keep the recording.')}
              onClick={correct}
            >
              <Pencil size={14} /> {tr('校正文字', 'Correct word')}
            </button>
          )}
          {onCorrect && a !== b && !focusSuggestion && (
            <button
              title={tr('只改文字，保留原声', 'Change text only. Keep the recording.')}
              aria-label={tr('校正文字', 'Correct text')}
              onClick={beginCorrection}
            >
              <Pencil size={14} />
              {tr('校正', 'Correct')}
              <span className="expanded-label">{tr('文字', 'text')}</span>
            </button>
          )}
          {align && !focusSuggestion && (
            <button className="retime-action" aria-label={tr('逐字对齐', 'Align words')} onClick={align}>
              {tr('对齐', 'Align')}
              <span className="expanded-label">{tr('字词', 'words')}</span>
            </button>
          )}
          {repair && !focusSuggestion && !(onlyGuarded && tokens[a].kind === 'word') && (
            <button onClick={repair} aria-label={tr('重新转写选区', 'Retranscribe selection')}>
              <AudioLines size={15} />
              <span className="retranscribe-label">{tr('重新转写', 'Retranscribe')}</span>
            </button>
          )}
          {focusSuggestion ? (
            <>
              <span className="ng-reason">{focusSuggestion.reason}</span>
              <button className="approve" onClick={() => review(focusSuggestion, 'apply')}>
                <Check size={16} />
                {tr('采纳', 'Accept')}
              </button>
              <button
                onClick={() => {
                  review(focusSuggestion, 'dismiss')
                  setSel(null)
                }}
              >
                {tr('忽略', 'Dismiss')}
              </button>
            </>
          ) : onlyGuarded ? (
            <span>
              {tokens[a].kind === 'word'
                ? tr('重叠发言，音频已锁定', 'Overlapping speech · Audio locked')
                : tr('未转写，已锁定', 'Protected')}
            </span>
          ) : (
            <>
              {a === b && tokens[a].keep && !tokens[a].deleted && (
                <button onClick={() => resetGap(a)}>{tr('还原时长', 'Reset gap')}</button>
              )}
              <button
                className="selection-edit"
                title={
                  restore
                    ? tr('恢复选中的音视频', 'Restore the selected media')
                    : tr('剪掉所选文字及对应音视频', 'Remove the selected words and matching media')
                }
                onClick={apply}
              >
                {restore ? <RotateCcw size={16} /> : <Scissors size={16} />}
                {restore ? tr('恢复', 'Restore') : tr('删除', 'Cut')} <kbd>⌫</kbd>
              </button>
            </>
          )}
          <button onClick={() => setSel(null)} aria-label={tr('取消选择', 'Clear selection')}>
            <X size={16} />
          </button>
        </div>
      )}
      {drop && (
        <span
          aria-hidden="true"
          className="drop-caret"
          style={{ left: drop.left, top: drop.top, height: drop.height }}
        />
      )}
      {!sel && !follow && playing && (
        <button
          className="follow"
          onClick={() => {
            setFollow(true)
            reveal(current, true)
          }}
        >
          <ChevronsDown size={16} />
          {tr('跟随播放', 'Follow playback')}
        </button>
      )}
    </main>
  )
})
