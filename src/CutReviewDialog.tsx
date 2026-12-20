import { useEffect, useState, useMemo, useRef } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Headphones,
  Play,
  RotateCcw,
  Square,
  AudioLines,
} from 'lucide-react'
import './cutReview.css'
import { tr } from './i18n'
import { Modal } from './Modal'
import { ErrorNote, message } from './Dialogs'
import { buildPlan, fmt, editedAt, type Plan, type Arrangement } from './edl'
import { type Track } from './project'
import { VideoPreview } from './VideoPreview'
import { usePlayer } from './player'
import { cutDetails } from './trim'
import { textOf } from './terms'
import { reviewClip, applyReview, scanEdges, type Decision, type Suggestions } from './cutReview'

export function CutReviewDialog({
  doc,
  track,
  close,
  apply,
}: {
  doc: Arrangement
  track: Track
  close: () => void
  apply: (d: Arrangement, i: number) => void
}) {
  const cuts = useMemo(() => cutDetails(doc.tokens, track.duration), [doc, track.duration])
  const [index, setIndex] = useState(0)
  const [decisions, setDecisions] = useState(new Map<number, Decision>())
  const [tips, setTips] = useState<Suggestions>(new Map())
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [scanning, setScanning] = useState<number | null>(null)
  const scan = useRef<AbortController | null>(null)
  useEffect(() => () => scan.current?.abort(), [])
  const [listening, setListening] = useState<'original' | 'cut' | 'sequence' | null>(null)
  const [monitor, setMonitor] = useState<Plan>()
  const preview = useMemo(() => {
    // Only estimated handles are auditioned. All groups keep their original
    // index throughout the review, including ones marked to restore.
    const selected = new Map<number, Decision>()
    for (const i of tips.keys()) selected.set(i, 'accept')
    return buildPlan(applyReview(doc, selected, tips).tokens, track.duration)
  }, [doc, tips, track.duration])
  const p = usePlayer(track.buffer, monitor ?? preview, (s) => {
    setListening(null)
    setError(s)
  })
  const count = cuts.length,
    cut = cuts[index],
    group = doc.tokens[cut.first]
  const action = decisions.get(index),
    proposal = tips.get(index)
  const restored = Array.from(decisions.values()).filter((v) => v === 'restore').length
  const busy = scanning !== null
  const words = useMemo(
    () => textOf(doc.tokens, cut.first, Math.min(cut.first + 24, cut.last)).slice(0, 140),
    [doc, cut],
  )
  function stop() {
    p.pause()
    setListening(null)
  }
  function navigate(n: number) {
    stop()
    setError('')
    setStatus('')
    setMonitor(undefined)
    setIndex(n)
  }
  function listen(n: number, mode: 'sequence' | 'original' | 'cut') {
    const audition = reviewClip(doc, n, mode === 'original', preview)
    if (!audition.total) return
    setStatus('')
    setError('')
    setListening(mode)
    setMonitor(audition)
    setIndex(n)
    p.play(audition.clips[0].start, 1, audition, false, () => {
      if (mode === 'sequence' && n + 1 < count) {
        listen(n + 1, mode)
        return
      }
      setListening(null)
      if (mode === 'sequence') setStatus(tr('剪口已全部播完。', 'Review playback finished.'))
    })
  }
  function decide(choice?: Decision) {
    const next = new Map(decisions)
    if (choice) next.set(index, choice)
    else next.delete(index)
    setDecisions(next)
    const nextIndex = choice && index < count - 1 ? index + 1 : index
    if (listening === 'sequence' && nextIndex > index) listen(nextIndex, 'sequence')
    else navigate(nextIndex)
  }
  function cancelScan() {
    scan.current?.abort()
    scan.current = null
    setScanning(null)
    setStatus(tr('已取消，原剪口不变。', 'Scan cancelled. Existing cuts kept.'))
  }
  async function optimize() {
    const ctl = new AbortController()
    scan.current = ctl
    navigate(index)
    setScanning(0)
    try {
      const proposals = await scanEdges(doc, track.buffer, ctl.signal, setScanning)
      if (ctl.signal.aborted) return
      for (const i of decisions.keys()) proposals.delete(i)
      const pending = proposals.size
      const first = proposals.keys().next().value
      for (const [i, tip] of tips) if (decisions.get(i) === 'accept') proposals.set(i, tip)
      setTips(proposals)
      if (first !== undefined) setIndex(first)
      setStatus(
        pending
          ? tr(
              '找到 ' + pending + ' 处可试听的建议，需逐条接受。',
              pending + ' suggested. Accept individually to apply.',
            )
          : tr('没有更稳妥的分界，保留现状。', 'No safer edges found for pending cuts.'),
      )
    } catch (e) {
      if (!ctl.signal.aborted) setError(message(e))
    } finally {
      if (scan.current === ctl) {
        scan.current = null
        setScanning(null)
      }
    }
  }
  function finish() {
    stop()
    try {
      const next = applyReview(doc, decisions, tips)
      if (next === doc) close()
      else apply(next, cut.first)
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <Modal className="studio-panel cut-review" title={tr('复核剪口', 'Review cuts')} close={close}>
      <p className="studio-hint">
        {tr(
          '连播试听各剪口和微调建议。应用后可在主界面听到所有恢复和已接受的调整。跳过的剪口保持原状。',
          'Play through cuts and proposed edges. Apply to hear restorations and accepted changes together in the editor. Skipped cuts stay as they were.',
        )}
      </p>
      <div className="review-top">
        <button
          className="icon"
          disabled={busy || !index}
          aria-label={tr('上一剪口', 'Previous cut')}
          onClick={() => navigate(index - 1)}
        >
          <ChevronLeft />
        </button>
        <b className="review-index">
          {index + 1} / {count}
        </b>
        <button
          className="icon"
          disabled={busy || index === count - 1}
          aria-label={tr('下一剪口', 'Next cut')}
          onClick={() => navigate(index + 1)}
        >
          <ChevronRight />
        </button>
        <span className="review-count">
          {tr('已复核 ' + decisions.size + ' / ' + count, decisions.size + ' of ' + count + ' reviewed')} ·{' '}
          {tr('还原 ', 'Restore ')}
          {restored}
        </span>
      </div>
      <progress
        className="review-progress"
        max={count}
        value={decisions.size}
        aria-label={tr('复核进度', 'Review progress')}
      />
      <div className="review-card" aria-live="polite">
        <div>
          <time>
            {fmt(cut.start, true)} – {fmt(cut.end, true)}
          </time>
          <span>
            {group.waveCut
              ? tr('波形剪辑', 'Waveform cut')
              : group.keep && !group.deleted
                ? tr('缩短停顿', 'Shortened gap')
                : tr('删除', 'Removed')}{' '}
            · {(cut.end - cut.start).toFixed(3)} s
          </span>
        </div>
        <p>
          {words || tr('未标注文字的音频', 'Unlabelled audio')}
          {cut.last - cut.first >= 25 ? '…' : ''}
        </p>
        {proposal && (
          <div className="review-proposal">
            {tr('试听微调', 'Preview adjustment')} +{proposal.left} ms / {proposal.right} ms
            <button
              className="link"
              disabled={busy}
              onClick={() => {
                const next = new Map(tips)
                next.delete(index)
                setTips(next)
                if (action === 'accept') decide()
                else navigate(index)
              }}
            >
              {tr('撤回建议', 'Discard suggestion')}
            </button>
          </div>
        )}
        <strong>
          {action === 'accept'
            ? tr('已接受', 'Accepted')
            : action === 'restore'
              ? tr('将恢复此处原声和画面', 'Will restore original media')
              : tr('待复核', 'Pending')}
        </strong>
        {action && (
          <button className="link" disabled={busy} onClick={() => decide()}>
            {tr('撤销决定', 'Clear decision')}
          </button>
        )}
      </div>
      {track.video && monitor && <VideoPreview key={index} track={track} p={p} plan={monitor} compact />}
      <progress
        className="review-progress"
        aria-label={tr('试听进度', 'Playback progress')}
        max={monitor?.total || 1}
        value={monitor ? editedAt(monitor, p.source) : 0}
      />
      <div className="review-line">
        <button
          className="btn sequence"
          disabled={busy || !preview.total}
          onClick={() => (listening === 'sequence' ? stop() : listen(index, 'sequence'))}
        >
          {listening === 'sequence' ? <Square size={14} /> : <Play size={14} />}
          {listening === 'sequence' ? tr('停止连播', 'Stop sequence') : tr('从此处连播', 'Play through')}
        </button>
        {(['cut', 'original'] as const).map((mode) => (
          <button
            key={mode}
            className="btn"
            disabled={busy || (mode === 'cut' && !preview.total)}
            onClick={() => (listening === mode ? stop() : listen(index, mode))}
          >
            {listening === mode ? <Square size={14} /> : <Headphones size={15} />}
            {listening === mode
              ? tr('停止试听', 'Stop listening')
              : mode === 'cut'
                ? tr('试听剪后', 'Listen to cut')
                : tr('试听原声', 'Listen to original')}
          </button>
        ))}
      </div>
      <div className="review-line decisions">
        <button className="btn" disabled={busy} onClick={() => decide('accept')}>
          <Check size={16} />
          {tr('接受剪口', 'Accept cut')}
        </button>
        <button className="btn" disabled={busy} onClick={() => decide('restore')}>
          <RotateCcw size={16} />
          {tr('恢复原片', 'Restore audio')}
        </button>
      </div>
      <button
        className="link review-scan"
        disabled={!busy && decisions.size === count}
        onClick={busy ? cancelScan : optimize}
      >
        <AudioLines size={15} />
        {busy
          ? tr('停止分析', 'Cancel scan') + ' · ' + scanning + ' / ' + count
          : tr('为待复核剪口建议更安静的分界', 'Suggest quieter edges')}
      </button>
      <div role="status" className="review-status">
        {status}
      </div>
      <ErrorNote error={error} />
      <div className="actions">
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        <button className="btn primary" disabled={busy || !decisions.size} onClick={finish}>
          {tr('应用复核', 'Apply review')}
        </button>
      </div>
    </Modal>
  )
}
