import { checksum, zipHeaders } from './projectPackage'
import { tr } from './i18n'

const maxFile = 24 * 1024 * 1024
const main = 'word/document.xml',
  notes = 'word/comments.xml'
const maxPart = (path: string) => (path === main ? 16 : 2) * 1024 * 1024
const tooLarge = () =>
  new Error(
    tr(
      '文稿过大，请拆分工程后导出。',
      'Split this project into shorter transcripts before exporting to Word.',
    ),
  )
const invalid = () =>
  new Error(
    tr(
      '请使用完整的 WordCut .docx 文档。请勿加密或嵌入附件。',
      'Use a complete WordCut .docx without encryption or embedded files.',
    ),
  )
const crc = (data: Blob) => checksum(data, undefined, () => {})
export const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export async function packWord(files: { path: string; content: string }[]) {
  const entries = await Promise.all(
    files.map(async ({ path, content }) => {
      const data = new Blob([content])
      if ((path === main || path === notes) && data.size > maxPart(path)) throw tooLarge()
      return { path, data, size: data.size, crc: await crc(data) }
    }),
  )
  const { local, central } = zipHeaders(entries)
  const result = new Blob([...entries.flatMap(({ data }, i) => [local[i], data]), central], {
    type: docxType,
  })
  if (result.size > maxFile) throw tooLarge()
  return result
}

// Read only document text and comments. The archive never becomes files on disk.
// Office producers may use stored or raw-deflate entries and data descriptors.
async function readParts(file: Blob) {
  if (file.size < 22 || file.size > maxFile) throw invalid()
  const view = new DataView(await file.arrayBuffer())
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const u16 = (i: number) => view.getUint16(i, true)
  const u32 = (i: number) => view.getUint32(i, true)
  const name = (i: number, size: number) => decoder.decode(new Uint8Array(view.buffer, i, size))
  let end = file.size - 22
  while (
    end >= Math.max(0, file.size - 65557) &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== file.size)
  )
    end--
  if (end < Math.max(0, file.size - 65557) || u32(end + 4) !== 0) throw invalid()
  const count = u16(end + 10)
  let at = u32(end + 16)
  if (!count || count > 512 || count !== u16(end + 8) || at + u32(end + 12) !== end) throw invalid()
  const limit = at
  const seen = new Set<string>()
  let document = '',
    comments = ''
  for (let entry = 0; entry < count; entry++) {
    if (at + 46 > end || u32(at) !== 0x02014b50) throw invalid()
    const flags = u16(at + 8),
      method = u16(at + 10),
      digest = u32(at + 16),
      packed = u32(at + 20),
      size = u32(at + 24)
    const n = u16(at + 28),
      local = u32(at + 42)
    const path = name(at + 46, n)
    at += 46 + n + u16(at + 30) + u16(at + 32)
    if (
      at > end ||
      !n ||
      seen.has(path.toLowerCase()) ||
      /(?:^|\/)\.\.(?:\/|$)|^\/|[\\\0]|vbaproject|\/embeddings\/|\/activex\//i.test(path)
    )
      throw invalid()
    seen.add(path.toLowerCase())
    if ((flags & ~0x80e) !== 0 || (method !== 0 && method !== 8)) throw invalid()
    if (path !== main && path !== notes) continue
    if (
      local + 30 > limit ||
      u32(local) !== 0x04034b50 ||
      u16(local + 6) !== flags ||
      u16(local + 8) !== method ||
      name(local + 30, u16(local + 26)) !== path
    )
      throw invalid()
    const start = local + 30 + u16(local + 26) + u16(local + 28)
    if (!size || size > maxPart(path) || start + packed > limit || (!method && size !== packed))
      throw invalid()
    const data = file.slice(start, start + packed)
    const uncompressed =
      method === 8 ? data.stream().pipeThrough(new DecompressionStream('deflate-raw')) : data.stream()
    const reader = uncompressed.getReader()
    let offset = 0
    const bytes = new Uint8Array(size)
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value.length > bytes.length - offset) {
        await reader.cancel().catch(() => {})
        throw invalid()
      }
      bytes.set(value, offset)
      offset += value.length
    }
    if (offset !== size || (await crc(new Blob([bytes]))) !== digest) throw invalid()
    const xml = decoder.decode(bytes)
    if (/<!\s*(DOCTYPE|ENTITY)|\0/i.test(xml)) throw invalid()
    if (path === main) document = xml
    else comments = xml
  }
  if (!document || at !== end) throw invalid()
  return { document, comments }
}
export async function wordParts(file: Blob) {
  try {
    return await readParts(file)
  } catch {
    throw invalid()
  }
}
