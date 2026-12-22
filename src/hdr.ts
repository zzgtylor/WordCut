/** VP9 levels with the largest picture and the most pixels per second. */
const LEVELS = [
  [40, 2228224, 83558400],
  [41, 2228224, 160432128],
  [50, 8912896, 311951360],
  [51, 8912896, 588251136],
  [52, 8912896, 1176502272],
  [60, 35651584, 1176502272],
  [61, 35651584, 2353004544],
  [62, 35651584, 4706009088],
]

/** Browsers encode 10-bit video as VP9 profile 2. None offers 10-bit H.264,
 * and 10-bit HEVC is missing from Chrome. */
export function hdrCodec(width: number, height: number, fps: number) {
  const size = width * height
  const [level] =
    LEVELS.find(([, picture, rate]) => size <= picture && size * fps <= rate) ?? LEVELS.at(-1)!
  return `vp09.02.${level}.10`
}
