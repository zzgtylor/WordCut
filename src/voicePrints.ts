import { converter, PAD } from './resample'
import type { AudioSource } from './source'
import { tr } from './i18n'

export type VoicePrint = { vector: Float32Array; weight: number }
/** Turn 16 kHz mono speech into a vector that is similar for the same voice. */
export type Embed = (samples: Float32Array) => Promise<Float32Array>

export const MAX_SPEAKERS = 10
// Cosine similarity of the same voice in short, distant recordings. Chosen on
// four AISHELL-4 meetings. See docs/evaluate-asr.md.
const SAME_VOICE = 0.5
const CLEAR_MARGIN = 0.1
// Merging compares every pair. Learn the voices from a bounded sample.
const SAMPLE = 400

const dot = (a: Float32Array, b: Float32Array) => {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}
const unit = (v: Float32Array) => {
  const n = Math.sqrt(dot(v, v)) || 1
  return v.map((x) => x / n)
}

type Cluster = { sum: Float32Array; center: Float32Array; weight: number }

/** Merge the two most similar clusters until `done` accepts the result. */
function merge(prints: VoicePrint[], done: (clusters: Cluster[], best: number) => boolean) {
  const clusters: Cluster[] = prints.map(({ vector, weight }) => ({
    sum: vector.map((x) => x * weight),
    center: vector,
    weight,
  }))
  const similar = clusters.map((a) => clusters.map((b) => dot(a.center, b.center)))
  while (clusters.length > 1) {
    let best = -Infinity,
      left = 0,
      right = 1
    for (let i = 0; i < clusters.length; i++)
      for (let j = i + 1; j < clusters.length; j++)
        if (similar[i][j] > best) {
          best = similar[i][j]
          left = i
          right = j
        }
    if (done(clusters, best)) break
    const sum = clusters[left].sum.map((x, i) => x + clusters[right].sum[i])
    clusters[left] = { sum, center: unit(sum), weight: clusters[left].weight + clusters[right].weight }
    clusters.splice(right, 1)
    similar.splice(right, 1)
    for (const row of similar) row.splice(right, 1)
    for (let j = 0; j < clusters.length; j++)
      similar[left][j] = similar[j][left] = dot(clusters[left].center, clusters[j].center)
  }
  return clusters
}

/** Take at most this many from the whole list. An even step could hit the same
 * person every time when people take turns. */
export function spread<T>(all: T[], most: number): T[] {
  const step = all.length / most
  return step <= 1
    ? all
    : Array.from({ length: most }, (_, i) => all[Math.floor((i + ((i * 0.618034) % 1)) * step)])
}

/** Learn the voices from a bounded sample of unit-length prints. */
function learn(all: VoicePrint[], count: number): Cluster[] {
  const sample = spread(all, SAMPLE)
  const total = sample.reduce((sum, p) => sum + p.weight, 0)
  const enough = Math.min(4, total * 0.1)
  const people = (clusters: Cluster[]) => clusters.filter((c) => c.weight >= enough)
  const largest = (clusters: Cluster[], n: number) =>
    clusters.sort((a, b) => b.weight - a.weight).slice(0, n)

  if (count) {
    // Prefer the most merged result that still has this many real voices.
    let kept: Cluster[] | undefined
    const rest = merge(sample, (clusters) => {
      if (people(clusters).length === count) kept = clusters.slice()
      return clusters.length <= count
    })
    return largest(kept ? people(kept) : rest, count)
  }
  const clusters = merge(sample, (_, best) => best < SAME_VOICE)
  const real = people(clusters)
  return largest(real.length ? real : clusters, real.length ? MAX_SPEAKERS : 1)
}

/** Compare a print with every voice that has a real share of these prints. */
export function likeness(prints: VoicePrint[]) {
  const voices = learn(
    prints.map((p) => ({ ...p, vector: unit(p.vector) })),
    0,
  )
  return (vector: Float32Array) => {
    const v = unit(vector)
    return Math.max(-1, ...voices.map((voice) => dot(voice.center, v)))
  }
}

/** Group passages by voice. A few stray seconds do not become a speaker. */
export function groupVoices(prints: VoicePrint[], count = 0): { groups: number[]; uncertain: boolean[] } {
  if (!prints.length) return { groups: [], uncertain: [] }
  const all = prints.map((p) => ({ ...p, vector: unit(p.vector) }))
  const voices = learn(all, count)
  const groups: number[] = []
  const uncertain = all.map((p) => {
    const scores = voices.map((v) => dot(v.center, p.vector))
    const best = Math.max(...scores)
    groups.push(scores.indexOf(best))
    const second = Math.max(-Infinity, ...scores.filter((_, i) => i !== groups.at(-1)))
    return voices.length > 1 && (best - second < CLEAR_MARGIN || best < SAME_VOICE / 2)
  })
  return { groups, uncertain }
}

/** Read 1.5–4.5 s around a passage from its strongest channel. */
export async function voiceClip(source: AudioSource, start: number, end: number, signal?: AbortSignal) {
  const { sampleRate: rate } = source
  const half = Math.min(4.5, Math.max(1.5, end - start)) / 2
  const mid = (start + end) / 2
  const a = Math.max(0, Math.round((mid - half) * rate))
  const b = Math.min(source.length, Math.round((mid + half) * rate))
  signal?.throwIfAborted()
  const planes = await source.read(a, b)
  signal?.throwIfAborted()
  if (planes.length !== source.numberOfChannels || planes.some((p) => p.length !== b - a))
    throw new Error(tr('音频数据不完整。', 'Incomplete audio data.'))
  const energy = planes.map((p) => dot(p, p))
  const plane = planes[energy.indexOf(Math.max(...energy))]
  if (rate === 16000) return plane
  const padded = new Float32Array(plane.length + 2 * PAD)
  padded.set(plane, PAD)
  return converter(rate, 16000)(padded, -PAD, 0, Math.round((plane.length * 16000) / rate))
}
