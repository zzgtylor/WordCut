type Decodable = { getCodec(): Promise<string | null>; canDecode(): Promise<boolean> }

/** hevc.js decodes in a worker of this page, without any network access. It is
 * a separate download of about 190 KB that most browsers never need. */
async function loadDecoder() {
  const { registerHevcDecoder } = await import('@hevcjs/mediabunny-plugin')
  // Kinds of HEVC that the browser can decode stay with the browser.
  await registerHevcDecoder()
}

/** Whether the picture can be decoded, in software if the browser cannot. */
export async function canDecodeVideo(track: Decodable, load = loadDecoder) {
  if (await track.canDecode()) return true
  if ((await track.getCodec()) !== 'hevc') return false
  try {
    await load()
  } catch {
    return false
  }
  return track.canDecode()
}
