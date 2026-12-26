// Node 24 + FFmpeg + a built Studio. Verifies decoded media, not just container durations.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { preview } from 'vite'
import { chromium } from '@playwright/test'
import { initialize, render } from '../tools/media.ts'
import { plan, exportEdit } from '../src/sdk.ts'

import { step, words, makeSource, readFrames, measure } from './video-clock.mjs'
import { studio } from './render-studio.mjs'

function exchange(job, path, expected) {
  const opts = { fps: 29.97, paths: [path] }
  const modern = exportEdit(job, 'fcpxml', opts)
  const legacy = exportEdit(job, 'xml', opts)
  const frames = (value) => {
    const [num, den = 1] = value.slice(0, -1).split('/').map(Number)
    return num / den / step
  }
  const a = Array.from(
    modern.matchAll(/<asset-clip [^>]*offset="([^"]+)" start="([^"]+)" duration="([^"]+)"/g),
    (m) => m.slice(1).map((v) => Math.round(frames(v))),
  )
  const b = Array.from(
    legacy.matchAll(/<start>(\d+)<\/start><end>(\d+)<\/end><in>(\d+)<\/in><out>(\d+)<\/out>/g),
    (m) => [Number(m[1]), Number(m[3]), Number(m[4]) - Number(m[3])],
  )
  assert.equal(a.length, 3)
  assert.ok(b.length >= 6)
  assert.deepEqual(a, b.slice(0, 3))
  assert.ok(legacy.includes('<timebase>30</timebase><ntsc>TRUE</ntsc>'))
  for (let i = 0; i < 3; i++) {
    const clip = expected.clips[i]
    assert.equal(a[i][0], Math.round(clip.offset / step))
    assert.equal(a[i][1], Math.round(clip.start / step))
    assert.equal(a[i][0] + a[i][2], Math.round((clip.offset + clip.end - clip.start) / step))
  }
  return { modern, legacy }
}

const keep = process.env.WORDCUT_VIDEO_RESULTS
const dir = await mkdtemp(join(keep ? resolve(keep) : tmpdir(), 'wordcut-video-'))
try {
  const server = await preview({
    base: '/WordCut/',
    preview: { host: '127.0.0.1', port: 4298, strictPort: true },
    logLevel: 'error',
  })
  try {
    const executablePath = process.env.WORDCUT_CHROME
    const browser = await chromium.launch({
      executablePath,
      channel: executablePath ? undefined : 'chrome',
      args: ['--disable-webgpu'],
    })
    try {
      const script = join(dir, 'marks.json')
      await writeFile(script, JSON.stringify(words))
      for (const mode of ['portrait', 'rotated', 'vfr', 'aac-gap']) {
        const path = makeSource(dir, mode)
        const raw = readFrames(path)
        assert.equal(raw.length, mode === 'vfr' ? 270 : 360)
        assert.ok(raw.every((f) => f.source === Math.round(f.at / step)))
        const base = await initialize(script, [path])
        const job = { ...base, edits: [{ op: 'cut', indices: [1, 3] }] }
        const expected = plan(job)
        assert.equal(expected.clips.length, 3)
        if (mode === 'portrait') {
          const { modern, legacy } = exchange(job, path, expected)
          const fcpx = join(dir, 'clock.fcpxml')
          await writeFile(fcpx, modern)
          await writeFile(join(dir, 'clock.xml'), legacy)
          if (process.env.WORDCUT_FCP_DTD)
            execFileSync('xmllint', [
              '--noout',
              '--nonet',
              '--dtdvalid',
              pathToFileURL(process.env.WORDCUT_FCP_DTD).href,
              fcpx,
            ])
        }
        for (const kind of ['studio', 'cli']) {
          const output = join(dir, mode + '-' + kind + '.mp4')
          if (kind === 'studio') await studio(browser, path, output, words)
          else await render(job, [path], output)
          measure(output, expected, kind, mode)
        }
      }
    } finally {
      await browser.close()
    }
  } finally {
    await server.close()
  }
} finally {
  if (keep) console.error('Test results in', dir)
  else await rm(dir, { recursive: true, force: true })
}
