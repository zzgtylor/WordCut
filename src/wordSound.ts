/** Finds where the sound of a word ends. The samples have 16 kHz. */
const HZ = 16000
const STEP = HZ / 50
/** Some consonants stop the air for a moment. A pause is at least 100 ms long. */
const QUIET_STEPS = 5

function level(samples: Float32Array, from: number) {
  let energy = 0
  for (let i = from; i < from + STEP; i++) energy += samples[i] ** 2
  return Math.sqrt(energy / STEP)
}

/** Sound up to this level counts as quiet. A noisy room is never silent. */
export function quietLimit(samples: Float32Array) {
  const levels: number[] = []
  for (let i = 0; i + STEP <= samples.length; i += STEP) levels.push(level(samples, i))
  levels.sort((a, b) => a - b)
  return Math.max(0.01, 2 * (levels[Math.floor(levels.length / 10)] ?? 0))
}

/** Where the sound that goes on at `from` ends, at most at `until`, in seconds. */
export function soundEnd(samples: Float32Array, from: number, until: number, limit: number) {
  const last = Math.min(samples.length, Math.round(until * HZ))
  let end = Math.round(from * HZ)
  let quiet = 0
  for (let at = end; at + STEP <= last && quiet < QUIET_STEPS; at += STEP) {
    if (level(samples, at) > limit) {
      end = at + STEP
      quiet = 0
    } else quiet++
  }
  return end / HZ
}
