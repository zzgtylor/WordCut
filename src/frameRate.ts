export type Rate = { base: number; numerator: number; denominator: number }

// A camera's measured average rate can be just off its nominal clock.
// Apply the same tolerance to XML, rendered pictures and clip boundaries.
export function recordingRate(value: number): Rate {
  const base = Math.round(value)
  const ntsc = [24, 30, 48, 60, 120].includes(base) && Math.abs(value - (base * 1000) / 1001) < 0.006
  if (ntsc) return { base, numerator: base * 1000, denominator: 1001 }
  return { base, numerator: Math.abs(value - base) <= 0.005 ? base : value, denominator: 1 }
}

export function frameAt(seconds: number, rate: Rate) {
  return Math.round((seconds * rate.numerator) / rate.denominator)
}
