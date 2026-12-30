import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Download,
  Check,
  Highlighter,
  Headphones,
  MessageSquare,
  Play,
  Square,
  Upload,
  ArrowRight,
} from 'lucide-react'
import { language, tr } from './i18n'
import { Modal } from './Modal'
import { ErrorNote, message, safeName, saveAs } from './Dialogs'
import { ExportDialog } from './ExportDialog'
import { makeSheet, writeWord } from './wordFile'
import { readWord } from './wordReader'
import { withWordPauses, type PauseSettings } from './autoPause'
import { PauseSwitch } from './PauseSwitch'
import { prepareWord, retainedReviewGaps, type WordReview } from './wordEdits'
import { buildPlan, editedAt, fmt, type Arrangement, type Plan } from './edl'
import { previewPlan } from './repair'
import { renderTrack, validateArrangement } from './sequence'
import { extractHighlights } from './highlights'
import { usePlayer } from './player'
import type { Track } from './project'
import './wordDialog.css'

type Props = {
  autoPause: boolean
  pauses: PauseSettings
  doc: Arrangement
  track: Track
  assets: Track[]
  files: File[]
  locked: boolean
  align?: (index: number) => string
  initialReview?: { base: Arrangement; plain: WordReview; tight: WordReview } | null
  close: () => void
  done: () => void
  apply: (next: Arrangement, at: number, sourceIndex: number) => void
}
type Extract = { doc: Arrangement; track: Track }

export function WordDialog(props: Props) {
  const { doc, track, assets, files, locked, close, done } = props
  const input = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  const checking = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [exported, setExported] = useState(false)
  const [review, setReview] = useState<{
    base: Arrangement
    plain: WordReview
    tight: WordReview
    pauseUnverified?: boolean
  } | null>(props.initialReview ?? null)
  const [clip, setClip] = useState<Extract | null>(null)
  const [tighten, setTighten] = useState(props.autoPause)
  const [drag, setDrag] = useState(false)
  const lockedText = tr('请先完成转写与原片校验。', 'Finish transcription and media verification first.')
  async function run(selection?: File[]) {
    const ticket = ++generation.current
    checking.current?.abort()
    const check = new AbortController()
    checking.current = check
    setError('')
    setBusy(true)
    if (selection) setReview(null)
    try {
      if (locked) throw new Error(lockedText)
      if (selection && (selection.length !== 1 || !/.+\.docx$/i.test(selection[0].name)))
        throw new Error(
          tr('请只选择一份从当前工程导出的 .docx。', 'Choose one .docx exported from the current project.'),
        )
      const sheet = await makeSheet(
        doc,
        assets.map((t) => t.hash),
      )
      if (ticket !== generation.current) return
      if (selection) {
        const data = await readWord(selection[0], sheet)
        if (ticket !== generation.current) return
        const result = prepareWord(
          doc,
          sheet,
          data,
          assets.map((t) => t.duration),
        )
        let pauseUnverified = false
        const tight = await withWordPauses(
          doc,
          result,
          track.buffer,
          props.pauses,
          check.signal,
          () => {
            pauseUnverified = true
          },
        )
        if (ticket !== generation.current) return
        setTighten(props.autoPause)
        setReview({ base: doc, plain: result, tight, pauseUnverified })
      } else {
        const file = await writeWord(sheet, language())
        if (ticket !== generation.current) return
        saveAs(file, safeName(track.title) + ' - WordCut.docx')
        setExported(true)
      }
    } catch (e) {
      if (ticket === generation.current) setError(message(e))
    } finally {
      if (ticket === generation.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (files.length) void run(files)
    return () => {
      generation.current++
      checking.current?.abort()
    }
  }, [files])
  if (clip)
    return (
      <ExportDialog
        track={clip.track}
        tokens={clip.doc.tokens}
        plan={buildPlan(clip.doc.tokens, clip.track.duration)}
        close={() => setClip(null)}
        done={done}
        sample={false}
      />
    )
  const result = review?.base === doc && !locked ? review : null
  const step = result ? 2 : exported ? 1 : 0
  const steps = [tr('下载文稿', 'Download'), tr('修改并导回', 'Edit & import'), tr('试听并应用', 'Review')]
  return (
    <Modal title={tr('用 Word 剪辑', 'Edit in Word')} close={close} className="word-dialog">
      <div
        className="word-content"
        onDragOver={(e) => {
          e.preventDefault()
          setDrag(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDrag(false)
          void run([...e.dataTransfer.files])
        }}
      >
        <ol className="word-steps" aria-label={tr('Word 剪辑步骤', 'Word workflow')}>
          {steps.map((label, index) => (
            <li
              key={label}
              aria-current={step === index ? 'step' : undefined}
              className={step > index ? 'done' : undefined}
            >
              <span aria-hidden>{step > index ? <Check size={14} /> : index + 1}</span>
              {label}
            </li>
          ))}
        </ol>
        {!result && (
          <div className="word-intro">
            <p>
              {tr(
                '在 Word 中打开导出的文稿，保留修订记录和段落编号。保存后将 .docx 拖回这里。',
                'Open the transcript in Word. Keep Track Changes on and leave the paragraph labels in place. Save the .docx and drop it here.',
              )}
            </p>
            <ul>
              <li>
                <strong>{tr('删除', 'Delete')}</strong>
                {tr('剪掉整词、句子或段落的音视频', 'Cut the matching audio and video.')}
              </li>
              <li>
                <strong>{tr('改字', 'Correct')}</strong>
                {tr('只更新文字和字幕，保留原声', 'Change captions and keep the recording.')}
              </li>
              <li>
                <strong>{tr('移动', 'Move')}</strong>
                {tr('带编号移动整段，调整播放顺序', 'Move a paragraph with its label to reorder it.')}
              </li>
              <li>
                <strong>{tr('标黄与批注', 'Mark up')}</strong>
                {tr(
                  '标黄导出摘录，批注添加时间标记',
                  'Highlight clips in yellow. Add comments as timed notes.',
                )}
              </li>
            </ul>
          </div>
        )}
        <div className={'word-actions' + (drag ? ' over' : '')}>
          <button
            className={'btn' + (exported || result ? '' : ' primary')}
            disabled={busy || locked}
            onClick={() => void run()}
          >
            <Download size={16} />
            {tr('下载 .docx', 'Download .docx')}
          </button>
          <button
            className={'btn' + (exported && !result ? ' primary' : '')}
            disabled={busy || locked}
            onClick={() => input.current?.click()}
          >
            <Upload size={16} />
            {tr('导入修改稿', 'Import edits')}
          </button>
          <input
            ref={input}
            hidden
            type="file"
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            onChange={(e) => {
              const list = [...(e.target.files ?? [])]
              e.target.value = ''
              if (list.length) void run(list)
            }}
          />
        </div>
        {busy && (
          <p role="status" className="word-hint">
            {tr('正在本机处理文稿…', 'Processing the document locally…')}
          </p>
        )}
        {!result && !busy && (
          <p className="word-hint">
            {tr(
              '文档仅含保留的文稿、说话人、时间和校验码。请回到同一工程。确认前不会改动剪辑。',
              'The file includes retained text, speaker names, times and project codes. Return to this same edit. Nothing changes until you apply.',
            )}
          </p>
        )}
        <ErrorNote
          error={
            locked
              ? lockedText
              : review && !result
                ? tr('文稿已经变化，请重新导入。', 'This edit changed. Reimport the document.')
                : error
          }
        />
        {result && (
          <Review
            {...props}
            autoPause={tighten}
            setTighten={setTighten}
            result={result}
            exportClip={setClip}
          />
        )}
      </div>
    </Modal>
  )
}

const GAP_LIMIT = 4

function Review({
  doc,
  track,
  assets,
  result: variants,
  autoPause: tighten,
  setTighten,
  pauses,
  exportClip,
  align,
  apply,
  close,
}: Props & {
  setTighten: (on: boolean) => void
  result: { plain: WordReview; tight: WordReview; pauseUnverified?: boolean }
  exportClip: (clip: Extract) => void
}) {
  const [error, setError] = useState('')
  const [limit, setLimit] = useState(40)
  const [showAllGaps, setShowAllGaps] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const { plain, tight, pauseUnverified } = variants
  const result = tighten ? tight : plain
  const { next, changes, highlights, comments, removed, corrections, total, changed } = result
  const reviewGaps = useMemo(
    () => retainedReviewGaps(next.tokens, result.dropped),
    [next.tokens, result.dropped],
  )
  const beforePlan = useMemo(() => buildPlan(doc.tokens, track.duration), [doc, track])
  const afterTrack = useMemo(() => renderTrack(assets, next.sequence), [assets, next])
  const plan = useMemo(() => buildPlan(next.tokens, afterTrack.duration), [next, afterTrack])
  const before = usePlayer(track.buffer, beforePlan, setError)
  const after = usePlayer(afterTrack.buffer, plan, setError)
  const playing = before.playing || after.playing
  const significant = removed > 0 && total < beforePlan.total / 2
  function stop() {
    before.pause()
    after.pause()
  }
  function around(player: typeof after, timeline: Plan, time: number) {
    stop()
    const preview = previewPlan(timeline, Math.max(0, time - 1.8), Math.min(timeline.total, time + 3))
    if (preview.clips.length) player.play(preview.clips[0].start, 1, preview)
  }
  function saveNotes() {
    const lines = comments.map((c) => fmt(c.at, true) + '  ' + c.text).join('\n\n')
    saveAs(
      new Blob(['\uFEFF', lines, '\n'], { type: 'text/plain;charset=utf-8' }),
      safeName(track.title) + ' - WordCut notes.txt',
    )
  }
  function exportHighlights() {
    stop()
    try {
      const excerpt = extractHighlights(next, highlights)
      validateArrangement(
        excerpt,
        assets.map((t) => t.duration),
      )
      const source = renderTrack(assets, excerpt.sequence)
      exportClip({
        doc: excerpt,
        track: { ...source, title: track.title + tr(' · 标黄摘录', ' · Word highlights') },
      })
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <>
      <div className="word-summary">
        <div>
          <strong>
            {changed
              ? tr('预览剪辑', 'Review edits')
              : tr('音视频和字幕没有变化', 'No media or caption changes')}
          </strong>
          <div className="word-times">
            <time>{fmt(beforePlan.total, true)}</time>
            <ArrowRight size={15} />
            <time>{fmt(total, true)}</time>
          </div>
        </div>
        <button
          className="btn"
          disabled={!plan.total}
          onClick={() => {
            if (playing) stop()
            else after.play(0)
          }}
        >
          {playing ? <Square size={14} /> : <Play size={14} />}
          {playing ? tr('停止试听', 'Stop preview') : tr('试听剪辑', 'Play edit')}
        </button>
      </div>
      {plain !== tight && (
        <div className="word-pauses">
          <PauseSwitch
            enabled={tighten}
            pauses={pauses}
            change={(value) => {
              stop()
              setConfirmed(false)
              setTighten(value)
            }}
          />
          <span aria-live="polite">
            {tighten
              ? tr(
                  '少 ' + (plain.total - tight.total).toFixed(2) + ' 秒',
                  (plain.total - tight.total).toFixed(2) + ' s shorter',
                )
              : tr('保留原停顿', 'Original pauses')}
          </span>
        </div>
      )}
      {pauseUnverified && (
        <p className="word-hint" role="status">
          {tr(
            '相邻停顿因无法读取全部原始声道，已保守保留原时长。',
            'Nearby pauses were conservatively kept at full length because original channels could not be verified.',
          )}
        </p>
      )}
      <p className="word-count">
        {tr(
          `剪去 ${removed} 个语音片段 · 仅改字幕 ${corrections} 处`,
          `${removed} timed ${removed === 1 ? 'span' : 'spans'} cut · ${corrections} caption-only ${corrections === 1 ? 'correction' : 'corrections'}`,
        )}
        {result.moved && tr(' · 已重排', ' · Reordered')}
        {highlights.length > 0 &&
          tr(` · ${highlights.length} 段标黄`, ` · ${highlights.length} highlighted`)}
      </p>
      {reviewGaps.length > 0 && (
        <div className="word-gap-note" role="note">
          <p>
            {tr(
              `有 ${reviewGaps.length} 处可能包含人声，已保留，应用后可以在文稿中单独处理。`,
              reviewGaps.length === 1
                ? '1 gap may contain speech and was kept. Handle it separately in the transcript after applying.'
                : `${reviewGaps.length} gaps may contain speech and were kept. Handle them separately in the transcript after applying.`,
            )}
          </p>
          <div className="word-gap-list">
            {(showAllGaps ? reviewGaps : reviewGaps.slice(0, GAP_LIMIT)).map((gap) => {
              const when = editedAt(plan, gap.start)
              return (
                <button key={gap.index} type="button" onClick={() => around(after, plan, when)}>
                  <Headphones size={13} aria-hidden="true" />
                  {tr('试听间隙', 'Listen to gap')} <time>{fmt(when, true)}</time>{' '}
                  <span>{gap.duration.toFixed(2)}s</span>
                </button>
              )
            })}
            {reviewGaps.length > GAP_LIMIT && (
              <button type="button" className="link" onClick={() => setShowAllGaps((v) => !v)}>
                {showAllGaps
                  ? tr('收起', 'Show fewer')
                  : tr(`其余 ${reviewGaps.length - GAP_LIMIT} 处`, `+${reviewGaps.length - GAP_LIMIT} more`)}
              </button>
            )}
          </div>
        </div>
      )}
      {changes.some((c) => c.sharedTiming) && (
        <p className="word-shared-note" role="note">
          {tr(
            '部分修改只删掉了共用时间段内的一半字词。为避免猜错音频边界，原声仍完整保留；如需精剪声音，请对相应词条点「逐字对齐」拆分时间后再删。',
            'Some edits deleted only part of a shared timestamp. Their full audio is kept rather than guessing a cut; use “Align words” to split timing before cutting audio.',
          )}
        </p>
      )}
      {changes.length > 0 && (
        <ol className="word-changes">
          {changes.slice(0, limit).map((c, i) => {
            const when = editedAt(plan, next.tokens[c.index].start)
            return (
              <li key={i} className={c.sharedTiming ? 'word-shared-item' : undefined}>
                <div className="word-meta">
                  <strong>
                    {tr(`段落 ${c.id + 1}`, `Paragraph ${c.id + 1}`)} ·{' '}
                    {c.kind === 'move'
                      ? tr(`移到第 ${(c.position ?? 0) + 1} 段`, `Move to ${(c.position ?? 0) + 1}`)
                      : c.kind === 'cut'
                        ? tr('剪掉原声', 'Cut media')
                        : c.sharedTiming
                          ? tr('仅改字幕 · 共用时间段（原声未剪）', 'Captions only · Shared timing (audio kept)')
                          : tr('仅改字幕 · 原声保留', 'Captions only · Audio kept')}
                  </strong>
                  <button
                    onClick={() =>
                      around(before, beforePlan, editedAt(beforePlan, doc.tokens[c.sourceIndex].start))
                    }
                  >
                    <Headphones size={13} />
                    {tr('修改前', 'Before')}
                  </button>
                  <button onClick={() => around(after, plan, when)}>
                    {tr('修改后', 'After')} <time>{fmt(when, true)}</time>
                  </button>
                  {c.sharedTiming && align && (
                    <button
                      onClick={() => {
                        stop()
                        const issue = align(c.sourceIndex)
                        if (issue) setError(issue)
                      }}
                    >
                      {tr('逐字对齐', 'Align words')}
                    </button>
                  )}
                </div>
                {c.kind !== 'move' && <del>{c.before}</del>}
                <span>
                  {c.after
                    ? (c.kind === 'cut' ? tr('保留 · ', 'Kept · ') : '') + c.after
                    : tr('整段删除', 'Remove paragraph')}
                </span>
                {c.sharedTiming && (
                  <small className="word-shared-tip">
                    {align
                      ? tr(
                          '原声仍在：点「逐字对齐」会离开预览并打开时间拆分（当前导入尚未应用）；也可先应用剪辑，再在文稿中选中该词逐字对齐后剪声。',
                          'Audio still plays: “Align words” leaves this preview to split timing (without applying yet), or apply first and align this word in the transcript.',
                        )
                      : tr(
                          '原声仍在：应用后可在文稿中选中该词，点「逐字对齐」拆分时间后再剪声。',
                          'Audio still plays: after applying, select this word in the transcript and choose “Align words” to split its timing.',
                        )}
                  </small>
                )}
              </li>
            )
          })}
          {changes.length > limit && (
            <li>
              <button className="link" onClick={() => setLimit(limit + 40)}>
                {tr('查看后续修改', 'Show more changes')}
              </button>
            </li>
          )}
        </ol>
      )}
      {comments.length > 0 && (
        <div className="word-notes">
          <strong>
            <MessageSquare size={15} />
            {tr('剪辑后批注', 'Notes on the edit')}
          </strong>
          {comments.map((c, i) => (
            <button key={i} onClick={() => around(after, plan, c.at)}>
              <time>{fmt(c.at, true)}</time>
              {c.text}
            </button>
          ))}
        </div>
      )}
      {(highlights.length > 0 || comments.length > 0) && (
        <div className="word-actions word-extras">
          {highlights.length > 0 && (
            <button className="btn" onClick={exportHighlights}>
              <Highlighter size={16} />
              {tr('导出标黄片段', 'Export highlights')}
            </button>
          )}
          {comments.length > 0 && (
            <button className="btn" onClick={saveNotes}>
              <Download size={16} />
              {tr('保存批注', 'Save notes')}
            </button>
          )}
        </div>
      )}
      {(comments.length > 0 || highlights.length > 0) && (
        <p className="word-hint">
          {tr(
            '批注和标黄仅用于本次预览，请在应用前单独保存。',
            'Save notes and highlighted clips separately before applying. They stay in the Word document.',
          )}
        </p>
      )}
      {result.clipError && <p className="word-hint">{result.clipError}</p>}
      {significant && (
        <label className="word-confirm">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          {tr('我确认剪掉超过一半的时长', 'I reviewed the removal of more than half the runtime.')}
        </label>
      )}
      <ErrorNote error={error} />
      <div className="word-bottom">
        <button className="btn" onClick={close}>
          {tr('取消', 'Cancel')}
        </button>
        <button
          className="btn primary"
          disabled={!changed || (significant && !confirmed)}
          onClick={() => {
            stop()
            try {
              apply(next, changes[0]?.index ?? 0, changes[0]?.sourceIndex ?? 0)
            } catch (e) {
              setError(message(e))
            }
          }}
        >
          {tr('应用剪辑', 'Apply edits')}
        </button>
      </div>
    </>
  )
}
