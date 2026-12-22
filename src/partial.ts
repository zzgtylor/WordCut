import { tokenize, type History, type Patch, type Token, type Word } from './edl'
import { tr } from './i18n'
import { isLocalModel, type LocalModel } from './localModel'

/** A development build offered Whisper Small for a short time. */
export const savedModel = (model?: string) => (model === 'small' ? 'base' : model)

export type PartialTranscript = { seconds: number; language: 'auto' | 'en' | 'zh'; model?: LocalModel }

function invalid() {
  return new Error(tr('试转写进度与原始媒体不匹配。', 'Preview progress does not match the source media.'))
}

/** v0.4.0 previews have no explicit model. */
export function readPartial(value: unknown, duration: number): PartialTranscript | undefined {
  if (value === undefined) return
  const { seconds, language, model: saved } = (value ?? {}) as PartialTranscript
  const model = savedModel(saved)
  if (
    !Number.isFinite(seconds) ||
    seconds <= 0 ||
    seconds >= duration ||
    !['auto', 'en', 'zh'].includes(language) ||
    (model !== undefined && !isLocalModel(model))
  )
    throw invalid()
  return { seconds, language, ...(isLocalModel(model) ? { model } : {}) }
}

/** Never infer silence in unprocessed audio, even when less than 400 ms remains.
 * Replacing the trailing gap with a single locked tail keeps every editable
 * index stable when the transcript is extended. */
export function partialTokens(words: readonly Word[], duration: number, seconds: number): Token[] {
  if (seconds >= duration) return tokenize(words, duration)
  if (!Number.isFinite(duration)) throw invalid()
  const tokens = tokenize(words, seconds)
  const unread = words.at(-1)?.reviewAfter === true
  if (tokens.at(-1)!.kind === 'pause') tokens.pop()
  const last = tokens.at(-1)!
  tokens.push({
    kind: 'pause',
    text: '',
    speaker: last.speaker,
    start: tokens.reduce((end, t) => Math.max(t.end, end), 0),
    end: duration,
    protected: true,
    ...(unread ? { reviewBefore: true } : {}),
    deleted: false,
  })
  return tokens
}

export function checkPartial(tokens: readonly Token[], duration: number, seconds: number) {
  const last = tokens.at(-2)
  const tail = tokens.at(-1)
  if (
    !Number.isFinite(seconds) ||
    seconds <= 0 ||
    seconds >= duration ||
    last?.kind !== 'word' ||
    last.end > seconds ||
    tail?.kind !== 'pause' ||
    !tail.protected ||
    tail.start !== tokens.slice(0, -1).reduce((end, t) => Math.max(t.end, end), 0) ||
    tail.start > seconds ||
    tail.end !== duration ||
    tail.deleted ||
    tail.keep !== undefined
  )
    throw invalid()
}

/** The ASR worker returns absolute source times and a single speaker. Only
 * replace the protected suffix after a successful recognition pass. */
export function completeHistory(
  history: History,
  words: readonly Word[],
  duration: number,
  seconds: number,
): History {
  checkPartial(history.tokens, duration, seconds)
  const prefix = history.tokens.slice(0, -1)
  const speaker = prefix.at(-1)!.speaker
  const input = words
    .filter((w) => w.text.trim() && w.end > seconds && w.start < duration && w.end > w.start)
    .map((w) => ({ ...w, start: Math.max(w.start, seconds), speaker }))
  if (!input.length)
    throw new Error(
      tr(
        '剩余部分未识别到清晰人声，已保留原试剪和锁定尾段。',
        'No clear speech detected in the remaining audio. Your preview edits and protected tail are intact.',
      ),
    )
  if (history.tokens.at(-1)!.reviewBefore) input[0].reviewBefore = true
  const allWords: Word[] = prefix.filter((t) => t.kind === 'word')
  const tokens = tokenize(allWords.concat(input), duration)
  for (let i = 0; i < prefix.length; i++) tokens[i] = prefix[i]

  // The tail can only occur in rename patches. Expand those patches for the
  // new words and gaps, so that undo and redo rename the entire speaker.
  const tailIndex = prefix.length
  function extend(patch: Patch): Patch {
    if (patch.type !== 'rename' || !patch.indices.includes(tailIndex)) return patch
    const indices = patch.indices.slice()
    for (let i = tailIndex + 1; i < tokens.length; i++) indices.push(i)
    return { ...patch, indices }
  }
  return { tokens, undo: history.undo.map(extend), redo: history.redo.map(extend) }
}
