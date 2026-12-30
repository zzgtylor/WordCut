import { useEffect, useMemo, useRef, useState } from 'react'
import './roughDialog.css'
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Headphones,
  ListChecks,
  LoaderCircle,
  MessageCircle,
  Pause,
  Play,
  Repeat2,
  Sparkles,
} from 'lucide-react'
import { Modal } from './Modal'
import {
  buildPlan,
  edit,
  editedAt,
  fmt,
  needsSpace,
  sourceAt,
  type Edit,
  type History,
  type Plan,
  type Token,
} from './edl'
import { readKey, message } from './Dialogs'
import { tr } from './i18n'
import { alignmentHints } from './mandarinRepairs'
import {
  quotationMask,
  otherTake,
  roughAction,
  roughItems,
  selectRows,
  refreshSelection,
  type RoughItem,
} from './rough'
import { usePlayer } from './player'
import { VideoPreview } from './VideoPreview'
import type { Track } from './project'
import type { Suggestion } from './ai'

export type RoughOptions = { threshold: number; keep: number; fillers: string[]; reviewGaps?: boolean }
type Props = {
  options: RoughOptions
  current: Plan
  history: History
  track: Track
  demo: boolean
  initialSuggestions: Suggestion[]
  align?: (i: number) => string
  close: () => void
  apply: (action: Edit, count: number) => void
}
const PAGE_SIZE = 12
const rowKey = (r: RoughItem) => (r.alternate ? 'pair-' + Math.min(r.start, r.alternate.start) : r.id)
type ReviewFilter = 'all' | 'listen' | RoughItem['kind']

function context(tokens: Token[], index: number, direction: -1 | 1) {
  let body = ''
  for (let n = 1; n <= 5; n++) {
    const t = tokens[index + n * direction]
    if (!t || t.deleted || t.protected || t.kind !== 'word' || t.speaker !== tokens[index].speaker) break
    const [left, right] = direction < 0 ? [t.text, body] : [body, t.text]
    body =
      left +
      (needsSpace(left, right, direction < 0 ? tokens[index - n + 1].spaceBefore : t.spaceBefore)
        ? ' '
        : '') +
      right
    if (body.length > 25) break
  }
  if (body.length <= 25) return body
  return direction < 0 ? '…' + body.slice(-25) : body.slice(0, 25) + '…'
}

function excerpt(row: RoughItem, tokens: Token[], keep: number) {
  const t = tokens[row.start]
  if (row.kind === 'gap')
    return tr('停顿 ', 'Gap ') + (t.keep ?? t.end - t.start).toFixed(2) + ' s → ' + keep + ' s'
  return tokens
    .slice(row.start, row.end + 1)
    .filter((w) => w.kind === 'word')
    .reduce((s, w) => s + (needsSpace(s, w.text, w.spaceBefore) ? ' ' : '') + w.text, '')
}
export function RoughDialog({
  options,
  current,
  history,
  track,
  demo,
  initialSuggestions,
  align,
  close,
  apply,
}: Props) {
  const { tokens } = history
  const [suggestions, setSuggestions] = useState(initialSuggestions)
  const gapsOnly = !!options.reviewGaps
  const hints = useMemo(
    () => (gapsOnly || !align ? [] : alignmentHints(tokens, quotationMask(tokens))),
    [tokens, gapsOnly, !!align],
  )
  const [hint, setHint] = useState(0)
  const [swapped, setSwapped] = useState(new Set<string>())
  const [extra, setExtra] = useState(false)
  const standard = !gapsOnly && !extra
  const scan = useMemo(() => {
    const items = roughItems(tokens, suggestions, { ...options, moreChinese: !gapsOnly })
    if (gapsOnly) return { ordinary: items.filter((r) => r.kind === 'gap' && r.reviewFirst), more: [] }
    return { ordinary: items.filter((r) => !r.supplemental), more: items.filter((r) => r.supplemental) }
  }, [tokens, suggestions, options, gapsOnly])
  // The preview and the applied edit always come from the active review.
  // Preselected fillers and gaps can't sneak into a short-repeat edit.
  const rows = useMemo(
    () =>
      (extra ? scan.more : scan.ordinary).map((r) => (swapped.has(rowKey(r)) ? (otherTake(r) ?? r) : r)),
    [scan, extra, swapped],
  )
  const [checked, setChecked] = useState(() => selectRows(new Set(), rows, true))
  const [filter, setFilter] = useState<ReviewFilter>('all')
  const [review, setReview] = useState(gapsOnly)
  const [page, setPage] = useState(0)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [analyzed, setAnalyzed] = useState(false)
  const [before, setBefore] = useState(false)
  const [started, setStarted] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const proposal = useMemo(() => {
    const selected = rows.filter((r) => checked.has(r.id))
    const action = roughAction(selected, options.keep, {
      threshold: options.threshold,
      confirmedGaps: selected.filter((r) => r.kind === 'gap' && r.reviewFirst).map((r) => r.start),
      confirmedRepeats: selected.filter((r) => r.kind === 'repeat' && r.reviewFirst).map((r) => r.id),
      confirmedFillers: selected.filter((r) => r.kind === 'filler' && r.reviewFirst).map((r) => r.id),
    })
    const next = edit(history, action)
    return { selected, action, plan: next === history ? current : buildPlan(next.tokens, track.duration) }
  }, [rows, checked, history, current, track.duration, options.keep, options.threshold])
  const { plan, action, selected } = proposal
  const playback = before ? current : plan
  // This player shares only the immutable source with the editor. Closing the
  // dialog cancels its reads without moving the main playhead or creating a draft.
  const p = usePlayer(track.buffer, playback, setError)
  const progress = editedAt(playback, p.source)
  const count = selected.length
  const busy = !!status
  const changed = plan.total < current.total - 1e-7 && plan.total > 0 && count > 0
  const groups = [
    { key: 'repeat', name: tr('重复表达与重录', 'Repeats & retakes'), icon: Repeat2 },
    { key: 'filler', name: tr('语气词', 'Filler words'), icon: MessageCircle },
    { key: 'gap', name: tr('长停顿', 'Long gaps'), icon: Clock3 },
  ] as const
  const percent = current.total ? Math.round(100 * (1 - plan.total / current.total)) : 0
  const listen = rows.filter((r) => r.reviewFirst)
  const retakes = listen.filter((r) => r.kind === 'repeat').length
  const fillers = listen.filter((r) => r.kind === 'filler').length
  const gaps = listen.filter((r) => r.kind === 'gap').length
  const filtered =
    filter === 'all' ? rows : filter === 'listen' ? listen : rows.filter((r) => r.kind === filter)
  const selectable = filtered.some((r) => !r.reviewFirst)
  const allSelected = !filtered.some((r) => !r.reviewFirst && !checked.has(r.id))
  const steps = Math.ceil(filtered.length / PAGE_SIZE)
  const hasKey = !!readKey().trim()
  function toggleMore() {
    p.pause()
    setStarted(false)
    setBefore(false)
    setFilter('all')
    setPage(0)
    // Keep ordinary choices, but never restore a previously confirmed
    // extra take when opening this inspection again.
    if (extra) setChecked((prev) => selectRows(prev, rows, false))
    setExtra(!extra)
  }
  function choose(items: RoughItem[], include: boolean, individual = false) {
    p.pause()
    setBefore(false)
    setChecked((prev) => selectRows(prev, items, include, individual))
  }
  function switchTake(row: RoughItem) {
    const alternate = otherTake(row)
    if (!alternate) return
    p.pause()
    setBefore(true)
    // Consent applies to an exact interval, never to its neighbor.
    setChecked((prev) => selectRows(prev, [row, alternate], false))
    setSwapped((prev) => {
      const next = new Set(prev)
      const key = rowKey(row)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }
  function jump(row: RoughItem) {
    setStarted(true)
    // Audition the original gap even if its checkbox is already selected.
    const preview = row.reviewFirst ? current : plan
    setBefore(!!row.reviewFirst)
    const position = editedAt(preview, tokens[row.start].start)
    p.play(sourceAt(preview, Math.max(0, position - 1.6)), 1, preview)
  }
  function flip(original: boolean) {
    if (before === original) return
    setBefore(original)
    p.changePlan(original ? current : plan)
  }
  async function analyze() {
    const key = readKey().trim()
    if (controller.current || !key) return
    p.pause()
    setError('')
    setStatus(tr('正在查找重录…', 'Checking retakes…'))
    const ac = (controller.current = new AbortController())
    try {
      const ai = await import('./ai')
      ac.signal.throwIfAborted()
      const hits = await ai.detectRetakes(tokens, key, ac.signal, (s) => {
        if (!ac.signal.aborted) setStatus(s)
      })
      ac.signal.throwIfAborted()
      const merged = [...suggestions, ...hits]
      const next = roughItems(tokens, merged, options)
      setSwapped(new Set())
      setChecked(refreshSelection(rows, checked, next))
      setSuggestions(merged)
      setAnalyzed(true)
      setFilter('all')
      setPage(0)
      setBefore(false)
    } catch (e) {
      if (!ac.signal.aborted) setError(message(e))
    } finally {
      controller.current = null
      if (!ac.signal.aborted) setStatus('')
    }
  }
  const summary = demo
    ? tr('本地分析 · 免密钥示例', 'Local scan · Demo presets')
    : analyzed || suggestions.some((s) => !s.local)
      ? tr('本地分析 + Gemini 建议', 'Local scan + Gemini suggestions')
      : tr('本地分析 · 未上传文稿', 'Local scan · No upload')
  return (
    <Modal
      className="rough-dialog"
      title={gapsOnly ? tr('试听停顿', 'Review gaps') : tr('AI Rough Cut · 一键智能粗剪', 'AI Rough Cut')}
      close={close}
    >
      {!!align && hints.length > 0 && (
        <div className="timing-hint">
          <span>
            {tr(
              '疑似改口或重复词共用一段时间，已保留。进入逐字对齐会离开粗剪，当前勾选不会应用。',
              'Possible corrections or repeats share one timestamp. Kept for safety. Aligning leaves this preview without applying its choices.',
            )}
          </span>
          <select
            aria-label={tr('共用时间的文字', 'Shared timing')}
            value={hint}
            onChange={(e) => setHint(Number(e.target.value))}
          >
            {hints.map((n, k) => (
              <option key={n} value={k}>
                {fmt(tokens[n].start, true)} · {tokens[n].text.slice(0, 60)}
              </option>
            ))}
          </select>
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              const issue = align(hints[hint])
              if (issue) setError(issue)
            }}
          >
            {tr('逐字对齐', 'Align shared timing')}
          </button>
        </div>
      )}
      <div className="rough-summary">
        <div className="rough-time">
          <div>
            {tr('原始时长', 'Original')}
            <strong>{fmt(track.duration, true)}</strong>
          </div>
          <ArrowRight size={22} />
          <div>
            {tr('预计剪辑后时长', 'Estimated duration')}
            <strong>{fmt(plan.total, true)}</strong>
          </div>
          <b>
            {percent > 0
              ? '−' + percent + '%'
              : tr('省 ', 'Save ') + Math.max(0, current.total - plan.total).toFixed(1) + ' s'}
          </b>
        </div>
        <div className="rough-line">
          <span style={{ width: (100 * plan.total) / track.duration + '%' }} />
        </div>
        <div className="rough-sub">
          <span>{summary}</span>
          <span>
            {tr('当前 ', 'Current ')}
            {fmt(current.total, true)} · {tr('再省 ', 'Save ')}
            {(current.total - plan.total).toFixed(1)} s
          </span>
        </div>
      </div>
      {standard && (
        <>
          <div className="rough-categories">
            {groups.map(({ key, name, icon: Icon }) => {
              const group = rows.filter((r) => r.kind === key)
              const n = group.filter((r) => checked.has(r.id)).length
              const canAdd = group.some((r) => !r.reviewFirst && !checked.has(r.id))
              return (
                <button
                  key={key}
                  disabled={(!canAdd && !n) || busy}
                  aria-pressed={n === 0 ? false : n === group.length ? true : 'mixed'}
                  onClick={() => choose(group, canAdd)}
                >
                  <Icon size={17} />
                  <span>{name}</span>
                  <strong>{n === group.length ? n : n + '/' + group.length}</strong>
                  <i>{n > 0 && (n === group.length ? <Check size={13} /> : '−')}</i>
                </button>
              )
            })}
          </div>
          <div className="rough-hint">
            {rows.length
              ? tr(
                  '超过 ' + options.threshold + ' 秒的停顿可缩短到 ' + options.keep + ' 秒。',
                  'Shorten gaps over ' + options.threshold + ' s to ' + options.keep + ' s.',
                )
              : scan.more.length
                ? null
                : tr(
                    '没有找到可粗剪的片段。可调整停顿阈值或语气词选择。',
                    'No matching edits. Adjust the gap threshold or filler selection.',
                  )}
          </div>
        </>
      )}
      {track.partial && (
        <div className="rough-protected">
          {tr(
            `仅分析前 ${fmt(track.partial.seconds)}，剩余素材完整保留。`,
            `Only the first ${fmt(track.partial.seconds)} was analyzed. The rest stays intact.`,
          )}
        </div>
      )}
      {scan.more.length > 0 && (
        <div className="rough-cloud">
          <small>
            {extra
              ? tr(
                  '重复可能是有意的，请先试听。这里只剪逐条勾选的片段，返回会清空本次补查的勾选。',
                  'Listen for intentional repetition. Only takes checked here will be cut. Going back clears these checks.',
                )
              : tr('还有相邻的中文短重复，可单独试听。', 'Review adjacent Chinese repeats separately.')}
          </small>
          <button disabled={busy} onClick={toggleMore}>
            {extra
              ? tr('返回常规粗剪', 'Back to rough cut')
              : tr(
                  '补查 ' + scan.more.length + ' 处短重复',
                  'Check ' +
                    scan.more.length +
                    ' more short ' +
                    (scan.more.length === 1 ? 'repeat' : 'repeats'),
                )}
          </button>
        </div>
      )}
      {!extra && listen.length > 0 && (
        <div className="rough-caution">
          <span>
            {retakes > 0 &&
              tr(
                `${retakes} 处疑似重录可能是有意重复。请试听后逐条勾选。`,
                `${retakes} possible ${retakes === 1 ? 'retake' : 'retakes'} may be intentional. Listen and select individually.`,
              )}
            {fillers > 0 &&
              tr(
                `${fillers} 处语气词时间或识别不确定，请试听后逐条勾选。`,
                ` ${fillers} uncertain filler ${fillers === 1 ? 'word' : 'words'}. Listen and select individually.`,
              )}
            {gaps > 0 &&
              tr(
                `${gaps} 段停顿较长或时间不确定，可能含人声或音乐。请试听后逐段勾选。`,
                ` ${gaps} ${gaps === 1 ? 'gap' : 'gaps'} with long or uncertain timing may contain speech or music. Listen and select individually.`,
              )}
          </span>
          {!gapsOnly && (
            <button
              onClick={() => {
                setFilter('listen')
                setPage(0)
                setReview(true)
              }}
            >
              {retakes || fillers ? tr('逐条试听', 'Check suggestions') : tr('逐段检查', 'Check gaps')}
            </button>
          )}
        </div>
      )}
      {standard &&
        !demo &&
        hasKey &&
        !analyzed &&
        tokens.some((t) => t.kind === 'word' && !t.deleted && !t.protected) && (
          <div className="rough-cloud">
            {busy ? (
              <span role="status">
                <LoaderCircle className="spin" size={16} />
                {status}
              </span>
            ) : (
              <>
                <small>
                  {tr(
                    '仅向 Google 发送保留文字与编号，可能计费。',
                    'Send kept text and IDs to Google. Charges may apply.',
                  )}
                </small>
                <button onClick={analyze}>
                  <Sparkles size={14} />
                  {tr('用 Gemini 补查重录', 'Check with Gemini')}
                </button>
              </>
            )}
          </div>
        )}
      {(extra || review) && rows.length > 0 && (
        <section className="rough-review">
          <div className="rough-pages">
            <b>
              {tr('已选 ', 'Selected ')}
              {count}/{rows.length}
            </b>
            {standard && (
              <select
                aria-label={tr('筛选修改', 'Filter edits')}
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value as ReviewFilter)
                  setPage(0)
                }}
              >
                <option value="all">{tr('全部修改', 'All edits')}</option>
                {groups.map(
                  (g) =>
                    rows.some((r) => r.kind === g.key) && (
                      <option key={g.key} value={g.key}>
                        {g.name}
                      </option>
                    ),
                )}
                {listen.length > 0 && <option value="listen">{tr('待试听', 'Listen first')}</option>}
              </select>
            )}
            {selectable && (
              <button disabled={busy} onClick={() => choose(filtered, !allSelected)}>
                {filter === 'all'
                  ? allSelected
                    ? tr('全不选', 'Deselect all')
                    : tr('全选', 'Select all')
                  : allSelected
                    ? tr('取消此类', 'Clear group')
                    : tr('选择此类', 'Select group')}
              </button>
            )}
            {steps > 1 && (
              <>
                <button
                  aria-label={tr('上一页', 'Previous')}
                  disabled={!page}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                {page + 1}/{steps}
                <button
                  disabled={page + 1 >= steps}
                  aria-label={tr('下一页', 'Next')}
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight size={16} />
                </button>
              </>
            )}
          </div>
          <div className="rough-list" key={filter + page}>
            {filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((r) => {
              const text = excerpt(r, tokens, options.keep)
              return (
                <div key={rowKey(r)} className={checked.has(r.id) ? '' : 'skipped'}>
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={checked.has(r.id)}
                      aria-label={
                        r.reviewFirst && r.kind === 'repeat'
                          ? tr(
                              '试听并确认 ' + fmt(tokens[r.start].start, true) + ' 的重录',
                              'Review retake at ' + fmt(tokens[r.start].start, true),
                            )
                          : r.reviewFirst && r.kind === 'filler'
                            ? tr(
                                '试听并确认 ' + fmt(tokens[r.start].start, true) + ' 的语气词',
                                'Review filler at ' + fmt(tokens[r.start].start, true),
                              )
                            : r.reviewFirst
                              ? tr(
                                  '缩短 ' + fmt(tokens[r.start].start, true) + ' 的停顿',
                                  'Shorten gap at ' + fmt(tokens[r.start].start, true),
                                )
                              : undefined
                      }
                      onChange={(e) => choose([r], e.target.checked, true)}
                    />
                    <span>
                      <strong>
                        <span aria-hidden="true">{context(tokens, r.start, -1)}</span>
                        <span className="rough-mark">{text}</span>
                        <span aria-hidden="true">{context(tokens, r.end, 1)}</span>
                      </strong>
                      <small>
                        {groups.find((g) => g.key === r.kind)?.name} · {r.reason}
                      </small>
                    </span>
                  </label>
                  <div className="rough-list-controls">
                    {r.restartScope && r.alternate ? (
                      <select
                        disabled={busy}
                        aria-label={
                          tr('重录剪辑范围 ', 'Restart cut scope at ') +
                          fmt(tokens[Math.max(r.start, r.alternate.start)].start, true)
                        }
                        value={r.start < r.alternate.start ? 'take' : 'cue'}
                        onChange={() => switchTake(r)}
                      >
                        <option value="cue">{tr('只剪指令', 'Cue only')}</option>
                        <option value="take">{tr('连同上一句', 'Include take')}</option>
                      </select>
                    ) : (
                      r.alternate && (
                        <select
                          disabled={busy}
                          aria-label={
                            tr('选择要剪的一遍 ', 'Which take to cut at ') +
                            fmt(tokens[Math.min(r.start, r.alternate.start)].start, true)
                          }
                          value={r.start < r.alternate.start ? 'first' : 'second'}
                          onChange={() => switchTake(r)}
                        >
                          <option value="first">{tr('剪前一遍', 'Cut first')}</option>
                          <option value="second">{tr('剪后一遍', 'Cut second')}</option>
                        </select>
                      )
                    )}
                    <button
                      disabled={busy}
                      aria-label={tr('试听此处 ', 'Play here ') + fmt(tokens[r.start].start, true)}
                      onClick={() => jump(r)}
                    >
                      <Play size={13} />
                      {fmt(tokens[r.start].start, true)}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}
      {track.video && started && <VideoPreview track={track} p={p} plan={playback} compact />}
      {started && (
        <div className="rough-play">
          <div>
            <button disabled={busy} aria-pressed={before} onClick={() => flip(true)}>
              {tr('剪前', 'Before')}
            </button>
            <button disabled={busy} aria-pressed={!before} onClick={() => flip(false)}>
              {tr('剪后', 'After')}
            </button>
          </div>
          <input
            disabled={busy}
            aria-label={tr('试听进度', 'Preview position')}
            type="range"
            min={0}
            max={playback.total}
            step={0.01}
            value={progress}
            onChange={(e) => p.seek(sourceAt(playback, +e.target.value))}
          />
          <time>{fmt(progress, true)}</time>
        </div>
      )}
      {error && (
        <p role="alert" className="rough-error">
          {error}
        </p>
      )}
      <div className="rough-actions">
        <button
          className="btn"
          disabled={!playback.total || busy}
          onClick={() => {
            setStarted(true)
            p.toggle()
          }}
        >
          {p.playing ? <Pause size={15} /> : <Headphones size={16} />}
          {p.playing ? tr('暂停试听', 'Pause') : tr('试听剪辑效果', 'Preview cut')}
        </button>
        {standard && (
          <button
            className="btn"
            aria-expanded={review}
            disabled={!rows.length}
            onClick={() => setReview(!review)}
          >
            <ListChecks size={16} />
            {review ? tr('收起修改', 'Hide edits') : tr('检查修改', 'Review edits')}
          </button>
        )}
        <button
          className="btn primary"
          disabled={!changed || busy}
          onClick={() => {
            p.pause()
            apply(action, count)
          }}
        >
          <Check size={16} />
          {extra
            ? tr('剪掉已选片段', 'Cut selected takes')
            : count < rows.length
              ? tr('应用已选', 'Apply selected')
              : tr('全部应用', 'Apply all')}
        </button>
      </div>
    </Modal>
  )
}
