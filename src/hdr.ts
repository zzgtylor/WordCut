/** Two ways to keep HDR in a browser. Apple devices play HEVC. Chrome can only
 * write it with eight bits, which still carries the HDR colors. VP9 keeps all
 * ten bits, but QuickTime and iPhones cannot play it. */
export type HdrFormat = 'hevc' | 'vp9'

type Level = readonly [level: number, picture: number, rate: number, bits: number]
/** Levels with the largest picture, the most pixels per second and the most bits per second. */
const LEVELS: Record<HdrFormat, readonly Level[]> = {
  vp9: [
    [40, 2228224, 83558400, Infinity],
    [41, 2228224, 160432128, Infinity],
    [50, 8912896, 311951360, Infinity],
    [51, 8912896, 588251136, Infinity],
    [52, 8912896, 1176502272, Infinity],
    [60, 35651584, 1176502272, Infinity],
    [61, 35651584, 2353004544, Infinity],
    [62, 35651584, 4706009088, Infinity],
  ],
  hevc: [
    [120, 2228224, 66846720, 12e6],
    [123, 2228224, 133693440, 20e6],
    [150, 8912896, 267386880, 25e6],
    [153, 8912896, 534773760, 40e6],
    [156, 8912896, 1069547520, 60e6],
    [180, 35651584, 1069547520, 60e6],
    [183, 35651584, 2139095040, 120e6],
    [186, 35651584, 4278190080, 240e6],
  ],
}

export function hdrCodec(format: HdrFormat, width: number, height: number, fps: number, bitrate = 0) {
  const size = width * height
  const levels = LEVELS[format]
  const [level] =
    levels.find(([, picture, rate, bits]) => size <= picture && size * fps <= rate && bitrate <= bits) ??
    levels.at(-1)!
  return format === 'hevc' ? `hvc1.1.6.L${level}.B0` : `vp09.02.${level}.10`
}
