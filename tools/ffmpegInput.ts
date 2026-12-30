import { request } from 'node:http'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export type MovieFormat = 'mov' | 'matroska'

export type StagedSource = { base: string; head: string; sha256: string; bytes: number }
export function isStaged(file: string) {
  return /^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{48}\/source\.bin$/.test(file)
}

// FFmpeg streams one part into a pipe. Wait for the private stage to persist
// its last encrypted block before allowing the concat demuxer to open it.
export async function savePart(source: Readable, dest: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{48}\/part\d{1,4}\.mkv$/.test(dest)) throw Error('storage')
  const out = request(dest, { method: 'PUT' })
  const ack = new Promise<void>((ok, fail) => {
    out.on('error', fail)
    out.once('response', (res) => {
      res.resume()
      if (res.statusCode === 201) ok()
      else fail(Error('storage'))
    })
  })
  await Promise.all([pipeline(source, out), ack])
}

// Only the CLI may auto-probe miscellaneous local inputs. A hosted render
// explicitly selects a self-contained demuxer and disables MOV references.
export function inputOptions(format?: MovieFormat, file = '') {
  const staged = !!format && isStaged(file)
  if (format && /^[a-z]+:\/\//i.test(file) && !staged) throw Error('media')
  return [
    '-protocol_whitelist',
    staged ? 'http,tcp' : format ? 'file' : 'file,pipe',
    ...(format ? ['-f', format] : []),
    ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
  ]
}
