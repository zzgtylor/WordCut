import { MIN_PAUSE, TAIL_LIMIT, TIME_EPSILON, type History, type Patch, type Token } from './edl'
import { tr } from './i18n'
import type { ProjectSource } from './project'

export function isMp3(track: ProjectSource) {
  // New imports record the detected format, old projects may only know the filename.
  return !track.video && (track.mp3 ?? (/\.mp3$/i.test(track.name) || track.file?.type === 'audio/mpeg'))
}

// Different decoders can disagree slightly about EOF (e.g. AAC padding).
// Larger changes are only expected for old MP3 bitrate estimates.
export const DECODER_DRIFT = 0.1 + 1e-7

export function unsafeRecovery(mp3 = true) {
  if (!mp3)
    return new Error(
      tr(
        '解码时长与保存的剪点不符，原项目未改动。请使用原浏览器和原始文件恢复。',
        'The decoded duration no longer matches the saved cuts. The original project is unchanged. Try the original browser and file.',
      ),
    )
  return new Error(
    tr(
      'MP3 时长已校正，但旧剪点无法安全匹配。原项目未改动，请保留备份并核对原音。',
      'The MP3 duration changed and the saved cuts cannot be matched safely. The original project is unchanged. Keep a backup and check the recording.',
    ),
  )
}

/** Older drafts sometimes saved the decoder's new duration while retaining
 * the previous script. Only infer that old EOF from the terminal token, and
 * only within the same tolerance used to accept a new decode. */
export function scriptDuration(last: Token | undefined, declared: number, actual: number, mp3: boolean) {
  if (!last || !Number.isFinite(declared) || declared <= 0) throw unsafeRecovery(mp3)
  if (mp3) return declared
  if (!Number.isFinite(actual) || Math.abs(actual - declared) > DECODER_DRIFT) throw unsafeRecovery(false)
  const saved = last.kind === 'pause' ? last.end : Math.max(last.end, declared)
  if (!Number.isFinite(saved) || saved <= 0 || Math.abs(saved - declared) > DECODER_DRIFT)
    throw unsafeRecovery(false)
  return saved
}

/** A normal tail (>120 s following the last word) already round-trips through
 * tokenize. An extra boundary, even a fraction of a second long, needs v4. */
export function recoveredBoundary(tokens: readonly Token[]) {
  const tail = tokens.at(-1)
  const prev = tokens.at(-2)
  if (!tail?.protected || tail.kind !== 'pause') return
  if (prev?.kind === 'word' && prev.end === tail.start && tail.end - tail.start > TAIL_LIMIT + 1e-7) return
  return tail.start
}

/** Append, never merge into an edited pause. Expanding that pause would
 * silently apply its old delete/shorten decision to newly discovered audio. */
export function extendProtected(tokens: Token[], boundary: number, duration: number, mp3: boolean) {
  const last = tokens.at(-1)
  if (!last || !(boundary > 0 && boundary < duration) || last.end > boundary) throw unsafeRecovery(mp3)
  if (last.kind === 'pause' && last.protected) return [...tokens.slice(0, -1), { ...last, end: duration }]
  const tail: Token = {
    kind: 'pause',
    text: '',
    speaker: last.speaker,
    start: boundary,
    end: duration,
    protected: true,
    deleted: false,
  }
  return [...tokens, tail]
}

/** Caller must first validate the original media digest and saved geometry.
 * Never scale word times. All existing indices remain stable for undo/redo. */
export function correctDuration(history: History, saved: number, actual: number, mp3: boolean): History {
  const { tokens, undo, redo } = history
  const last = tokens.at(-1)
  const lastIndex = tokens.length - 1
  if (
    !last ||
    !Number.isFinite(saved) ||
    saved <= 0 ||
    !Number.isFinite(actual) ||
    actual <= 0 ||
    (!mp3 && Math.abs(saved - actual) > DECODER_DRIFT) ||
    last.end > saved ||
    tokens.some((t) => t.kind === 'word' && t.protected && t.end > Math.min(saved, actual)) ||
    (last.kind === 'pause' ? last.end !== saved : !last.protected && saved - last.end > MIN_PAUSE + 1e-7)
  )
    throw unsafeRecovery(mp3)
  // Equal clocks can differ after multiplying decimal timestamps. Snap their
  // final pause below. Even one extra sample at 384 kHz still gets protection.
  // If snapping would change how tokenize classifies the last gap, keep the old
  // boundary explicit instead. Otherwise even the next open can change the edit.
  const changesGap = !last.protected && (last.kind === 'pause'
    ? actual - last.start > TAIL_LIMIT + TIME_EPSILON
    : actual - last.end > MIN_PAUSE + TIME_EPSILON)
  if (actual > saved && (actual - saved > TIME_EPSILON || changesGap)) {
    const next = extendProtected(tokens, saved, actual, mp3)
    if (next.length === tokens.length) return { ...history, tokens: next }
    function rename(patch: Patch): Patch {
      return patch.type === 'rename' && patch.indices.includes(lastIndex)
        ? { ...patch, indices: [...patch.indices, lastIndex + 1] }
        : patch
    }
    return { ...history, tokens: next, undo: undo.map(rename), redo: redo.map(rename) }
  }

  // Returning to the original decoder can remove a previously appended,
  // locked suffix. Only speaker renames can have touched that token.
  if (!mp3 && last.kind === 'pause' && last.protected && last.start >= actual) {
    function trim(patch: Patch): Patch {
      return patch.type === 'rename'
        ? { ...patch, indices: patch.indices.filter((i) => i !== lastIndex) }
        : patch
    }
    return correctDuration(
      { ...history, tokens: tokens.slice(0, -1), undo: undo.map(trim), redo: redo.map(trim) },
      last.start,
      actual,
      false,
    )
  }

  // Old bitrate estimates can also exceed EOF. Only trim a terminal pause
  // when neither its current nor a historical edit would become impossible.
  if (last.kind === 'word') {
    if (last.end <= actual) return history
    // Allow the same tiny timestamp tolerance as the JSON reader.
    if (last.start >= actual || last.end - actual > (mp3 ? 0.03 : DECODER_DRIFT)) throw unsafeRecovery(mp3)
  } else {
    const span = actual - last.start
    if (span <= 0 || (!last.protected && span <= MIN_PAUSE + 1e-7) || (last.keep ?? 0) >= span)
      throw unsafeRecovery(mp3)
    for (const patch of [...undo, ...redo]) {
      if (patch.type !== 'rough' && patch.type !== 'shorten') continue
      const index = (patch.type === 'rough' ? patch.gaps : patch.indices).indexOf(lastIndex)
      if (index >= 0 && (patch.keep >= span || (patch.prior[index] ?? 0) >= span)) throw unsafeRecovery(mp3)
    }
  }
  return { ...history, tokens: [...tokens.slice(0, -1), { ...last, end: actual }] }
}
