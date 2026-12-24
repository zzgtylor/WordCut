import { link, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { exportEdit, plan, roughCut, type Format } from '../src/sdk'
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

/** A stopped run leaves either the whole file or none. Never replaces one. */
async function publish(path: string, text: string) {
  const dir = await mkdtemp(join(dirname(path), '.wordcut-'))
  try {
    await writeFile(join(dir, 'file'), text)
    await link(join(dir, 'file'), path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function cutOne(
  script: string,
  media: string,
  target: string,
  { formats, media: ext, clean }: BatchOptions,
): Promise<Omit<Item, 'name'>> {
  const project = target + '.wordcut.json'
  const wanted = [...new Set([...(ext ? [ext] : []), ...formats])]
  const present = await Promise.all(wanted.map((format) => exists(target + '.' + format)))
  const missing = wanted.filter((_, i) => !present[i])
  const started = await exists(project)
  if (started && !missing.length) return { skipped: true }
  if (!started && missing.length < wanted.length)
    throw new Error('Output already exists: ' + basename(target) + '.' + wanted[present.indexOf(true)])
  const made: string[] = []
  try {
    let applied: number | undefined
    if (!started) {
      const opened = await markVoices(await initialize(script, [media]), [media])
      const cut = roughCut(opened)
      applied = cut.applied.length
      // The project comes first. A stopped run continues from it, and so does
      // one with more formats, including what was changed in Studio since.
      await publish(project, exportEdit(cut.job, 'edl'))
      made.push(project)
    }
    // The marks are in the project since the first run.
    const job = { ...(await initialize(project, [media])), listened: true }
    for (const format of missing) {
      const path = target + '.' + format
      if (format === ext) await render(job, [media], path, { clean })
      else {
        const timeline = format === 'xml' || format === 'fcpxml'
        await publish(path, exportEdit(job, format as Format, timeline ? { paths: [media] } : {}))
      }
      made.push(path)
    }
    return {
      before: job.sources[0].duration,
      after: plan(job).duration,
      applied,
      review: roughCut(job).review.length,
      files: made,
    }
  } catch (error) {
    // Files from before this run are never in this list.
    await Promise.all(made.map((path) => rm(path, { force: true })))
    throw error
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
  const names = (await readdir(from, { withFileTypes: true }))
    .filter((f) => f.isFile() && !f.name.startsWith('.'))
    .map((f) => f.name)
    .sort()
  const scripts = names.filter((n) => transcripts.test(n))
  if (!scripts.length) throw new Error('No JSON, SRT or VTT transcripts in ' + from)
  await mkdir(to, { recursive: true })
  // Also through a link, or in other letters on a disk that ignores case.
  const [source, output] = [await stat(from), await stat(to)]
  if (source.dev === output.dev && source.ino === output.ino)
    throw new Error('Choose another folder for --out')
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
      items.push({ name, ...(await cutOne(join(from, own[0]), join(from, media[0]), target, options)) })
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
