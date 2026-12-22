import { InlineCorrection } from './InlineCorrection'
import { textOf } from './terms'
import type { ReactNode } from 'react'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { tr, type Language } from './i18n'
import type { Suggestion } from './ai'
import {
  memo,
  useState,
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
  Keyboard,
} from 'lucide-react'
import { doubtful } from './doubt'
import { fmt, lastBefore, type Token, paragraphs, needsSpace, type Paragraph, type History } from './edl'
import { findMatches, resumeMatch, stepMatch, type Sel } from './matches'
export type { Sel } from './matches'
export function bounds(sel: Sel) {
  return [Math.min(sel.anchor, sel.edge), Math.max(sel.anchor, sel.edge)]
}
export function span(a: number, b: number) {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i)
}
function Avatar({ index, demo }: { index: number; demo: boolean }) {
  if (!demo) return <span className={'initial color-' + (index % 4)}>{index + 1}</span>
  const girl = index === 0
  return (
    <svg className="avatar" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="24" fill={girl ? '#e7dcff' : '#ffe7c9'} />
      <g stroke="#292534" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
        {girl ? (
          <path
            fill="#37313c"
            d="M9 25C8 12 15 6 24 6c10 0 15 6 15 19 0 5 3 8 2 11-10 5-24 5-34 0-1-3 3-6 2-11Z"
          />
        ) : null}
        <path fill={girl ? '#a18aea' : '#719eb5'} d="M8 42q4-8 16-8t16 8a24 24 0 0 1-32 0Z" />
        <path fill="#ffdabf" d="M20 29h8v6q-3 5-8 0z" />
        <path fill="#ffdfc8" d="M12 21q-5-2-3 4 1 3 4 3 2 6 11 6t11-6q4 0 4-5-1-4-3-2C36 7 12 7 12 21Z" />
        {girl ? (
          <path fill="#37313c" d="M12 24C7 14 14 6 24 6s16 8 12 18c-3-3-4-8-6-10q-1 4-5 5l1-5q-4 6-14 7Z" />
        ) : (
          <path
            fill="#37313c"
            d="M12 23c-3-8-2-14 3-14 0-4 6-5 9-3 5-4 11 0 10 3 5 0 6 6 2 14l-2-7q-6 3-10-1-5 4-10 1Z"
          />
        )}
        <path d="M18 23v1m11-1v1" strokeWidth="2.3" />
        {girl ? (
          <path stroke="#f5a190" strokeWidth="2.5" d="m15 26 2 0m13 0h2" />
        ) : (
          <g fill="none">
            <circle cx="18" cy="23" r="4.3" />
            <circle cx="29" cy="23" r="4.3" />
            <path d="M22.5 23q1-1 2.5 0" />
          </g>
        )}
        <path d="M22 29q2 2 4-.5" fill="none" />
      </g>
    </svg>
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
          <Avatar index={row.speakerIndex} demo={demo} />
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
  moveClip?: (a: number, b: number, at: number) => void
  correct: () => void
  rename: (s: string) => void
  jump: { idx: number; focus?: true } | null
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
  openTools: () => void
  openHelp: () => void
  show: boolean
  setShow: (s: boolean) => void
}
const emptyHits = new Set<number>()
export function Transcript({
  editBar,
  locale,
  suggestions,
  review,
  rename,
  repair,
  align,
  onCorrect,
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
  openTools,
  openHelp,
  show,
  setShow,
}: Props) {
  const { tokens } = history
  const [search, setSearch] = useState(false)
  const [q, setQ] = useState('')
  const [match, setMatch] = useState(0)
  const [follow, setFollow] = useState(true)
  const input = useRef<HTMLInputElement>(null)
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
  const large = rows.length > 110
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
  const matches = useMemo(() => findMatches(tokens, q, show), [tokens, q, show])
  const hits = useMemo(
    () => (matches.length ? new Set(matches.flatMap((m) => span(m.anchor, m.edge))) : emptyHits),
    [matches],
  )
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
  }, [q, search])
  // Showing or hiding cuts must not send a long search back to the start.
  const keepPlace = useEffectEvent(() => selectMatch(Math.max(0, resumeMatch(matches, visited.current))))
  useEffect(() => {
    if (search) keepPlace()
  }, [show])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector('dialog[open]')) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setSearch(true)
        requestAnimationFrame(() => input.current?.select())
      }
      if (e.key === 'Escape') {
        drag.current = null
        setDrop(null)
        setInline(null)
        setQ('')
        setSearch(false)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const cycle = (step: 1 | -1) => {
    if (matches.length) selectMatch(stepMatch(matches, visited.current, step))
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
          <h2>{tr('转写文稿', 'Transcript')}</h2>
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
            onClick={() => (search ? hideSearch() : setSearch(true))}
          >
            <Search />
          </button>
          <button
            className="icon keyboard"
            aria-label={tr('快捷键', 'Keyboard shortcuts')}
            title={tr('快捷键', 'Keyboard shortcuts')}
            onClick={openHelp}
          >
            <Keyboard />
          </button>
          <i className="sep" />
          <button
            className="show-del"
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
            className="icon mobile-tools"
            aria-label={tr('快捷剪辑', 'Quick edits')}
            onClick={openTools}
          >
            <SlidersHorizontal />
          </button>
        </div>
      </div>
      {editBar}
      {search && (
        <div className="search-bar">
          <Search size={16} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tr('在文稿中查找', 'Search the transcript')}
            autoFocus
            ref={input}
            onKeyDown={(e) => {
              if (e.key === 'Enter') cycle(e.shiftKey ? -1 : 1)
              if (e.key === 'Escape') hideSearch()
            }}
          />
          <small>
            {matches.length ? (match % matches.length) + 1 : 0} / {matches.length}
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
          <button className="icon" aria-label={tr('关闭搜索', 'Close search')} onClick={hideSearch}>
            <X />
          </button>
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
        <div className="lines">
          {large ? (
            <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
              {virtual.getVirtualItems().map((v) => (
                <div
                  key={v.key}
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
            <button onClick={correct}>
              <Pencil size={14} /> {tr('校正文字', 'Correct word')}
            </button>
          )}
          {onCorrect && a !== b && !focusSuggestion && (
            <button aria-label={tr('校正文字', 'Correct text')} onClick={beginCorrection}>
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
              <button onClick={apply}>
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
}
