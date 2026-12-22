import { useEffect, useMemo, useState } from 'react'
import { Play, Scissors, Square } from 'lucide-react'
import { Modal } from './Modal'
import { message, ErrorNote } from './Dialogs'
import { tr } from './i18n'
import { buildPlan, fmt, type Arrangement } from './edl'
import { usePlayer } from './player'
import { previewPlan } from './repair'
import { wholeOverview, type AudioSource } from './source'
import { openVoiceModel } from './voiceModel'
import { modelMB } from './localModel'
import { findBackground, quietPassages, type QuietPassage } from './backgroundVoices'

export function BackgroundDialog({
  doc,
  buffer,
  close,
  cut,
  hide,
}: {
  doc: Arrangement
  buffer: AudioSource
  close: () => void
  cut: (passages: QuietPassage[]) => void
  hide: (passages: QuietPassage[]) => void
}) {
  const [ratio, setRatio] = useState<number | null>(0)
  /** Until the volume of the whole recording is known. */
  const [reading, setReading] = useState(true)
  const [found, setFound] = useState<QuietPassage[]>([])
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set())
  /** The voices could not be compared, only the volume. */
  const [basic, setBasic] = useState(false)
  const [limit, setLimit] = useState(40)
  const [error, setError] = useState('')
  const [playing, setPlaying] = useState(-1)
  const plan = useMemo(() => buildPlan([], buffer.duration), [buffer])
  const p = usePlayer(buffer, plan, setError)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function run() {
      await wholeOverview(buffer, signal)
      setReading(false)
      const model = await openVoiceModel(signal)
      try {
        let list: QuietPassage[] | undefined
        try {
          if (model) list = await findBackground(buffer, doc, model.embed, signal, setRatio)
        } catch (e) {
          if (signal.aborted || !model?.failed()) throw e
        }
        setBasic(!list)
        setFound(list ?? quietPassages(doc, buffer.peaks))
        // Volume alone is no reason to suggest a cut.
        setChosen(new Set(list?.keys()))
      } finally {
        model?.close()
      }
    }
    run()
      .catch((e) => {
        if (!signal.aborted) setError(message(e))
      })
      .finally(() => {
        if (!signal.aborted) setRatio(null)
      })
    return () => controller.abort()
  }, [])
  function listen(index: number) {
    if (p.playing && playing === index) return p.pause()
    setPlaying(index)
    setError('')
    const { start, end } = found[index]
    p.play(start, 1, previewPlan(plan, start, end))
  }
  function toggle(index: number) {
    const next = new Set(chosen)
    if (!next.delete(index)) next.add(index)
    setChosen(next)
  }
  const selected = () => found.filter((_, i) => chosen.has(i))
  const pending = ratio !== null
  return (
    <Modal
      title={tr('背景人声', 'Background voices')}
      className="studio-panel speaker-dialog background-dialog"
      close={close}
    >
      <p className="studio-hint">
        {tr(
          `查找明显更轻、声音又和主讲人不同的段落，比如电视声或旁人说话。声纹模型在本机运行，不上传音频，首次加载约 ${modelMB('voice')} MB。离得远的嘉宾也可能被列出，请先试听。`,
          `Finds passages that are much quieter and in another voice than the main speakers, such as a television or people nearby. The voice model runs on this device, about ${modelMB('voice')} MB the first time. No audio upload. A guest far from the microphone can be listed too, so listen first.`,
        )}
      </p>
      {pending && (
        <p role="status" className="studio-hint">
          {reading
            ? tr('正在读取整段录音的音量…', 'Reading the volume of the whole recording…')
            : tr('正在本地分析 ', 'Analyzing locally ') + Math.round(100 * ratio) + '%'}
        </p>
      )}
      {!pending && !error && (
        <p role="status" className="studio-hint">
          {basic
            ? tr(
                '声纹模型未能加载，这里只按音量列出，没有比较声音。请试听后自行勾选。',
                'The voice model did not load. This list only compares volume, not voices. Listen and select passages yourself.',
              )
            : found.length
              ? tr(
                  `找到 ${found.length} 段。取消勾选要保留的段落。`,
                  `${found.length} ${found.length === 1 ? 'passage' : 'passages'} found. Clear the ones you want to keep.`,
                )
              : tr(
                  '没有发现背景人声。这些更轻的段落和主讲人的声音一致。',
                  'No background voices found. The quieter passages match the main speakers.',
                )}
        </p>
      )}
      {found.length > 0 && (
        <ol className="passage-list">
          {found.slice(0, limit).map((passage, i) => {
            const active = playing === i && p.playing
            const place = tr(`第 ${i + 1} 段`, `passage ${i + 1}`)
            return (
              <li key={i} className={active ? 'listening' : ''}>
                <button
                  className="icon"
                  onClick={() => listen(i)}
                  aria-pressed={active}
                  aria-label={(active ? tr('停止试听', 'Stop ') : tr('试听', 'Play ')) + place}
                >
                  {active ? <Square size={15} /> : <Play size={15} />}
                </button>
                <div>
                  <small>
                    {fmt(passage.start, true)}
                    <em>
                      {tr(
                        `轻 ${Math.round(passage.quieter)} dB`,
                        `${Math.round(passage.quieter)} dB quieter`,
                      )}
                    </em>
                  </small>
                  <p>{passage.text}</p>
                </div>
                <input
                  type="checkbox"
                  aria-label={tr('选中', 'Select ') + place}
                  checked={chosen.has(i)}
                  onChange={() => toggle(i)}
                />
              </li>
            )
          })}
          {limit < found.length && (
            <li>
              <button className="link" onClick={() => setLimit(limit + 40)}>
                {tr('查看更多', 'Show more')}
              </button>
            </li>
          )}
        </ol>
      )}
      <ErrorNote error={error} />
      <div className="actions">
        <button className="btn" onClick={close}>
          {found.length ? tr('取消', 'Cancel') : tr('关闭', 'Close')}
        </button>
        {found.length > 0 && (
          <>
            <button
              className="btn"
              disabled={!chosen.size}
              title={tr('文稿和字幕不再显示这些字，声音和时长不变', 'Keeps the sound and the timing')}
              onClick={() => hide(selected())}
            >
              {tr('只去掉文字', 'Remove words only')}
            </button>
            <button className="btn primary" disabled={!chosen.size} onClick={() => cut(selected())}>
              <Scissors size={16} />
              {tr('剪掉这些段落', 'Cut passages')}
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}
