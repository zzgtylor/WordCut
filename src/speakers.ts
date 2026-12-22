import { needsSpace, type Token } from './edl'
import { tr } from './i18n'
import { analyzer, type Observation } from './voiceFeatures'
import { groupVoices, voiceClip, MAX_SPEAKERS, type Embed, type VoicePrint } from './voicePrints'
type Source = import('./source').AudioSource
export type Passage = { first: number; last: number; start: number; end: number; text: string }
export type SpeakerTurn = Passage & { group: number | null; uncertain: boolean }

export function speechPassages(tokens: Token[]): Passage[] {
  const list: Passage[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.deleted || t.protected || t.mediaOnly || t.kind !== 'word') continue
    const prev = list.at(-1)
    if (
      !prev ||
      prev.last !== i - 1 ||
      t.breakBefore ||
      tokens[prev.first].speaker !== t.speaker ||
      t.start - prev.end >= 0.24 ||
      prev.end - prev.start >= 4 ||
      /[。！？.!?…]["'”’）)]?$/u.test(prev.text)
    ) {
      list.push({ first: i, last: i, start: t.start, end: t.end, text: t.text })
    } else {
      prev.last = i
      prev.end = t.end
      prev.text += (needsSpace(prev.text, t.text, t.spaceBefore) ? ' ' : '') + t.text
    }
  }
  return list
}

function distance(a: number[], b: number[]) {
  let sum = 0
  for (let j = 0; j < a.length; j++) sum += (a[j] - b[j]) ** 2
  return sum
}
function assign(points: Observation[], seed: number[][]) {
  const groups = points.map(() => -1)
  let centers = seed
  for (let round = 0; round < 22; round++) {
    const weights = centers.map(() => 0),
      sums = centers.map((v) => v.map(() => 0))
    let moved = false
    for (let i = 0; i < points.length; i++) {
      const { vector: v, weight: w } = points[i]
      let choice = 0,
        best = Infinity
      for (let k = 0; k < centers.length; k++) {
        const d = distance(v, centers[k])
        if (d < best) {
          choice = k
          best = d
        }
      }
      if (choice !== groups[i]) moved = true
      groups[i] = choice
      weights[choice] += w
      for (let n = 0; n < v.length; n++) sums[choice][n] += v[n] * w
    }
    if (!moved) break
    centers = sums.map((v, k) => (weights[k] ? v.map((x) => x / weights[k]) : centers[k]))
  }
  const residuals = points.map((p, i) => p.weight * distance(p.vector, centers[groups[i]]))
  return { centers, groups, residuals, total: residuals.reduce((sum, v) => sum + v, 0) }
}

function cluster(points: Observation[], count: number) {
  // Deterministic farthest-first k-means. Stop splitting automatically
  // unless a new cluster is separated from the existing centers and explains
  // a substantial share of the residual. The manual count bypasses that test.
  let fit = assign(points, [points[0].vector])
  const limit = Math.min(count || 6, points.length)
  for (let k = 2; k <= limit; k++) {
    const far = fit.residuals.reduce((best, v, i) => (v > fit.residuals[best] ? i : best), 0)
    if (fit.residuals[far] < 1e-7) break
    const candidate = assign(points, [...fit.centers, points[far].vector])
    const newest = candidate.centers[k - 1]
    const separation = Math.min(...candidate.centers.slice(0, -1).map((v) => distance(v, newest)))
    if (!count) {
      const support = candidate.centers.map(() => 0)
      for (let i = 0; i < points.length; i++) support[candidate.groups[i]] += points[i].weight
      if (
        separation < 1 ||
        candidate.total > fit.total * (k === 2 ? 0.58 : 0.48) ||
        Math.min(...support) < 0.5
      )
        break
    }
    fit = candidate
  }
  return fit
}

export async function detectSpeakers(
  source: Source,
  tokens: Token[],
  count = 0,
  signal?: AbortSignal,
  progress?: (ratio: number) => void,
  /** Without a voice model, compare pitch and timbre instead. */
  embed?: Embed,
): Promise<SpeakerTurn[]> {
  signal?.throwIfAborted()
  if (!Number.isInteger(count) || count < 0 || count > MAX_SPEAKERS)
    throw new Error(
      tr(`可自动检测或指定 1–${MAX_SPEAKERS} 人。`, `Use Auto or choose 1–${MAX_SPEAKERS} speakers.`),
    )
  const spans = speechPassages(tokens)
  const sample = analyzer(source),
    observations: (Observation | null)[] = [],
    prints: VoicePrint[] = []
  let lastYield = performance.now()
  for (const [i, span] of spans.entries()) {
    const seen = await sample(span.start, span.end, signal)
    observations.push(seen)
    if (seen && embed) {
      const vector = await embed(await voiceClip(source, span.start, span.end, signal))
      prints.push({ vector, weight: Math.min(4, span.end - span.start) })
    }
    if (performance.now() - lastYield > 36) {
      progress?.((i + 1) / spans.length)
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      signal?.throwIfAborted()
      lastYield = performance.now()
    }
  }
  const points = observations.filter((p): p is Observation => !!p)
  if (!points.length)
    throw new Error(
      tr(
        '没有足够清晰的已转写人声。请先转写素材或录入说话人。',
        'No clear voiced passages. Transcribe the recording or label speakers manually.',
      ),
    )
  const voices = embed && groupVoices(prints, count)
  const { groups, centers } = voices ? { groups: voices.groups, centers: [] } : cluster(points, count)
  const order = new Map<number, number>()
  let n = 0
  const result = spans.map((span, i) => {
    const point = observations[i]
    if (!point) return { ...span, group: null, uncertain: true }
    const group = groups[n++]
    if (!order.has(group)) order.set(group, order.size)
    if (voices)
      return { ...span, group: order.get(group)!, uncertain: point.weak || voices.uncertain[n - 1] }
    const d = distance(centers[group], point.vector)
    const uncertain =
      point.weak || centers.some((v, k) => k !== group && distance(v, point.vector) < d * 1.75 + 0.015)
    return { ...span, group: order.get(group)!, uncertain }
  })
  signal?.throwIfAborted()
  progress?.(1)
  return result
}
export const defaultSpeaker = (i: number) => tr('说话人 ', 'Speaker ') + (i + 1)
export function speakerNames(tokens: Token[], turns: SpeakerTurn[]) {
  const voices: Map<string, number>[] = []
  for (const t of turns) {
    if (t.group === null) continue
    const votes = (voices[t.group] ??= new Map<string, number>())
    const name = tokens[t.first].speaker
    votes.set(name, (votes.get(name) ?? 0) + t.end - t.start)
  }
  const used = new Set<string>()
  return voices.map((votes) => {
    let name = [...votes].sort((a, b) => b[1] - a[1])[0][0]
    for (let j = 0; used.has(name); j++) name = defaultSpeaker(j)
    used.add(name)
    return name
  })
}
export function applySpeakers(tokens: Token[], turns: SpeakerTurn[], labels: string[]) {
  const names = labels.map((n) => n.trim())
  if (new Set(names).size !== labels.length || names.some((s) => !s || s.length > 80 || /[\r\n]/.test(s)))
    throw new Error(
      tr(
        '请填写不重复的说话人名称，每项不超过 80 字符。',
        'Choose distinct speaker names, up to 80 characters.',
      ),
    )
  const out = tokens.slice()
  for (const turn of turns) {
    if (turn.group === null) continue
    const speaker = names[turn.group]
    if (!speaker || !tokens[turn.first] || !tokens[turn.last])
      throw new Error(tr('请检查每段的说话人。', 'Check the label for each passage.'))
    for (let i = turn.first; i <= turn.last; i++) {
      const t = tokens[i]
      if (!t.protected && !t.deleted && !t.mediaOnly && t.speaker !== speaker) out[i] = { ...t, speaker }
    }
    const i = turn.last + 1,
      gap = tokens[i]
    if (
      gap?.kind === 'pause' &&
      !gap.protected &&
      !gap.deleted &&
      gap.speaker === tokens[turn.last].speaker &&
      gap.speaker !== speaker
    )
      out[i] = { ...gap, speaker }
  }
  return out
}
