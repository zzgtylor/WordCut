import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { exportEdit, plan, roughCut, type Format, type Job } from '../src/sdk'
import { initialize, markVoices, render } from './media'

export const batchFormats = ['txt', 'srt', 'vtt', 'fcpxml', 'xml'] as const
export type BatchOptions = {
  formats: readonly Format[]
  /** wav, mp3, m4a or mp4. */
  media?: string
  clean?: boolean
}
type Item = {
  name: string
  /** Seconds before and after. */
  before?: number
  after?: number
  applied?: number
  /** Suggestions that nobody has listened to. They are still in the recording. */
  review?: number
  files?: string[]
  skipped?: true
  error?: string
}
const recordings = /\.(?:mp4|m4v|mov|webm|mkv|mp3|m4a|aac|wav|flac|ogg|opus)$/i
const transcripts = /\.(?:json|srt|vtt)$/i
const stem = (name: string) => name.replace(/(?:\.wordcut)?\.[^.]+$/i, '')
const same = (name: string) => stem(name).normalize().toLowerCase()
const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

async function cutOne(script: string, media: string, target: string, options: BatchOptions): Promise<Item> {
  const { formats, media: ext, clean } = options
  const opened = await markVoices(await initialize(script, [media]), [media])
  const { job: cut, applied, review } = roughCut(opened)
  // The finished project replaces the list of steps, so nothing is replayed.
  const project = exportEdit(cut, 'edl')
  const job: Job = { version: 1, sources: opened.sources, project: JSON.parse(project) }
  const made: string[] = []
  const write = async (path: string, text: string) => {
    await writeFile(path, text, { flag: 'wx' })
    made.push(path)
  }
  try {
    if (ext) {
      const path = target + '.' + ext
      await render(job, [media], path, { clean })
      made.push(path)
    }
    for (const format of formats) {
      const timeline = format === 'xml' || format === 'fcpxml'
      await write(target + '.' + format, exportEdit(job, format, timeline ? { paths: [media] } : {}))
    }
    // The project comes last. It marks the recording as finished.
    await write(target + '.wordcut.json', project)
  } catch (error) {
    // Files from before this run are never in this list.
    await Promise.all(made.map((path) => rm(path, { force: true })))
    throw error
  }
  return {
    name: '',
    before: opened.sources[0].duration,
    after: plan(job).duration,
    applied: applied.length,
    review: review.length,
    files: made,
  }
}

/** Rough cut every recording of a folder that has a transcript with the same name. */
export async function batch(
  folder: string,
  out: string,
  options: BatchOptions,
  progress: (line: string) => void = () => {},
) {
  const [from, to] = [resolve(folder), resolve(out)]
  if (from === to) throw new Error('Choose another folder for --out')
  const names = (await readdir(from, { withFileTypes: true }))
    .filter((f) => f.isFile() && !f.name.startsWith('.'))
    .map((f) => f.name)
    .sort()
  const scripts = names.filter((n) => transcripts.test(n))
  if (!scripts.length) throw new Error('No JSON, SRT or VTT transcripts in ' + from)
  await mkdir(to, { recursive: true })
  const items: Item[] = []
  for (const key of new Set(scripts.map(same))) {
    const [own, media] = [scripts, names.filter((n) => recordings.test(n))].map((list) =>
      list.filter((n) => same(n) === key),
    )
    const name = stem(own[0])
    progress(`${items.length + 1}  ${name}`)
    const target = join(to, name)
    try {
      if (own.length > 1) throw new Error('More than one transcript: ' + own.join(', '))
      if (!media.length) throw new Error('No recording with the same name')
      if (media.length > 1) throw new Error('More than one recording: ' + media.join(', '))
      if (await exists(target + '.wordcut.json')) {
        items.push({ name, skipped: true })
        continue
      }
      items.push({ ...(await cutOne(join(from, own[0]), join(from, media[0]), target, options)), name })
    } catch (error) {
      items.push({ name, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return {
    done: items.filter((i) => i.files).length,
    skipped: items.filter((i) => i.skipped).length,
    failed: items.filter((i) => i.error).length,
    items,
  }
}
export const batchMedia = (ext: string) => ['wav', 'mp3', 'm4a', 'mp4'].includes(ext.toLowerCase())
