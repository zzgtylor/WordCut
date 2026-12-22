type Decodable = { getCodec(): Promise<string | null>; canDecode(): Promise<boolean> }

/** hevc.js decodes in a worker of this page, without any network access. It is
 * a separate download of about 190 KB that most browsers never need. A hardware
 * decoder may keep its ten-bit pixels to itself. This one hands them over, at
 * about 80 frames of 1080p per second. The library keeps its first settings, so
 * always let it serve the whole page. */
export async function readHevcPixels() {
  const { registerHevcDecoder } = await import('@hevcjs/mediabunny-plugin')
  await registerHevcDecoder({ force: true })
}

/** Whether the picture can be decoded, in software if the browser cannot. */
export async function canDecodeVideo(track: Decodable, load = readHevcPixels) {
  if (await track.canDecode()) return true
  if ((await track.getCodec()) !== 'hevc') return false
  try {
    await load()
  } catch {
    return false
  }
  return track.canDecode()
}
