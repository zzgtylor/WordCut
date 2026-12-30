import { useEffect, useMemo, useState } from 'react'
import { Headphones, Square, AudioLines, RotateCcw } from 'lucide-react'
import { type Arrangement } from './edl'
import { tr } from './i18n'
import type { AudioSource } from './source'
import { usePlayer } from './player'
import { Modal } from './Modal'
import { message, ErrorNote } from './Dialogs'
import { readEnvelope } from './acoustics'
import { applyTiming, limits, movePoint, refine, type Part } from './textTiming'
import { slider } from './Timeline'

function wave(samples: Float32Array | undefined, start: number, end: number) {
  if (!samples?.length) return ''
  const columns = 320
  let path = ''
  for (let i = 0; i < columns; i++) {
    const lo = Math.floor(start + ((end - start) * i) / columns)
    const hi = Math.ceil(start + ((end - start) * (i + 1)) / columns)
    let y = 0
    for (let j = lo; j < hi; j++) y = Math.max(y, samples[j] ?? 0)
    const height = Math.max(0.5, Math.round(30 * Math.min(1, Math.sqrt(y))))
    path += 'M' + (i + 0.5) + ',' + (32 - height) + 'v' + height * 2
  }
  return path
}

const listenPlan = (start: number, end: number) => ({
  clips: [{ start, end, offset: 0 }],
  cuts: [],
  total: end - start,
})

export function TimingDialog({
  initial,
  doc,
  buffer,
  a,
  b,
  apply,
  close,
}: {
  initial: Part[]
  doc: Arrangement
  buffer: AudioSource
  a: number
  b: number
  apply: (next: Arrangement, selectOffset?: number) => void
  close: () => void
}) {
  const [parts, setParts] = useState(initial)
  const [unit, setUnit] = useState(0)
  const [peaks, setPeaks] = useState<Float32Array | null>()
  const [draft, setDraft] = useState<string>()
  const [error, setError] = useState('')
  const [pair, setPair] = useState(false)
  const start = initial[0].start,
    end = initial.at(-1)!.end
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void readEnvelope(buffer, start, end, 5, signal).then(
      (x) => {
        if (!signal.aborted) setPeaks(x ?? null)
      },
      () => {
        if (!signal.aborted) setPeaks(null)
      },
    )
    return () => controller.abort()
  }, [buffer, start, end])
  const i = Math.min(unit, parts.length - 2)
  const left = parts[i],
    right = parts[i + 1],
    focus = parts[unit]
  const { min, max } = limits(parts, i)
  const value = left.end
  const invalid =
    draft !== undefined &&
    (draft === '' ||
      !Number.isFinite(Number(draft)) ||
      Number(draft) < min ||
      Number(draft) > max ||
      Math.abs(Number(draft) * 1000 - Math.round(Number(draft) * 1000)) > 1e-6)
  const drawing = useMemo(
    () => wave(peaks ?? undefined, (left.start - start) * 200, (right.end - start) * 200),
    [peaks, start, left.start, right.end],
  )
  const marker = (t: number) => (320 * (t - left.start)) / (right.end - left.start)
  const p = usePlayer(buffer, listenPlan(focus.start, focus.end), setError)
  const snapped = useMemo(() => refine(initial, peaks ?? undefined), [initial, peaks])
  function choose(n: number, next = parts) {
    p.pause()
    setError('')
    setDraft(undefined)
    setUnit(n)
    setParts(next)
  }
  function change(input: string) {
    p.pause()
    setError('')
    setDraft(input)
    const x = Number(input)
    if (input !== '' && x >= min && x <= max && Math.abs(x * 1000 - Math.round(x * 1000)) <= 1e-6)
      setParts(movePoint(parts, i, x))
  }
  function listen(both: boolean) {
    const stop = p.playing && pair === both
    return (
      <button
        className="btn"
        disabled={invalid}
        onClick={() => {
          if (stop) {
            p.pause()
            return
          }
          setPair(both)
          setError('')
          const plan = both ? listenPlan(left.start, right.end) : listenPlan(focus.start, focus.end)
          p.play(plan.clips[0].start, 1, plan)
        }}
      >
        {stop ? <Square size={14} /> : <Headphones size={15} />}
        {stop
          ? tr('停止试听', 'Stop listening')
          : both
            ? tr('试听相邻两项', 'Listen to pair')
            : tr('试听单项', 'Listen to unit')}
      </button>
    )
  }
  return (
    <Modal className="studio-panel timing-dialog" title={tr('逐字对齐', 'Align words')} close={close}>
      <p className="studio-hint">
        {tr(
          '选一个字或词，试听后调整分界。新拆分的时间为估算，翻译字幕可能与原声不符。应用后再选字删除，原音不会自动剪掉。',
          'Pick a unit and listen before moving its boundary. Split times are estimates, especially for translations. Apply to edit smaller units. No audio is cut here.',
        )}
      </p>
      <div className="timing-units">
        {parts.map((part, n) => (
          <button key={n} className="timing-unit" aria-pressed={n === unit} onClick={() => choose(n)}>
            {part.text}
            <small>{part.start.toFixed(3)}</small>
          </button>
        ))}
      </div>
      <div className="timing-pair">
        <b>{left.text}</b>
        <span>
          {i + 1} / {parts.length - 1}
        </span>
        <b>{right.text}</b>
      </div>
      <svg className="timing-wave" viewBox="0 0 320 64" preserveAspectRatio="none" aria-hidden="true">
        <rect
          fill="#eeeaff"
          x={marker(focus.start)}
          width={marker(focus.end) - marker(focus.start)}
          height={64}
        />
        <path d={drawing} stroke="#7262cc" strokeWidth=".8" />
        <path d={'M' + marker(value) + ' 0v64'} stroke="#cc4d28" strokeWidth="1.35" />
      </svg>
      <input
        aria-label={tr('拖动分界', 'Move boundary')}
        type="range"
        min={min}
        max={Math.max(min, max)}
        step={0.001}
        value={value}
        disabled={min >= max}
        style={slider(value, min, Math.max(min + 0.001, max))}
        onChange={(e) => change(e.target.value)}
      />
      <div className="timing-pair">
        <span>{left.start.toFixed(3)} s</span>
        <span>{right.end.toFixed(3)} s</span>
      </div>
      <div className="studio-field">
        <label>
          {tr('分界（秒）', 'Boundary in seconds')}{' '}
          <input
            type="number"
            min={min}
            max={max}
            step={0.001}
            disabled={min >= max}
            aria-invalid={invalid}
            value={draft ?? value.toFixed(3)}
            onChange={(e) => change(e.target.value)}
          />
        </label>
        <button
          className="link"
          disabled={!peaks || snapped === initial || parts === snapped}
          onClick={() => choose(unit, snapped)}
          title={tr('用低音量点重新估算全部分界', 'Re-estimate all boundaries at quieter points')}
        >
          <AudioLines size={15} />
          {tr('按波形重新估算', 'Snap all to dips')}
        </button>
        <button className="link" onClick={() => choose(unit, initial)}>
          <RotateCcw size={14} />
          {tr('重置', 'Reset')}
        </button>
      </div>
      {invalid && (
        <ErrorNote
          error={
            tr('请输入范围内的时间，最多三位小数。', 'Use up to three decimals within the range.') +
            ' ' +
            min +
            ' – ' +
            max +
            ' s'
          }
        />
      )}
      {peaks === null && (
        <p className="studio-hint">
          {tr(
            '无法读取独立声道的波形。可试听并手动调整。',
            'Separate channel peaks unavailable. Listen and adjust manually.',
          )}
        </p>
      )}
      {peaks === undefined && <p className="studio-hint">{tr('正在读取波形…', 'Reading audio…')}</p>}
      <div className="studio-row timing-listen">
        {listen(false)}
        {listen(true)}
      </div>
      <ErrorNote error={error} />
      <div className="actions">
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        {parts.length > 1 && (
          <button
            className="btn"
            disabled={invalid}
            onClick={() => {
              try {
                apply(applyTiming(doc, a, b, parts), unit)
              } catch (e) {
                setError(message(e))
              }
            }}
          >
            {tr(`拆分并选中「${focus.text}」`, `Split & select “${focus.text}”`)}
          </button>
        )}
        <button
          className="btn primary"
          disabled={invalid || (parts === initial && parts.length === b - a + 1)}
          onClick={() => {
            try {
              apply(applyTiming(doc, a, b, parts))
            } catch (e) {
              setError(message(e))
            }
          }}
        >
          {tr('应用对齐', 'Apply timing')}
        </button>
      </div>
    </Modal>
  )
}
