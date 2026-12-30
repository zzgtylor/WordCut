import { parseAsr } from './cloudProtocol'
import { openCheckpoint } from './localCheckpoint'
import { mergeWindow, markUnread, windows } from './localAsrAudio'
import { alignSpeech, waveFor } from './speechWindow'
import { recognitionText } from './recognitionText'
import { tr } from './i18n'
import { openDocument } from './project'
import { inspectGaps } from './intake'
import type { VoiceLanguage, CloudProgress } from './cloudClient'
import type { AudioSource } from './source'

export type SendSpeech = (wave: Blob, language: VoiceLanguage, signal: AbortSignal) => Promise<unknown>
export async function speechWindow(
  wave: Blob,
  language: VoiceLanguage,
  signal: AbortSignal,
  send: typeof fetch = fetch,
) {
  signal.throwIfAborted()
  const controller = new AbortController()
  const stop = () => controller.abort(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(() => controller.abort(Error('network')), 90000)
  try {
    const response = await send('/api/cloud/speech', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: { 'Content-Type': 'audio/wav', 'X-Wordcut-Language': language },
      body: wave,
      signal: controller.signal,
    }).catch(() => {
      signal.throwIfAborted()
      throw Error('network')
    })
    if (!response.ok)
      throw Error(response.status === 401 ? 'locked' : response.status === 429 ? 'speech-budget' : 'asr')
    return await response.json()
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}

// Keep the source on the device. A failed window is never replaced with silence,
// and only saved, verified windows of this specific original can be reused.
export async function longSpeech(
  source: AudioSource,
  hash: string,
  language: VoiceLanguage,
  signal: AbortSignal,
  report: (fraction: number) => void,
  send: SendSpeech = speechWindow,
) {
  const speaker = tr('说话人 1', 'Speaker 1')
  const end = source.duration
  if (!Number.isFinite(end) || end <= 0) throw Error('duration')
  const checkpoint = await openCheckpoint(
    hash,
    language,
    'cloud-whisper-v3-turbo',
    0,
    end,
    speaker,
    signal,
  ).catch(() => undefined)
  signal.throwIfAborted()
  const words = checkpoint?.words ?? []
  const unread = checkpoint?.unread ?? []
  const start = checkpoint?.from ?? 0
  report(start / end)
  let writable = !!checkpoint
  for (const current of windows(start, end)) {
    signal.throwIfAborted()
    const wave = await waveFor(source, current, signal)
    signal.throwIfAborted()
    const raw = await send(wave, language, signal)
    signal.throwIfAborted()
    const part = alignSpeech(parseAsr(raw), current, speaker)
    // IndexedDB makes its own copy before mergeWindow can change the boundary.
    if (writable && checkpoint)
      writable = await checkpoint.save(current, part.block, undefined, part.unread).catch(() => false)
    signal.throwIfAborted()
    mergeWindow(words, part.block, current.from)
    unread.push(...part.unread)
    report(current.to / end)
  }
  if (!words.length) {
    await checkpoint?.clear(signal).catch(() => false)
    throw Error('empty')
  }
  if (unread.length) markUnread(words, unread, 0, end)
  const text = await recognitionText(words, language)
  signal.throwIfAborted()
  return { words: text, clear: checkpoint?.clear }
}

export async function openLong(
  file: File,
  language: VoiceLanguage,
  signal: AbortSignal,
  progress: (value: CloudProgress) => void,
) {
  signal.throwIfAborted()
  progress({ stage: 'connecting' })
  const { makeTrack } = await import('./media')
  const track = await makeTrack(file, false, signal)
  try {
    const result = await longSpeech(track.buffer, track.hash, language, signal, (fraction) =>
      progress({ stage: 'processing', fraction }),
    )
    signal.throwIfAborted()
    const { tokens: raw } = openDocument(result.words, track)
    const tokens = await inspectGaps(raw, track.buffer, signal)
    signal.throwIfAborted()
    return { track, tokens, unsaved: true as const, clear: result.clear }
  } catch (error) {
    track.buffer.dispose?.()
    throw error
  }
}
