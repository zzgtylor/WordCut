import type { AudioSource } from './source'
import type { Track } from './project'
import { cleanTrack, type Cleanup } from './cleanTrack'
import { editedAt, type Plan, type Range, type Token } from './edl'
import { renderTrack } from './sequence'

function active(track: Track) {
  const files = track.assets ?? [track]
  return track.sequence ? [...new Set(track.sequence.map((s) => files[s.asset]))] : [files[0]]
}

/** Inspect metadata without starting a decoder or allocating PCM. */
export function qualityFor(track: Track) {
  const sources = active(track)
  if (!sources.some((t) => t.buffer.original)) return
  const formats = sources.map((t) => t.buffer.original ?? t.buffer)
  return {
    sampleRate: Math.max(...formats.map((f) => f.sampleRate)),
    numberOfChannels: Math.max(...formats.map((f) => f.numberOfChannels)),
  }
}

/** Long tracks have a paged monitor mix. Open a separate paged reader
 * on the original stream only for the export. Never dispose the editor. */
export function renderAudio(track: Track) {
  const files = track.assets ?? [track]
  const selected = new Set(active(track))
  const opened = new Map<AudioSource, AudioSource>()
  const close = () => {
    for (const buffer of opened.values()) buffer.dispose?.()
    opened.clear()
  }
  try {
    const originals = files.map((t) => {
      if (!selected.has(t) || !t.buffer.original) return t
      let buffer = opened.get(t.buffer)
      if (!buffer) {
        buffer = t.buffer.original.open()
        opened.set(t.buffer, buffer)
      }
      return { ...t, buffer }
    })
    const buffer = opened.size ? renderTrack(originals, track.sequence).buffer : track.buffer
    return { buffer, close, tracks: originals }
  } catch (error) {
    close()
    throw error
  }
}

type Document = { tokens: readonly Token[]; plan: Plan }

/** The sound of an export: from the originals if wanted, then cleaned. */
export async function finishedAudio(
  track: Track,
  { tokens, plan }: Document,
  original: boolean,
  how: Cleanup,
  signal?: AbortSignal,
) {
  const { tracks, buffer, close } = original
    ? renderAudio(track)
    : { tracks: track.assets ?? [track], buffer: track.buffer, close: () => {} }
  if (!how.noise && !how.loudness) return { buffer, close, noisy: 0 }
  try {
    return { ...(await cleanTrack(tracks, { tokens, plan, sequence: track.sequence }, how, signal)), close }
  } catch (error) {
    close()
    throw error
  }
}

/** A few seconds with speech and a pause, on the edited clock. */
export function comparisonRange(tokens: readonly Token[], plan: Plan): Range {
  const length = Math.min(8, plan.total)
  const pause = tokens.find(
    (t) =>
      t.kind === 'pause' &&
      !t.audible &&
      t.end - t.start < 5 &&
      editedAt(plan, t.end) - editedAt(plan, t.start) > 0.25 &&
      editedAt(plan, t.start) > 1,
  )
  const wanted = pause ? editedAt(plan, pause.start) - length / 2 : 0
  const start = Math.max(0, Math.min(plan.total - length, wanted))
  return { start, end: start + length }
}
