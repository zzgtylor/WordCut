import { suggestEdges } from './acoustics'
import { useState, useMemo, useEffect, useRef } from 'react'
import { Minus, Plus, Repeat2, RotateCcw, Square } from 'lucide-react'
import { tr } from './i18n'
import { Modal } from './Modal'
import { message, ErrorNote } from './Dialogs'
import { buildPlan, fmt, type Arrangement } from './edl'
import { cutDetails, tuneCut, auditionAt } from './trim'
import { usePlayer } from './player'
import type { AudioSource } from './source'
import { slider } from './Timeline'

function EdgeWave({
  buffer,
  at,
  value,
  start,
}: {
  buffer: AudioSource
  at: number
  value: number
  start: boolean
}) {
  const [wave, setWave] = useState('')
  useEffect(() => {
    let active = true
    const rate = buffer.sampleRate,
      zero = Math.round((at - 0.35) * rate),
      stop = Math.round((at + 0.35) * rate)
    const lo = Math.max(0, zero),
      hi = Math.min(buffer.length, stop)
    setWave('')
    void buffer
      .read(lo, hi)
      .then((data) => {
        if (!active) return
        const peaks = new Float32Array(160)
        for (const c of data)
          for (let i = 0; i < c.length; i++) {
            const idx = Math.floor(((lo + i - zero) * peaks.length) / (stop - zero))
            peaks[idx] = Math.max(peaks[idx], Math.abs(c[i]))
          }
        const scale = 28 / Math.max(0.02, ...peaks)
        let path = ''
        peaks.forEach((p, i) => {
          const h = Math.max(0.65, p * scale)
          path += 'M' + (2 * i + 1) + ',' + (32 - h) + 'v' + 2 * h
        })
        setWave(path)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [buffer, at])
  const x = 160 + (value * 320) / 700
  return (
    <svg aria-hidden="true" viewBox="0 0 320 64" preserveAspectRatio="none" className="cut-wave">
      <path d={wave} stroke="#7359df" strokeWidth="1.5" />
      <rect x={start ? x : 0} width={start ? 320 - x : x} height="64" fill="#e0def3" opacity=".8" />
      <path d="M160,0V64" stroke="#514583" strokeDasharray="3 3" />
      <path d={'M' + x + ',0V64'} stroke="#e75250" strokeWidth="2.5" />
    </svg>
  )
}
function EdgeControl({
  start,
  at,
  buffer,
  min,
  max,
  value,
  change,
}: {
  start: boolean
  at: number
  buffer: AudioSource
  min: number
  max: number
  value: number
  change: (v: number) => void
}) {
  const title = start ? tr('移除起点', 'Cut start') : tr('移除终点', 'Cut end')
  const name = start ? tr('起点', 'Start') : tr('终点', 'End')
  return (
    <div className="edge-control">
      <div className="studio-row">
        <strong>{title}</strong>
        <output>
          {value > 0 ? '+' : ''}
          {value} ms
        </output>
      </div>
      <EdgeWave start={start} at={at} buffer={buffer} value={value} />
      <div className="edge-slider">
        <button
          disabled={value <= min}
          onClick={() => change(Math.max(min, value - 10))}
          aria-label={name + tr('提前 10 毫秒', ' 10 ms earlier')}
        >
          <Minus size={15} />
        </button>
        <input
          type="range"
          min={min}
          max={max}
          step={1}
          disabled={min === max}
          value={value}
          style={slider(value, min, Math.max(min + 1, max))}
          onChange={(e) => change(Number(e.target.value))}
          aria-label={title}
          aria-valuetext={value + ' ms'}
        />
        <button
          disabled={value >= max}
          onClick={() => change(Math.min(max, value + 10))}
          aria-label={name + tr('推后 10 毫秒', ' 10 ms later')}
        >
          <Plus size={15} />
        </button>
      </div>
      <small>{(at + value / 1000).toFixed(3)} s</small>
    </div>
  )
}

export function TrimDialog({
  doc,
  buffer,
  at,
  close,
  apply,
}: {
  doc: Arrangement
  buffer: AudioSource
  at: number
  close: () => void
  apply: (d: Arrangement, index: number) => void
}) {
  const { tokens } = doc
  const cuts = useMemo(() => cutDetails(tokens, buffer.duration), [tokens, buffer])
  const [index, setIndex] = useState(() =>
    cuts.reduce(
      (best, c, i) =>
        Math.min(Math.abs(at - c.start), Math.abs(at - c.end)) <
        Math.min(Math.abs(at - cuts[best].start), Math.abs(at - cuts[best].end))
          ? i
          : best,
      0,
    ),
  )
  const cut = cuts[index]
  const [left, setLeft] = useState(cut.left),
    [right, setRight] = useState(cut.right)
  const [error, setError] = useState('')
  const [radius, setRadius] = useState(1.2)
  const { next, plan } = useMemo(() => {
    const next = tuneCut(tokens, buffer.duration, index, left, right)
    return { next, plan: buildPlan(next, buffer.duration) }
  }, [tokens, buffer, index, left, right])
  const loop = useMemo(() => auditionAt(plan, index, radius), [plan, index, radius])
  const player = usePlayer(buffer, loop, setError)
  function play() {
    setError('')
    player.play(loop.clips[0].start, 1, loop, true)
  }
  useEffect(() => {
    if (player.playing) {
      if (loop.total) play()
      else player.pause()
    }
  }, [loop])
  const active = useRef<AbortController | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => () => active.current?.abort(), [])
  function stopAnalysis() {
    active.current?.abort()
    setBusy(false)
    setStatus('')
  }
  async function optimize() {
    stopAnalysis()
    const ctrl = (active.current = new AbortController())
    player.pause()
    setBusy(true)
    try {
      const result = await suggestEdges(doc, buffer, cut, ctrl.signal)
      if (ctrl.signal.aborted) return
      if (result.left !== cut.left || result.right !== cut.right) {
        setLeft(result.left)
        setRight(result.right)
        setStatus(
          tr(
            '已移到附近的低音量处，试听后点应用微调。',
            'Edges adjusted to nearby quiet audio. Preview before applying.',
          ),
        )
      } else
        setStatus(
          tr(
            '保留原剪口。没有足够的静音证据，或已有微调。',
            'Kept existing edges. No safer quiet point or already trimmed.',
          ),
        )
    } catch (e) {
      if (!ctrl.signal.aborted) setError(message(e))
    } finally {
      if (!ctrl.signal.aborted) setBusy(false)
    }
  }
  function select(i: number) {
    stopAnalysis()
    player.pause()
    setError('')
    setIndex(i)
    setLeft(cuts[i].left)
    setRight(cuts[i].right)
  }
  return (
    <Modal title={tr('剪口微调', 'Fine trim')} close={close} className="studio-panel trim-dialog">
      <label className="studio-field">
        {tr('选择剪口', 'Choose a cut')}
        <select value={index} onChange={(e) => select(Number(e.target.value))}>
          {cuts.map((c, i) => (
            <option key={i} value={i}>
              #{i + 1} · {fmt(c.nominalStart, true)} – {fmt(c.nominalEnd, true)}
            </option>
          ))}
        </select>
      </label>
      <p className="studio-hint">
        {tr(
          '紫色保留，灰色移除。拖动滑块或按方向键逐毫秒调整，＋ / − 每次 10 毫秒。',
          'Purple audio stays. Gray audio is removed. Arrow keys adjust by 1 ms and + / − by 10 ms.',
        )}
      </p>
      <div className="edge-pair">
        <EdgeControl
          start
          buffer={buffer}
          at={cut.nominalStart}
          value={left}
          change={(v) => {
            stopAnalysis()
            setLeft(v)
          }}
          min={cut.minIn}
          max={Math.min(250, cut.span, cut.span + right)}
        />
        <EdgeControl
          start={false}
          buffer={buffer}
          at={cut.nominalEnd}
          value={right}
          change={(v) => {
            stopAnalysis()
            setRight(v)
          }}
          min={Math.max(-250, -cut.span, left - cut.span)}
          max={cut.maxOut}
        />
      </div>
      <div className="studio-row trim-listen">
        <button
          type="button"
          className="btn"
          disabled={busy || left !== cut.left || right !== cut.right}
          onClick={optimize}
        >
          {busy ? tr('分析中…', 'Analyzing…') : tr('自动优化剪口', 'Optimize cut')}
        </button>
        <button
          className="btn audition"
          onClick={() => (player.playing ? player.pause() : play())}
          disabled={!loop.total}
        >
          {player.playing ? <Square size={16} /> : <Repeat2 size={16} />}
          {player.playing ? tr('停止循环', 'Stop loop') : tr('循环试听', 'Loop preview')}
        </button>
        <label className="studio-field">
          {tr('前后各', 'Each side')}
          <select value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
            {[0.6, 1.2, 2, 3].map((v) => (
              <option key={v} value={v}>
                {v} s
              </option>
            ))}
          </select>
        </label>
        <button
          className="link"
          onClick={() => {
            stopAnalysis()
            setLeft(0)
            setRight(0)
          }}
        >
          <RotateCcw size={14} />
          {tr('复位', 'Reset')}
        </button>
      </div>
      {status && (
        <p className="studio-hint" role="status">
          {status}
        </p>
      )}
      <p className="trim-total">
        {tr('移除 ', 'Removing ')}
        {(plan.cuts[index].end - plan.cuts[index].start).toFixed(3)} s ·{' '}
        {tr('剪后总时长 ', 'Edited duration ')}
        {plan.total.toFixed(3)} s
      </p>
      <ErrorNote error={error} />
      <div className="actions">
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        <button
          className="btn primary"
          disabled={(left === cut.left && right === cut.right) || !plan.total}
          onClick={() => {
            try {
              apply({ ...doc, tokens: next }, cut.first)
            } catch (e) {
              setError(message(e))
            }
          }}
        >
          {tr('应用微调', 'Apply trim')}
        </button>
      </div>
    </Modal>
  )
}
