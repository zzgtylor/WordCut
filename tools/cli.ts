#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { text } from 'node:stream/consumers'
import { exportEdit, formats, plan, type Format, type Job } from '../src/sdk'
import { initialize, render } from './media'
import pkg from '../package.json'

const help =
  `WordCut ` +
  pkg.version +
  `
  wordcut init WORDS.json|CAPTIONS.srt|CAPTIONS.vtt|PROJECT.wordcut.json --media FILE [--media FILE ...] [--out JOB.json]
  wordcut validate JOB.json
  wordcut plan JOB.json [--out PLAN.json]
  wordcut export JOB.json --format ${formats.join('|')} [--fps 25] [--out FILE]
  wordcut render JOB.json --media FILE [--media FILE ...] --out FILE.wav|FILE.mp3|FILE.m4a|FILE.mp4 [--fps 25]

Use - instead of JOB.json for standard input. No file is overwritten.
init needs ffprobe. render needs ffprobe, ffmpeg and SHA-256 metadata.
Use --fps only for XML/FCPXML export or MP4 rendering (maximum 240).
Plans and EDL backups include deleted words. Keep them private.
`

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      out: { type: 'string', short: 'o' },
      format: { type: 'string', short: 'f' },
      media: { type: 'string', multiple: true },
      fps: { type: 'string' },
    },
  })
  if (values.version) return console.log(pkg.version)
  if (values.help || process.argv.length === 2) return process.stdout.write(help)
  const [op, file] = positionals
  if (positionals.length !== 2 || !['init', 'plan', 'validate', 'export', 'render'].includes(op))
    throw Error(help)
  const { out, format, media = [] } = values
  const fps = values.fps === undefined ? undefined : Number(values.fps)
  if ((op === 'init' || op === 'render') !== media.length > 0)
    throw Error('Use --media only with init or render, one per source')
  if (op !== 'export' && format !== undefined) throw Error('Only export accepts --format')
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
  if (op === 'init') return emit(await initialize(file, media))
  const input = file === '-' ? await text(process.stdin) : await readFile(file, 'utf8')
  const job: Job = JSON.parse(input.replace(/^\uFEFF/, ''))
  if (op === 'render') {
    if (!out) throw Error('Provide --out with a media extension')
    console.log(JSON.stringify(await render(job, media, out, fps)))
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
