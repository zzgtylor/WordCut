// Safari can report the same full-range sRGB metadata for two different
// AVC outputs. A canvas or limited YUV frame produces 16..235 without VUI.
// Genuine 0..255 output carries an explicit range in the SPS. Only recognize
// the simple, progressive 8-bit SPS without VUI produced by this encoder.
function appleLimitedSps(description: AllowSharedBufferSource) {
  const record = ArrayBuffer.isView(description)
    ? new DataView(description.buffer, description.byteOffset, description.byteLength)
    : new DataView(description)
  if (record.byteLength < 13 || record.getUint8(0) !== 1 || (record.getUint8(5) & 31) !== 1) return false
  const n = record.getUint16(6)
  if (n < 5 || n > 64 || n + 8 > record.byteLength || (record.getUint8(8) & 31) !== 7) return false
  const sps = new Uint8Array(record.buffer, record.byteOffset + 8, n)
  const profile = sps[1]
  if ((profile !== 66 && profile !== 77 && profile !== 100) || profile !== record.getUint8(1)) return false
  // Skip unfamiliar layouts, including escaped sequences, rather than
  // inferring a color range from an incomplete or ambiguous bitstream.
  for (let i = 2; i < n; i++) if (!sps[i - 2] && !sps[i - 1] && sps[i] === 3) return false
  let pos = 32 // NAL header, profile, constraints and level
  function bit() {
    if (pos >= 8 * n) throw new RangeError('Short AVC sequence header')
    return (sps[pos >> 3] >> (7 - (pos++ & 7))) & 1
  }
  function ue() {
    let zeros = 0
    while (!bit()) if (++zeros > 16) throw new RangeError('Invalid AVC field')
    let code = 1
    while (zeros-- > 0) code = 2 * code + bit()
    return code - 1
  }
  try {
    ue() // SPS id
    if (profile === 100 && (ue() !== 1 || ue() || ue() || bit() || bit())) return false
    ue() // frame number width
    const order = ue()
    if (order === 0) ue()
    else if (order !== 2) return false
    ue() // reference frame count
    bit() // gaps in frame numbers
    ue() // width
    ue() // height
    if (!bit()) return false // progressive frames only
    bit() // direct inference
    if (bit()) for (let i = 0; i < 4; i++) ue() // cropping
    if (bit() || !bit()) return false // no VUI, then the RBSP stop bit
    while (pos % 8) if (bit()) return false
    return pos === n * 8
  } catch {
    return false
  }
}

/** Adjust just the MP4 range flag, before the muxer consumes the metadata. */
export function correctAvcRange(config: VideoDecoderConfig | undefined, apple: boolean) {
  const color = config?.colorSpace
  if (
    apple &&
    config?.codec.startsWith('avc1.') &&
    config.description &&
    color?.fullRange &&
    color.matrix === 'bt709' &&
    color.primaries === 'bt709' &&
    color.transfer === 'iec61966-2-1' &&
    appleLimitedSps(config.description)
  ) {
    config.colorSpace = { ...color, fullRange: false }
  }
}
