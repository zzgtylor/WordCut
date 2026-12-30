import { isStaged, type StagedSource } from '../../tools/ffmpegInput'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { probe, render } from '../../tools/media'
import { plan, type Job } from '../../src/sdk'
import { MOVIE_CLIPS, MOVIE_SECONDS, type MovieManifest } from '../../src/movieProtocol'
import { DECODER_DRIFT } from '../../src/mp3Recovery'

export function container(bytes: Buffer) {
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') return 'mov'
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x1a45dfa3) return 'matroska'
  throw Error('media')
}
async function fileHeader(path: string, bytes: number) {
  if ((await stat(path)).size !== bytes) throw Error('source')
  const f = await open(path, 'r')
  const header = Buffer.alloc(12)
  try {
    await f.read(header, 0, header.length, 0)
  } finally {
    await f.close()
  }
  return header
}

export async function renderMovie(
  dir: string,
  manifest: MovieManifest,
  progress: (p: number) => void,
  stage?: StagedSource,
) {
  const path = stage ? stage.base + 'source.bin' : join(dir, 'source.bin')
  const { doc, bytes, expected, resolution } = manifest
  if (stage && (!isStaged(path) || stage.bytes !== bytes || stage.sha256 !== doc.assets[0].sha256))
    throw Error('source')
  const format = container(stage ? Buffer.from(stage.head, 'hex') : await fileHeader(path, bytes))
  const { metadata } = await probe(path, format, manifest.tracks)
  if (
    metadata.duration > MOVIE_SECONDS + DECODER_DRIFT ||
    Math.abs(metadata.duration - doc.assets[0].duration) > DECODER_DRIFT
  )
    throw Error('source')
  const job: Job = {
    version: 1,
    sources: [{ ...metadata, sha256: doc.assets[0].sha256 }],
    project: { ...doc, format: 'wordcut-edl', version: 5, title: 'WordCut' },
  }
  const result = (() => {
    try {
      return plan(job)
    } catch {
      throw Error('source')
    }
  })()
  if (Math.abs(result.duration - expected) > 0.001 || result.clips.length > MOVIE_CLIPS)
    throw Error('timing')
  progress(0.02)
  // The stage hashes the upload, or render() hashes the file. Verify the real
  // source and both output stream clocks before linking the finished MP4.
  await render(job, [path], join(dir, 'result.mp4'), {
    movie: { format, resolution, progress, stage, tracks: manifest.tracks },
  }).catch((e) => {
    if (/matching original|sha-256/i.test(String(e))) throw Error('source')
    throw e
  })
}
