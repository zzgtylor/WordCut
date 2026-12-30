import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { movieEdit } from '../src/movieClient'
import { renderMovie, container } from '../cloud/movie/render'
import type { Track } from '../src/project'
import type { Token } from '../src/edl'
import { movieManifest } from '../src/movieProtocol'

test('the cloud decoder accepts only self-contained video containers', () => {
  assert.equal(container(Buffer.from('000000186674797069736f6d', 'hex')), 'mov')
  assert.equal(container(Buffer.from('1a45dfa39f4286810142', 'hex')), 'matroska')
  for (const data of ['#EXTM3U', 'ffconcat version 1.0', '', 'file picture.mp4', '#!/bin/sh'])
    assert.throws(() => container(Buffer.from(data)), /media/)
})
const ffmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0
test(
  'cloud MP4 uses the Studio clock, honors anamorphic displays and strips tags',
  { skip: !ffmpeg },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'wordcut-movie-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'source.bin')
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=720x576:r=25:d=4',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=4',
      '-vf',
      'setsar=64/45',
      '-metadata',
      'title=Private Talk',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      '-f',
      'mp4',
      path,
    ])
    const data = await readFile(path)
    const track = {
      file: new File([new Uint8Array(data)], 'name.mp4'),
      duration: 4,
      hash: createHash('sha256').update(data).digest('hex'),
      video: { width: 1024, height: 576, fps: 25 },
    } as Track
    const tokens: Token[] = [0, 1, 2, 3].map((n) => ({
      kind: 'word',
      text: 'word',
      speaker: 'A',
      start: n,
      end: n + 1,
      deleted: n === 1,
    }))
    const job = movieManifest(JSON.parse(await movieEdit(track, tokens, 480).manifest.text()))
    const progress: number[] = []
    const report = (n: number) => progress.push(n)
    await assert.rejects(renderMovie(dir, { ...job, expected: 3.8 }, report), /timing/)
    const wrong = structuredClone(job)
    wrong.doc.assets[0].sha256 = '0'.repeat(64)
    await assert.rejects(renderMovie(dir, wrong, report), /source/)
    await renderMovie(dir, job, report)
    const probe = JSON.parse(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', join(dir, 'result.mp4')],
        { encoding: 'utf8' },
      ),
    )
    const [v, a] = probe.streams
    assert.equal(v.codec_name, 'h264')
    assert.equal(a.codec_name, 'aac')
    assert.ok(Math.abs(v.width / v.height - 16 / 9) < 0.01)
    assert.ok(v.height <= 480)
    assert.equal(v.sample_aspect_ratio, '1:1')
    assert.ok(Math.abs(Number(v.duration) - job.expected) < 0.05)
    assert.ok(Math.abs(Number(a.duration) - job.expected) < 0.05)
    assert.ok(progress.some((n) => n > 0))
    assert.doesNotMatch(JSON.stringify(probe), /Private Talk/)
    await writeFile(path, 'bad data')
    await assert.rejects(renderMovie(dir, job, report), /source|media/)
  },
)

test('a later video batch measures its offset in frames and reports seconds only once', async () => {
  const { videoProgress } = await import('../tools/media')
  // The second kept interval starts 60 seconds into a four-minute edit.
  assert.ok(Math.abs(videoProgress(1500, 25, 60, 240) - 0.415) < 1e-6)
  assert.equal(videoProgress(0, 30, 0, 90), 0.05)
  assert.equal(videoProgress(2997, 29.97, 90, 160), 0.78)
})
