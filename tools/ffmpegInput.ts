export type MovieFormat = 'mov' | 'matroska'

// Only the CLI may auto-probe miscellaneous local inputs. A hosted render
// explicitly selects a self-contained demuxer and disables MOV references.
export function inputOptions(format?: MovieFormat) {
  return [
    '-protocol_whitelist',
    format ? 'file' : 'file,pipe',
    ...(format ? ['-f', format] : []),
    ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
  ]
}
