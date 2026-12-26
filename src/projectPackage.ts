import { tr } from './i18n'
import type { Track } from './project'

// A package is a plain ZIP file without compression. Recordings hardly get
// smaller, and every computer can take them out again without WordCut.
export const isPackage = (file: { name: string }) => /\.zip$/i.test(file.name)
const PROJECT = 'project.wordcut.json'
const isProject = (name: string) => /\.json$/i.test(name)
const LIMIT = 0xffffffff
const CHUNK = 4 * 1024 ** 2
const MOST = 10000

/** The recordings that a project backup refers to, in the same order. */
export function usedRecordings(track: Track): Track[] {
  if (!track.assets || !track.sequence) return [track]
  return [...new Set([0, ...track.sequence.map((s) => s.asset)])].map((i) => track.assets![i])
}

const types: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
}

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n
})
export async function checksum(data: Blob, signal: AbortSignal | undefined, read: (bytes: number) => void) {
  let crc = 0xffffffff
  for (let at = 0; at < data.size; at += CHUNK) {
    const bytes = new Uint8Array(await data.slice(at, at + CHUNK).arrayBuffer())
    signal?.throwIfAborted()
    for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
    read(bytes.length)
  }
  return ~crc >>> 0
}

type Field = [size: 2 | 4 | 8, value: number]
function record(...fields: (Field | Uint8Array)[]) {
  const length = fields.reduce((sum, f) => sum + (f instanceof Uint8Array ? f.length : f[0]), 0)
  const bytes = new Uint8Array(length)
  const view = new DataView(bytes.buffer)
  let at = 0
  for (const field of fields) {
    if (field instanceof Uint8Array) {
      bytes.set(field, at)
      at += field.length
      continue
    }
    const [size, value] = field
    if (size === 2) view.setUint16(at, value, true)
    else if (size === 4) view.setUint32(at, value, true)
    else view.setBigUint64(at, BigInt(value), true)
    at += size
  }
  return bytes
}

/** The parts of a ZIP file around its content, with 64-bit sizes where needed. */
export function zipHeaders(entries: { path: string; size: number; crc: number }[]) {
  const now = new Date()
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const day = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const local: Uint8Array<ArrayBuffer>[] = []
  const directory: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  for (const { path, size, crc } of entries) {
    const name = new TextEncoder().encode(path)
    const large = size >= LIMIT
    const far = offset >= LIMIT
    const shown = large ? LIMIT : size
    // Names are UTF-8. The content is stored without compression.
    const common = (extra: number): Field[] => [
      [2, large || far ? 45 : 20],
      [2, 0x0800],
      [2, 0],
      [2, time],
      [2, day],
      [4, crc],
      [4, shown],
      [4, shown],
      [2, name.length],
      [2, extra],
    ]
    const sizes: Field[] = large
      ? [
          [8, size],
          [8, size],
        ]
      : []
    const start = large ? record([2, 1], [2, 16], ...sizes) : new Uint8Array()
    const header = record([4, 0x04034b50], ...common(start.length), name, start)
    const place: Field[] = far ? [[8, offset]] : []
    const long =
      large || far ? record([2, 1], [2, (large ? 16 : 0) + (far ? 8 : 0)], ...sizes, ...place) : start
    directory.push(
      record(
        ...([[4, 0x02014b50], [2, 45], ...common(long.length)] as Field[]),
        ...([
          [2, 0],
          [2, 0],
          [2, 0],
          [4, 0],
          [4, far ? LIMIT : offset],
        ] as Field[]),
        name,
        long,
      ),
    )
    local.push(header)
    offset += header.length + size
  }
  const size = directory.reduce((sum, d) => sum + d.length, 0)
  const count = entries.length
  const wide = offset >= LIMIT
  const end64 = wide
    ? [
        record(
          [4, 0x06064b50],
          [8, 44],
          [2, 45],
          [2, 45],
          [4, 0],
          [4, 0],
          [8, count],
          [8, count],
          [8, size],
          [8, offset],
        ),
        record([4, 0x07064b50], [4, 0], [8, offset + size], [4, 1]),
      ]
    : []
  const end = record(
    ...([
      [4, 0x06054b50],
      [2, 0],
      [2, 0],
      [2, count],
      [2, count],
    ] as Field[]),
    ...([
      [4, size],
      [4, wide ? LIMIT : offset],
      [2, 0],
    ] as Field[]),
  )
  return { local, central: record(...directory, ...end64, end) }
}

/** The browser copies the recordings from disk to disk when the package is
 * saved. They are read once before, for the checksums, but never kept. */
export async function packProject(
  project: string,
  recordings: File[],
  signal?: AbortSignal,
  progress?: (fraction: number) => void,
): Promise<Blob> {
  signal?.throwIfAborted()
  if (recordings.length >= MOST)
    throw new Error(tr('录音太多，一个工程包放不下。', 'Too many recordings for one package.'))
  const files = [
    { path: PROJECT, data: new Blob([project]) },
    ...recordings.map((data, i) => {
      // A folder for each recording keeps equal names apart.
      const name = data.name.replace(/[\\/:*?"<>|\p{Cc}]/gu, '-').replace(/^\.+/, '-') || 'recording'
      return { path: `media/${i + 1}/${name}`, data: data as Blob }
    }),
  ]
  const total = files.reduce((sum, { data }) => sum + data.size, 0)
  let done = 0
  const entries = []
  for (const { path, data } of files) {
    try {
      const crc = await checksum(data, signal, (bytes) => progress?.((done += bytes) / total))
      entries.push({ path, size: data.size, crc })
    } catch {
      signal?.throwIfAborted()
      const name = path.slice(path.lastIndexOf('/') + 1)
      throw new Error(
        tr(
          `读不到“${name}”。原片可能被移动或修改过，请重新导入后再打包。`,
          `Could not read “${name}”. It may have been moved or changed. Import it again before packing.`,
        ),
      )
    }
  }
  const { local, central } = zipHeaders(entries)
  return new Blob([...files.flatMap(({ data }, i) => [local[i], data]), central], {
    type: 'application/zip',
  })
}

const incomplete = () =>
  new Error(
    tr(
      '工程包不完整或已损坏。请重新复制一份完整的文件。',
      'The project package is not complete or damaged. Please copy the whole file again.',
    ),
  )

/** The project file and its recordings, which stay parts of the package. */
export async function unpackProject(file: File): Promise<File[]> {
  const view = async (from: number, length: number) => {
    if (!(from >= 0 && length >= 0 && from + length <= file.size)) throw incomplete()
    return new DataView(await file.slice(from, from + length).arrayBuffer())
  }
  // Some programs add a comment after the last record.
  const tail = await view(Math.max(0, file.size - 65557), Math.min(file.size, 65557))
  let at = tail.byteLength - 22
  while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at--
  if (at < 0) throw incomplete()
  let count = tail.getUint16(at + 10, true)
  let size = tail.getUint32(at + 12, true)
  let start = tail.getUint32(at + 16, true)
  if (count === 0xffff || size === LIMIT || start === LIMIT) {
    if (at < 20 || tail.getUint32(at - 20, true) !== 0x07064b50) throw incomplete()
    const end = await view(Number(tail.getBigUint64(at - 12, true)), 56)
    if (end.getUint32(0, true) !== 0x06064b50) throw incomplete()
    count = Number(end.getBigUint64(32, true))
    size = Number(end.getBigUint64(40, true))
    start = Number(end.getBigUint64(48, true))
  }
  if (count > MOST || size > 16 * 1024 ** 2) throw incomplete()
  const directory = await view(start, size)
  const files: File[] = []
  for (let p = 0, i = 0; i < count; i++) {
    if (p + 46 > size || directory.getUint32(p, true) !== 0x02014b50) throw incomplete()
    const locked = directory.getUint16(p + 8, true) & 1
    const method = directory.getUint16(p + 10, true)
    const crc = directory.getUint32(p + 16, true)
    const packed = directory.getUint32(p + 20, true)
    let length = directory.getUint32(p + 24, true)
    const [name, extra, comment] = [28, 30, 32].map((n) => directory.getUint16(p + n, true))
    let offset = directory.getUint32(p + 42, true)
    if (p + 46 + name + extra + comment > size) throw incomplete()
    const path = new TextDecoder().decode(new Uint8Array(directory.buffer, p + 46, name))
    for (let e = p + 46 + name, stop = e + extra; e + 4 <= stop;) {
      const [id, bytes] = [directory.getUint16(e, true), directory.getUint16(e + 2, true)]
      let field = e + 4
      e = field + bytes
      if (id !== 1) continue
      const next = () => {
        if (field + 8 > Math.min(e, stop)) throw incomplete()
        return Number(directory.getBigUint64((field += 8) - 8, true))
      }
      if (length === LIMIT) length = next()
      if (packed === LIMIT) next()
      if (offset === LIMIT) offset = next()
    }
    p += 46 + name + extra + comment
    // Folders, and the notes that macOS adds when it packs a folder again.
    if (path.endsWith('/') || /(?:^|\/)(?:__MACOSX\/|\._|\.DS_Store$)/.test(path)) continue
    if (method || locked)
      throw new Error(
        tr(
          '这个压缩包被其他软件重新压缩或加密过。请先解压，再同时选择里面的 JSON 和原片。',
          'Another program has compressed or locked this package. Unpack it, then choose the JSON file together with the recordings.',
        ),
      )
    const header = await view(offset, 30)
    if (header.getUint32(0, true) !== 0x04034b50) throw incomplete()
    const from = offset + 30 + header.getUint16(26, true) + header.getUint16(28, true)
    if (from + length > file.size) throw incomplete()
    const title = path.slice(path.lastIndexOf('/') + 1)
    const type = isProject(title)
      ? 'application/json'
      : (types[/[^.]*$/.exec(title)![0].toLowerCase()] ?? '')
    const data = file.slice(from, from + length)
    // Recordings are compared by their SHA-256 when the project is opened.
    if (isProject(title) && (await checksum(data, undefined, () => {})) !== crc) throw incomplete()
    files.push(new File([data], title, { type }))
  }
  if (!files.some((f) => isProject(f.name)))
    throw new Error(tr('这个压缩包里没有 WordCut 工程。', 'There is no WordCut project in this archive.'))
  return files
}
