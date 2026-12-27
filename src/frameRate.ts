export type Rate = { base: number; numerator: number; denominator: number }

// A camera's measured average rate can be just off its nominal clock.
// Apply the same tolerance to XML, rendered pictures and clip boundaries.
export function recordingRate(value: number): Rate {
  const base = Math.round(value)
  const ntsc = [24, 30, 48, 60, 120].includes(base) && Math.abs(value - (base * 1000) / 1001) < 0.006
  if (ntsc) return { base, numerator: base * 1000, denominator: 1001 }
  return { base, numerator: Math.abs(value - base) <= 0.005 ? base : value, denominator: 1 }
}

// On a cut timeline kept intervals are half-open. At an exact tie the
// frame center belongs to the incoming interval. Use this rule for both
// cumulative edit times and source in-points, allowing for float error.
// Uncut file lengths still use the ordinary media clock.
export function frameAt(seconds: number, rate: Rate, cut = false) {
  const position = (seconds * rate.numerator) / rate.denominator
  return cut ? Math.max(0, Math.ceil(position - 0.5 - 1e-8)) : Math.round(position)
}

// A recording can end slightly later than its last video packet. A tail
// shorter than one output frame can share that frame if it is still sampled.
// Always measure the original source, not a short excerpt of a longer tail.
export function subFrameTail(duration: number, end: number, fps: number) {
  const frames = (duration - end) * fps
  return frames > 0 && frames < 1 - 1e-7
}
