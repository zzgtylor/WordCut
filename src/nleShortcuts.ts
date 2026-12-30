export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const
export type PlaybackRate = (typeof PLAYBACK_RATES)[number]

export function stepPlaybackRate(currentRate: number, dir: -1 | 1): number {
  const safe = Number.isFinite(currentRate) ? currentRate : 1
  let nearest = 0
  let best = Math.abs(PLAYBACK_RATES[0] - safe)
  for (let i = 1; i < PLAYBACK_RATES.length; i++) {
    const dist = Math.abs(PLAYBACK_RATES[i] - safe)
    if (dist < best) {
      best = dist
      nearest = i
    }
  }
  const index = Math.max(0, Math.min(PLAYBACK_RATES.length - 1, nearest + (dir < 0 ? -1 : 1)))
  return PLAYBACK_RATES[index]
}

export interface NleKeyInput {
  key: string
  code?: string
  mod: boolean
  altKey: boolean
  shiftKey: boolean
  repeat: boolean
  playing: boolean
  rate: number
}

export type NleKeyAction =
  | { type: 'open-replace' }
  | { type: 'next-doubt' }
  | { type: 'rate'; rate: number }
  | { type: 'shuttle-pause' }
  | { type: 'shuttle-play'; rate: number }
  | { type: 'shuttle-back'; seconds: number }

export function resolveNleKeyAction(input: NleKeyInput): NleKeyAction | null {
  if (input.repeat) return null
  const lower = input.key.toLowerCase()
  if (input.mod && !input.altKey && lower === 'h') return { type: 'open-replace' }
  if (!input.mod && input.altKey && !input.shiftKey && (input.code === 'KeyD' || lower === 'd'))
    return { type: 'next-doubt' }
  if (!input.mod && !input.altKey && !input.shiftKey) {
    if (input.key === '[') return { type: 'rate', rate: stepPlaybackRate(input.rate, -1) }
    if (input.key === ']') return { type: 'rate', rate: stepPlaybackRate(input.rate, 1) }
    if (lower === 'k') return { type: 'shuttle-pause' }
    if (lower === 'l') {
      return input.playing
        ? { type: 'rate', rate: stepPlaybackRate(input.rate, 1) }
        : { type: 'shuttle-play', rate: input.rate }
    }
    if (lower === 'j') {
      return input.playing && input.rate > 1
        ? { type: 'rate', rate: stepPlaybackRate(input.rate, -1) }
        : { type: 'shuttle-back', seconds: -5 }
    }
  }
  return null
}
