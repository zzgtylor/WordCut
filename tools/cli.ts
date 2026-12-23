#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { text } from 'node:stream/consumers'
import { exportEdit, formats, plan, roughCut, type Format, type Job } from '../src/sdk'
import { batch, batchFormats, batchMedia } from './batch'
import { initialize, markVoices, render } from './media'
import pkg from '../package.json'

const help =
  `WordCut ` +
  pkg.version +
  `
  wordcut init WORDS.json|CAPTIONS.srt|CAPTIONS.vtt|PROJECT.wordcut.json --media FILE [--media FILE ...] [--listen] [--out JOB.json]
  wordcut validate JOB.json
  wordcut plan JOB.json [--out PLAN.json]
  wordcut rough JOB.json [--out ROUGH.json]
  wordcut export JOB.json --format ${formats.join('|')} [--fps 25] [--out FILE]
  wordcut render JOB.json --media FILE [--media FILE ...] --out FILE.wav|FILE.mp3|FILE.m4a|FILE.mp4 [--fps 25] [--clean]
  wordcut batch FOLDER --out FOLDER [--format ${batchFormats.join('|')} ...] [--render wav|mp3|m4a|mp4 [--clean]]

Use - instead of JOB.json for standard input. No file is overwritten.
init needs ffprobe. render needs ffprobe, ffmpeg and SHA-256 metadata.
--listen also marks pauses in which somebody may speak. It needs ffmpeg.
Use --fps only for XML/FCPXML export or MP4 rendering (maximum 240).
--clean lowers steady background noise and sets the loudness to -16 LUFS.
rough applies the suggestions that need no listening and lists the others.
Without --listen every pause is left for you.
batch listens and does this for every recording with a JSON, SRT or VTT file of the same name.
It writes a project for Studio next to the exports and continues where it stopped.
Plans and EDL backups include deleted words. Keep them private.
`

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      out: { type: 'string', short: 'o' },
      format: { type: 'string', short: 'f', multiple: true },
      render: { type: 'string' },
      media: { type: 'string', multiple: true },
      fps: { type: 'string' },
      clean: { type: 'boolean' },
      listen: { type: 'boolean' },
    },
  })
  if (values.version) return console.log(pkg.version)
  if (values.help || process.argv.length === 2) return process.stdout.write(help)
  const [op, file] = positionals
  if (
    positionals.length !== 2 ||
    !['init', 'plan', 'validate', 'rough', 'export', 'render', 'batch'].includes(op)
  )
    throw Error(help)
  const { out, format: chosen = [], media = [] } = values
  const [format] = chosen
  const fps = values.fps === undefined ? undefined : Number(values.fps)
  if ((op === 'init' || op === 'render') !== media.length > 0)
    throw Error('Use --media only with init or render, one per source')
  if (op !== 'export' && op !== 'batch' && chosen.length)
    throw Error('Only export and batch accept --format')
  if (op === 'export' && chosen.length > 1) throw Error('Choose one --format')
  if (op !== 'batch' && values.render !== undefined) throw Error('Only batch accepts --render')
  if (op !== 'render' && !(op === 'batch' && values.render) && values.clean)
    throw Error('Use --clean with render or batch --render')
  if (op !== 'init' && values.listen) throw Error('Only init accepts --listen')
  if (
    fps !== undefined &&
    (!(fps > 0 && fps <= 240) ||
      !(
        (op === 'render' && out?.toLowerCase().endsWith('.mp4')) ||
        (op === 'export' && (format === 'xml' || format === 'fcpxml'))
      ))
  )
    throw Error('Use --fps with MP4 or timeline XML')
  const emit = async (payload: unknown) => {
    const value = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) + '\n'
    if (out) await writeFile(out, value, { flag: 'wx' })
    else process.stdout.write(value)
  }
  if (op === 'init') {
    const job = await initialize(file, media)
    return emit(values.listen ? await markVoices(job, media) : job)
  }
  if (op === 'batch') {
    if (!out) throw Error('Provide a folder with --out')
    const unknown = chosen.find((f) => !(batchFormats as readonly string[]).includes(f))
    if (unknown !== undefined) throw Error('Choose --format ' + batchFormats.join(', '))
    if (values.render !== undefined && !batchMedia(values.render))
      throw Error('Choose --render wav, mp3, m4a or mp4')
    const options = {
      formats: chosen as Format[],
      media: values.render?.toLowerCase(),
      clean: values.clean,
    }
    const report = await batch(file, out, options, (line) => console.error(line))
    console.log(JSON.stringify(report, null, 2))
    if (report.failed) process.exitCode = 1
    return
  }
  const input = file === '-' ? await text(process.stdin) : await readFile(file, 'utf8')
  const job: Job = JSON.parse(input.replace(/^\uFEFF/, ''))
  if (op === 'render') {
    if (!out) throw Error('Provide --out with a media extension')
    console.log(JSON.stringify(await render(job, media, out, { fps, clean: values.clean })))
  } else if (op === 'rough') {
    await emit(roughCut(job))
  } else if (op === 'export') {
    if (!formats.includes(format as Format)) throw Error('Choose --format ' + formats.join(', '))
    await emit(exportEdit(job, format as Format, { fps }))
  } else {
    const result = plan(job)
    await emit(
      op === 'plan'
        ? result
        : {
            valid: true,
            duration: result.duration,
            clips: result.clips.length,
            tokens: result.tokens.length,
          },
    )
  }
}
main().catch((e) => {
  console.error('wordcut: ' + (e instanceof Error ? e.message : 'invalid request'))
  process.exitCode = 1
})
