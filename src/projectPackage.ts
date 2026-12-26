import { tr } from './i18n'
import type { Track } from './project'

// A package is a plain ZIP file without compression. Recordings hardly get
// smaller, and every computer can take them out again without WordCut.
export const isPackage = (file: { name: string }) => /\.zip$/i.test(file.name)
const PROJECT = 'project.wordcut.json'
const isJson = (name: string) => /\.json$/i.test(name)
const LIMIT = 0xffffffff
const CHUNK = 4 * 1024 ** 2
const MOST = 10000

// Only a project document needs to be parsed in memory. Recordings are streamed.
function checkJsonSize(size: number) {
  if (size > 128 * 1024 ** 2)
    throw new Error(
      tr(
        '包内 JSON 超过 128 MiB。请分开保存或解压后单独选择工程和原片。',
        'JSON in the package exceeds 128 MiB. Save separately or unpack and choose the project and originals directly.',
      ),
    )
}

const noProject = () =>
  new Error(tr('这个压缩包里没有 WordCut 工程。', 'There is no WordCut project in this archive.'))

// A ZIP may contain unrelated JSON (notes, transcripts, sidecars). Never
// let those switch a project restore into the loose-file batch import path.
// openDocument checks the timeline and media identity once originals are linked.
async function projectFile(file: File, signal?: AbortSignal) {
  const text = await file.text()
  signal?.throwIfAborted()
  try {
    const data = JSON.parse(text)
    return (
      data?.format === 'wordcut-edl' &&
      [1, 2, 3, 4, 5].includes(data.version) &&
      typeof data.audio?.sha256 === 'string' &&
      Array.isArray(data.tokens) &&
      (data.version !== 5 || (Array.isArray(data.assets) && Array.isArray(data.sequence)))
    )
  } catch {
    return false
  }
}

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
    signal?.throwIfAborted()
    const bytes = new Uint8Array(await data.slice(at, at + CHUNK).arrayBuffer())
    signal?.throwIfAborted()
    for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
    read(bytes.length)
  }
  signal?.throwIfAborted()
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
  const document = new Blob([project])
  checkJsonSize(document.size)
  const files = [
    { path: PROJECT, data: document },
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

// ZIP64 supplies only the fields whose legacy value is the all-ones sentinel,
// in this order. A missing or short extra field must never become a 4 GiB entry.
function storedFields(
  data: DataView,
  at: number,
  extra: number,
  length: number,
  packed: number,
  offset = 0,
) {
  if (length !== LIMIT && packed !== LIMIT && offset !== LIMIT) return { length, packed, offset }
  const stop = at + extra
  while (at + 4 <= stop) {
    const id = data.getUint16(at, true)
    let field = at + 4
    at = field + data.getUint16(at + 2, true)
    if (at > stop) throw incomplete()
    if (id !== 1) continue
    const read = (legacy: number) => {
      if (legacy !== LIMIT) return legacy
      if (field + 8 > at) throw incomplete()
      const value = Number(data.getBigUint64(field, true))
      field += 8
      if (!Number.isSafeInteger(value)) throw incomplete()
      return value
    }
    return { length: read(length), packed: read(packed), offset: read(offset) }
  }
  throw incomplete()
}

/** Check the directory and locate the stored entries without reading a whole recording. */
export async function packageDirectory(file: File, signal?: AbortSignal) {
  const view = async (from: number, length: number) => {
    signal?.throwIfAborted()
    if (!Number.isSafeInteger(from + length) || from < 0 || length < 0 || from + length > file.size)
      throw incomplete()
    const bytes = await file.slice(from, from + length).arrayBuffer()
    signal?.throwIfAborted()
    if (bytes.byteLength !== length) throw incomplete()
    return new DataView(bytes)
  }
  // Some programs add a comment after the last record.
  const tail = await view(Math.max(0, file.size - 65557), Math.min(file.size, 65557))
  let at = tail.byteLength - 22
  while (
    at >= 0 &&
    (tail.getUint32(at, true) !== 0x06054b50 || tail.getUint16(at + 20, true) !== tail.byteLength - at - 22)
  )
    at--
  if (
    at < 0 ||
    tail.getUint32(at + 4, true) !== 0 ||
    tail.getUint16(at + 8, true) !== tail.getUint16(at + 10, true)
  )
    throw incomplete()
  const footer = file.size - tail.byteLength + at
  let centralEnd = footer
  let count = tail.getUint16(at + 10, true)
  let size = tail.getUint32(at + 12, true)
  let start = tail.getUint32(at + 16, true)
  if (count === 0xffff || size === LIMIT || start === LIMIT || start + size !== footer) {
    const locator = await view(footer - 20, 20)
    if (
      locator.getUint32(0, true) !== 0x07064b50 ||
      locator.getUint32(4, true) !== 0 ||
      locator.getUint32(16, true) !== 1
    )
      throw incomplete()
    centralEnd = Number(locator.getBigUint64(8, true))
    const end = await view(centralEnd, 56)
    if (
      end.getUint32(0, true) !== 0x06064b50 ||
      end.getBigUint64(4, true) !== BigInt(footer - 20 - centralEnd - 12) ||
      centralEnd + 56 > footer - 20 ||
      end.getBigUint64(16, true) !== 0n ||
      end.getBigUint64(24, true) !== end.getBigUint64(32, true)
    )
      throw incomplete()
    const wide = (pos: number, legacy: number, sentinel: number) => {
      const value = Number(end.getBigUint64(pos, true))
      if (!Number.isSafeInteger(value) || (legacy !== sentinel && legacy !== value)) throw incomplete()
      return value
    }
    count = wide(32, count, 0xffff)
    size = wide(40, size, LIMIT)
    start = wide(48, start, LIMIT)
  }
  if (count > MOST || size > 16 * 1024 ** 2 || start + size !== centralEnd) throw incomplete()
  const directory = await view(start, size)
  const entries: { title: string; type: string; from: number; length: number; crc: number }[] = []
  let p = 0
  for (let i = 0; i < count; i++) {
    if (p + 46 > size || directory.getUint32(p, true) !== 0x02014b50) throw incomplete()
    const flags = directory.getUint16(p + 8, true)
    const method = directory.getUint16(p + 10, true)
    const crc = directory.getUint32(p + 16, true)
    const [name, extra, comment] = [28, 30, 32].map((n) => directory.getUint16(p + n, true))
    if (!name || directory.getUint16(p + 34, true) !== 0 || p + 46 + name + extra + comment > size)
      throw incomplete()
    const rawName = new Uint8Array(directory.buffer, p + 46, name)
    const path = new TextDecoder().decode(rawName)
    const { length, packed, offset } = storedFields(
      directory,
      p + 46 + name,
      extra,
      directory.getUint32(p + 24, true),
      directory.getUint32(p + 20, true),
      directory.getUint32(p + 42, true),
    )
    p += 46 + name + extra + comment
    // Folders, and the notes that macOS adds when it packs a folder again.
    const ignored = path.endsWith('/') || /(?:^|\/)(?:__MACOSX\/|\._|\.DS_Store$)/.test(path)
    if (!ignored && (method || flags & 1))
      throw new Error(
        tr(
          '这个压缩包被其他软件重新压缩或加密过。请先解压，再同时选择里面的 JSON 和原片。',
          'Another program has compressed or locked this package. Unpack it, then choose the JSON file together with the recordings.',
        ),
      )
    const header = await view(offset, 30)
    if (
      header.getUint32(0, true) !== 0x04034b50 ||
      header.getUint16(6, true) !== flags ||
      header.getUint16(8, true) !== method ||
      header.getUint16(26, true) !== name
    )
      throw incomplete()
    const localExtra = header.getUint16(28, true)
    const from = offset + 30 + name + localExtra
    if (!Number.isSafeInteger(from + packed) || from + packed > start) throw incomplete()
    const meta = await view(offset + 30, name + localExtra)
    if (!rawName.every((byte, i) => meta.getUint8(i) === byte)) throw incomplete()
    if (ignored) continue
    if (packed !== length) throw incomplete()
    // Streaming ZIP writers put the CRC and sizes after the payload (bit 3).
    // In that case the directory and the actual bytes remain authoritative.
    if (!(flags & 8)) {
      const local = storedFields(
        meta,
        name,
        localExtra,
        header.getUint32(22, true),
        header.getUint32(18, true),
      )
      if (header.getUint32(14, true) !== crc || local.length !== length || local.packed !== packed)
        throw incomplete()
    }
    const title = path.slice(path.lastIndexOf('/') + 1)
    const type = isJson(title) ? 'application/json' : (types[/[^.]*$/.exec(title)![0].toLowerCase()] ?? '')
    entries.push({ title, type, from, length, crc })
  }
  if (p !== size) throw incomplete()
  if (!entries.some((entry) => isJson(entry.title))) throw noProject()
  // Bound the verification work to the archive size, even for repeated offsets.
  let end = 0
  for (const entry of [...entries].sort((a, b) => a.from - b.from)) {
    if (entry.from < end) throw incomplete()
    end = entry.from + entry.length
  }
  return entries
}

/** Verify every payload before exposing files to the editor. The separate
 * project SHA-256 comparison still checks the identity of each original. */
export async function unpackProject(
  file: File,
  signal?: AbortSignal,
  progress?: (fraction: number) => void,
): Promise<File[]> {
  const entries = await packageDirectory(file, signal)
  for (const { title, length } of entries) if (isJson(title)) checkJsonSize(length)
  const total = entries.reduce((sum, e) => sum + e.length, 0)
  let done = 0
  const files: File[] = []
  for (const { title, type, from, length, crc } of entries) {
    signal?.throwIfAborted()
    const data = file.slice(from, from + length)
    if (
      data.size !== length ||
      (await checksum(data, signal, (bytes) => {
        done += bytes
        if (done < total) progress?.(done / total)
      })) !== crc
    )
      throw incomplete()
    files.push(new File([data], title, { type }))
  }
  let project: File | undefined
  const recordings: File[] = []
  for (const candidate of files) {
    signal?.throwIfAborted()
    if (isJson(candidate.name)) {
      if (!(await projectFile(candidate, signal))) continue
      if (project)
        throw new Error(
          tr(
            '包内有多个 WordCut 工程。请解压后选择一个工程和对应原片。',
            'This archive contains multiple WordCut projects. Unpack and select one project with its originals.',
          ),
        )
      project = candidate
    } else if (!/\.(srt|vtt)$/i.test(candidate.name)) recordings.push(candidate)
  }
  if (!project) throw noProject()
  signal?.throwIfAborted()
  progress?.(1)
  signal?.throwIfAborted()
  return [project, ...recordings]
}
