import { memo, useEffect, useMemo, useState } from 'react'
import {
  Clapperboard,
  Ear,
  UsersRound,
  BookA,
  Sparkles,
  Pause,
  MessageSquareMore,
  X,
  Scissors,
  ChartNoAxesColumn,
  ListMusic,
  Check,
  RotateCcw,
  ArrowUpRight,
  ScanText,
  AudioLines,
} from 'lucide-react'
import { defaultFillers, fillerWords, fillerKey, gapStatus, type Token, type Plan, fmt } from './edl'
import { tr, type Language } from './i18n'
import type { PauseSettings } from './autoPause'
import { nextDoubt } from './doubt'
import { editSummary } from './editSummary'
import {
  cachedQuickEditGuards,
  quickEditGuards,
  scheduleQuickEditGuards,
  selectedFiller,
  type CleanupGuards,
} from './rough'
import type { RoughOptions } from './RoughDialog'
import { slider } from './Timeline'
import type { Suggestion } from './ai'
interface Props {
  active?: boolean
  locale?: Language
  toolsLocked: boolean
  pauses: PauseSettings
  setPauses: (settings: PauseSettings) => void
  studio: (v: 'terms' | 'voices' | 'highlights' | 'background') => void
  rough: (options: RoughOptions) => void
  preview: (v: Set<number> | null) => void
  /** Select the next word that recognition was not sure about. */
  checkWord: () => void
  tokens: Token[]
  duration: number
  /** How many passages are much quieter than the rest. */
  quiet: number
  edited: Plan
  clear: (indices: number[]) => void
  shorten: (indices: number[], keep: number, threshold?: number) => void
  sample: boolean
  localRetakes?: boolean
  opened: boolean
  close: () => void
  ai: (v: 'retakes' | 'notes') => void
  suggestions: Suggestion[]
  review: (s: Suggestion, action: 'jump' | 'apply' | 'dismiss') => void
}
export const Tools = memo(function Tools({
  active = true,
  pauses: settings,
  setPauses,
  studio,
  toolsLocked,
  rough,
  preview,
  checkWord,
  tokens,
  duration,
  quiet,
  edited,
  clear,
  shorten,
  sample,
  localRetakes,
  opened,
  close,
  ai,
  suggestions,
  review,
}: Props) {
  const [enabled, setEnabled] = useState<string[]>([...defaultFillers])
  const [asyncGuards, setAsyncGuards] = useState<{
    tokens: readonly Token[]
    guards: CleanupGuards
  } | null>(null)
  const syncGuards = useMemo(() => {
    if (!active) return undefined
    return cachedQuickEditGuards(tokens) ?? (tokens.length < 1600 ? quickEditGuards(tokens) : undefined)
  }, [active, tokens])
  const guards = syncGuards ?? (asyncGuards?.tokens === tokens ? asyncGuards.guards : undefined)
  useEffect(() => {
    if (!active || guards) return
    return scheduleQuickEditGuards(tokens, (resolvedTokens, computed) => {
      setAsyncGuards({ tokens: resolvedTokens, guards: computed })
    })
  }, [active, guards, tokens])
  const doubts = useMemo(() => (active ? (nextDoubt(tokens, -1)?.count ?? 0) : 0), [active, tokens])
  const summary = active ? editSummary(duration, edited.total) : { original: '', removed: '', precise: '', edited: '' }
  const { threshold, keep } = settings
  const gaps = useMemo(
    () =>
      active
        ? tokens.flatMap((t, i) => (t.kind === 'pause' && !t.protected && !t.deleted ? [i] : []))
        : [],
    [active, tokens],
  )
  const shortened = useMemo(
    () => (active ? gaps.filter((i) => tokens[i].keep != null) : []),
    [active, gaps, tokens],
  )
  const { pauses, reviewGaps } = useMemo(() => {
    const pauses: number[] = [],
      reviewGaps: number[] = []
    if (!active || !guards) return { pauses, reviewGaps }
    for (const i of gaps) {
      if (guards.reserved[i]) continue
      const status = gapStatus(tokens[i], threshold, keep)
      if (status === 'ready') pauses.push(i)
      if (status === 'review') reviewGaps.push(i)
    }
    return { pauses, reviewGaps }
  }, [active, gaps, guards, tokens, threshold, keep])
  const uncertain = reviewGaps.some((i) => tokens[i].reviewBefore)
  const list = useMemo(() => {
    if (!active || !guards) return [] as [string, number[]][]
    const map = new Map<string, number[]>()
    const allowed = new Set(fillerWords)
    tokens.forEach((t, i) => {
      if (t.deleted || t.kind !== 'word') return
      const key = fillerKey(t)
      if (!selectedFiller(tokens, i, allowed, guards)) return
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(i)
    })
    return [...map.entries()].sort(
      ([a], [b]) => Number(defaultFillers.includes(b)) - Number(defaultFillers.includes(a)),
    )
  }, [active, tokens, guards])
  const words = useMemo(() => {
    if (!active || !guards) return []
    const ids = list.filter(([k]) => enabled.includes(k)).flatMap(([, entries]) => entries)
    if (!ids.length) return ids
    // Match Rough Cut's last-word safeguard even in an all-filler transcript.
    const cuts = new Set(ids)
    let last = -1
    for (const [i, t] of tokens.entries()) {
      if (t.kind !== 'word' || t.deleted || t.mediaOnly || t.protected || !/[\p{L}\p{N}]/u.test(t.text))
        continue
      if (!cuts.has(i)) return ids
      last = i
    }
    return ids.filter((i) => i !== last)
  }, [active, guards, list, enabled, tokens])
  const hasWords = useMemo(
    () => (active ? tokens.some((t) => t.kind === 'word' && !t.deleted && !t.mediaOnly) : false),
    [active, tokens],
  )
  if (!active)
    return <aside id="quick-edits" aria-label={tr('快捷剪辑', 'Quick edits')} />
  const mark = (indices: number[]) => ({
    onMouseEnter: () => preview(new Set(indices)),
    onMouseLeave: () => preview(null),
    onFocus: () => preview(new Set(indices)),
    onBlur: () => preview(null),
  })
  const chip = ([k, indices]: [string, number[]]) => (
    <button
      key={k}
      {...mark(indices)}
      aria-pressed={enabled.includes(k)}
      title={tr(indices.length + ' 处 · 点击切换', indices.length + ' matches · Toggle selection')}
      onClick={() => setEnabled((old) => (old.includes(k) ? old.filter((v) => v !== k) : [...old, k]))}
    >
      {k}
      <em>{indices.length}</em>
    </button>
  )
  const optional = list.filter(([k]) => !defaultFillers.includes(k))
  const basic = list.filter(([k]) => defaultFillers.includes(k))
  return (
    <>
      {opened && (
        <button
          className="overlay tools-cover"
          onClick={close}
          aria-label={tr('关闭工具', 'Close tools')}
        />
      )}
      <aside id="quick-edits" className={opened ? 'opened' : ''} aria-label={tr('快捷剪辑', 'Quick edits')}>
        <div className="tools-in">
          <div className="side-title">
            <button className="rough-start" disabled={!guards} onClick={() => rough({ threshold, keep, fillers: enabled })}>
              <Sparkles size={17} /> {tr('一键智能粗剪', 'AI Rough Cut')}
              <ArrowUpRight size={17} />
            </button>
            <button className="icon mobile-tools" onClick={close} aria-label={tr('关闭', 'Close')}>
              <X />
            </button>
          </div>
          <div className="studio-tools">
            <button disabled={toolsLocked || !hasWords} onClick={() => studio('terms')}>
              <BookA size={15} />
              {tr('自定义词库', 'Glossary')}
            </button>
            <button disabled={toolsLocked || !hasWords} onClick={() => studio('voices')}>
              <UsersRound size={15} />
              {tr('说话人', 'Speakers')}
            </button>
            <button disabled={toolsLocked || !hasWords} onClick={() => studio('highlights')}>
              <Clapperboard size={15} />
              {tr('精彩片段', 'Highlights')}
            </button>
          </div>
          {doubts > 0 && (
            <button
              className="batch check-words"
              title={tr(
                '识别时把握不大的字词带有波浪线，会依次选中。按空格试听，按回车改字，没听错就按两次回车',
                'Recognition was less certain about the underlined words. Press Space to listen and Enter to correct, or Enter twice if a word is right.',
              )}
              onClick={() => {
                checkWord()
                close()
              }}
            >
              <Ear size={16} />
              {tr(
                '核对 ' + doubts + ' 处可能听错的字词',
                'Check ' + doubts + (doubts === 1 ? ' doubtful word' : ' doubtful words'),
              )}
            </button>
          )}
          {quiet > 0 && (
            <button
              className="batch check-voices"
              title={tr(
                '可能是电视声或旁人说话，会在本机比较声音后列出，由你决定是否去掉',
                'Perhaps a television or people nearby. Compares the voices on this device and lets you decide.',
              )}
              onClick={() => studio('background')}
            >
              <AudioLines size={16} />
              {tr(
                '检查 ' + quiet + ' 段明显更轻的话',
                'Check ' + quiet + ' much quieter ' + (quiet === 1 ? 'passage' : 'passages'),
              )}
            </button>
          )}
          <div className="tool-card">
            <div className="tool-title">
              <span>
                <Pause size={15} fill="currentColor" />
              </span>
              <h3>{tr('全篇停顿', 'All pauses')}</h3>
              {shortened.length > 0 && (
                <button
                  className="reset-gaps"
                  title={tr('还原全部缩短的停顿', 'Restore shortened gaps')}
                  onClick={() => {
                    shorten(shortened, 0)
                    close()
                  }}
                >
                  <RotateCcw size={14} />
                  {tr('还原', 'Reset')}
                </button>
              )}
            </div>
            <details className="pause-settings">
              <summary>
                <span>{tr('停顿设置', 'Pause settings')}</span>
                <span>
                  &gt;{threshold.toFixed(1)}s → {keep}s
                </span>
              </summary>
              <p>
                {tr(
                  '同时用于删词和全篇缩短。删词时只检查剪口旁的静音。',
                  'Applies to cuts and full cleanup. Deleting words only checks nearby silence.',
                )}
              </p>
              <div className="threshold">
                <label htmlFor="threshold">{tr('停顿超过', 'Longer than')}</label>
                <output>{threshold.toFixed(1)} s</output>
              </div>
              <input
                type="range"
                id="threshold"
                min=".4"
                max="2"
                step=".1"
                style={slider(threshold, 0.4, 2)}
                value={threshold}
                onChange={(e) => setPauses({ threshold: +e.target.value, keep })}
              />
              <div className="keep-picker">
                <span>{tr('保留', 'Keep')}</span>
                <div>
                  {[0.2, 0.25, 0.3].map((v) => (
                    <button
                      key={v}
                      aria-pressed={keep === v}
                      onClick={() => setPauses({ threshold, keep: v })}
                    >
                      {v} s
                    </button>
                  ))}
                </div>
              </div>
            </details>
            <div className={reviewGaps.length ? 'gap-actions split-gaps' : 'gap-actions'}>
              <button
                className="batch"
                {...mark(pauses)}
                disabled={!pauses.length}
                onClick={() => {
                  preview(null)
                  shorten(pauses, keep, threshold)
                  close()
                }}
              >
                {pauses.length || reviewGaps.length ? (
                  <>
                    {!reviewGaps.length && <Scissors size={16} />}
                    {tr(
                      '缩短 ' + pauses.length + ' 处停顿',
                      'Shorten ' + pauses.length + (pauses.length === 1 ? ' gap' : ' gaps'),
                    )}
                  </>
                ) : (
                  tr('没有符合条件的停顿', 'No matching gaps')
                )}
              </button>
              {reviewGaps.length > 0 && (
                <button
                  className="batch check-gaps"
                  {...mark(reviewGaps)}
                  title={tr(
                    '长停顿和转写时间不确定的片段需逐段确认',
                    'Review long gaps and uncertain timestamps before shortening',
                  )}
                  aria-label={
                    uncertain
                      ? tr(
                          '试听 ' + reviewGaps.length + ' 处待确认停顿',
                          'Review gaps with uncertain timing',
                        )
                      : tr(
                          '试听 ' + reviewGaps.length + ' 处长停顿',
                          'Review ' +
                            reviewGaps.length +
                            (reviewGaps.length === 1 ? ' long gap' : ' long gaps'),
                        )
                  }
                  onClick={() => {
                    preview(null)
                    rough({ threshold, keep, fillers: [], reviewGaps: true })
                  }}
                >
                  {tr('试听 ' + reviewGaps.length + ' 处', 'Review ' + reviewGaps.length)}
                </button>
              )}
            </div>
          </div>
          <div className="tool-card filler-card">
            <div className="tool-title filler">
              <span>
                <MessageSquareMore size={17} />
              </span>
              <h3>{tr('删除语气词', 'Filler words')}</h3>
            </div>
            {basic.length > 0 && <div className="chips">{basic.map(chip)}</div>}
            {optional.length > 0 && (
              <div className="chips optional">
                <small>{tr('可选', 'Optional')}</small>
                {optional.map(chip)}
              </div>
            )}
            <button
              className="batch"
              {...mark(words)}
              disabled={!words.length}
              onClick={() => {
                preview(null)
                clear(words)
                close()
              }}
            >
              {words.length ? (
                <>
                  <Scissors size={16} />
                  {tr(
                    '删除 ' + words.length + ' 处语气词',
                    'Remove ' + words.length + (words.length === 1 ? ' filler' : ' fillers'),
                  )}
                </>
              ) : list.length ? (
                tr('请选择语气词', 'Select filler words')
              ) : (
                tr('没有可删除的语气词', 'No filler words found')
              )}
            </button>
          </div>
          <div className="tool-card ai-card">
            <div className="tool-title">
              <span>
                <Sparkles size={16} />
              </span>
              <h3>{tr('AI 助手', 'AI tools')}</h3>
              <small>
                {sample
                  ? tr('免密钥示例', 'Demo · No key')
                  : localRetakes
                    ? tr('本地 + 可选 Gemini', 'Local + optional Gemini')
                    : 'Gemini'}
              </small>
            </div>
            <button
              className="ai-link"
              disabled={!hasWords}
              onClick={() => {
                close()
                ai('retakes')
              }}
            >
              <ScanText size={16} />
              {localRetakes
                ? tr('本地查找重录', 'Find retakes locally')
                : tr('AI 标记重录与废话句', 'Find retakes')}
            </button>
            <button
              className="ai-link"
              disabled={!hasWords}
              onClick={() => {
                close()
                ai('notes')
              }}
            >
              <ListMusic size={17} />
              {tr('生成播客章节', 'Generate show notes')}
              {localRetakes && <small>Gemini</small>}
            </button>
            {/* Demo suggestions already have review actions beside the selected words. */}
            {!sample && suggestions.length > 0 && (
              <div className="suggestions">
                {suggestions.map((s) => (
                  <div key={s.start}>
                    <button
                      className="reason"
                      onClick={() => {
                        review(s, 'jump')
                        close()
                      }}
                    >
                      {fmt(tokens[s.start].start)}　{s.reason}
                    </button>
                    <div>
                      <button onClick={() => review(s, 'apply')}>
                        <Check size={14} />
                        {tr('采纳', 'Accept')}
                      </button>
                      <button onClick={() => review(s, 'dismiss')}>{tr('忽略', 'Dismiss')}</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="stats">
            <h3>
              <ChartNoAxesColumn size={18} />
              {tr('剪辑统计', 'Edit summary')}
            </h3>
            <div>
              {tr('原始时长', 'Original')}
              <span title={summary.original}>{fmt(duration, true)}</span>
            </div>
            <div>
              {tr('已剪去', 'Removed')}
              <span title={summary.precise}>{summary.removed}</span>
            </div>
            <div>
              {tr('剪辑后时长', 'Edited')}
              <strong title={summary.edited}>{fmt(edited.total, true)}</strong>
            </div>
          </div>
        </div>
      </aside>
    </>
  )
})
