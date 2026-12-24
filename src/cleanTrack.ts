import type { Plan, Range, Span, Token } from './edl'
import type { Track } from './project'
import { renderTrack, splitPlan } from './sequence'
import { loudnessMeter, measureNoise, polish, TARGET_LUFS } from './soundCleanup'
import type { AudioSource } from './source'
import { spread } from './voicePrints'

export type Cleanup = { noise: boolean; loudness: boolean }
type Document = { tokens: readonly Token[]; sequence?: Span[]; plan: Plan }

/** Ten-second windows are enough. An eight-hour recording needs no full pass. */
const WINDOW = 10
/** Fewer if each of them has to be cleaned first, which takes much longer. */
const MOST = { plain: 120, cleaned: 40 }
const MAX_GAIN = 20

/** Volume change in dB for one recording, from what is left of it in the edit. */
async function gainFor(source: AudioSource, kept: Range[], most: number, signal?: AbortSignal) {
  const windows = kept.flatMap(({ start, end }) =>
    Array.from({ length: Math.ceil((end - start) / WINDOW) }, (_, i) => ({
      start: start + i * WINDOW,
      end: Math.min(end, start + (i + 1) * WINDOW),
    })),
  )
  const { sampleRate: rate, numberOfChannels: channels, length } = source
  const meter = loudnessMeter(rate, channels)
  for (const { start, end } of spread(windows, most)) {
    signal?.throwIfAborted()
    const [from, to] = [start, end].map((t) => Math.min(length, Math.round(t * rate)))
    if (to > from) meter.add(await source.read(from, to))
  }
  signal?.throwIfAborted()
  // A single channel is heard from both speakers.
  const loudness = meter.result() + (channels === 1 ? 10 * Math.log10(2) : 0)
  return Number.isFinite(loudness) ? Math.max(-MAX_GAIN, Math.min(MAX_GAIN, TARGET_LUFS - loudness)) : 0
}

/** Reduce the background and even out the volume of every recording on its own.
 * Nothing is stored. The result is computed whenever it is read. */
export async function cleanTrack(
  assets: Track[],
  { tokens, sequence, plan }: Document,
  how: Cleanup,
  signal?: AbortSignal,
): Promise<{ buffer: AudioSource; /** Recordings without enough silence. */ noisy: number }> {
  signal?.throwIfAborted()
  const whole = sequence ?? [{ asset: 0, start: 0, end: assets[0].duration }]
  const pauses = tokens
    .filter((t) => t.kind === 'pause' && !t.audible && !t.reviewBefore && !t.protected && !t.waveCut)
    .map(({ start, end }) => ({ start, end, offset: start }))
  const quiet = splitPlan(whole, { clips: pauses, cuts: [], total: 0 })
  const kept = splitPlan(whole, plan)
  let noisy = 0
  const cleaned = [...assets]
  for (const asset of new Set(kept.map((s) => s.asset))) {
    const source = assets[asset].buffer
    const own = (list: typeof kept) => list.filter((s) => s.asset === asset)
    const noise = how.noise ? await measureNoise(source, own(quiet), signal) : undefined
    if (how.noise && !noise) noisy++
    const quieter = polish(source, { noise })
    const most = noise ? MOST.cleaned : MOST.plain
    const gain = how.loudness ? 10 ** ((await gainFor(quieter, own(kept), most, signal)) / 20) : 1
    cleaned[asset] = { ...assets[asset], buffer: polish(source, { noise, gain }) }
  }
  return { buffer: renderTrack(cleaned, sequence).buffer, noisy }
}
