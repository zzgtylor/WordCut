import type { Plugin } from 'vite'
import { createHash } from 'node:crypto'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'

// Render the brand's waveform onto a full-bleed square, inside the maskable
// safe zone. Reproducible on all build targets without native image tooling.
function chunk(type: string, body: Buffer) {
  const result = Buffer.alloc(12 + body.length)
  result.writeUInt32BE(body.length)
  result.write(type, 4)
  body.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, body.length + 8)), 8 + body.length)
  return result
}
export function appIcon(n: number) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(n)
  ihdr.writeUInt32BE(n, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const rgb = Buffer.alloc((3 * n + 1) * n)
  const strokes = [
    [8, 18, 23],
    [14, 13, 28],
    [20, 7, 22],
    [20, 28, 33],
    [26, 16, 28],
    [26, 9, 10],
    [32, 17, 23],
  ]
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const cx = ((x + 0.5) * 40) / n,
        cy = ((y + 0.5) * 40) / n
      let gap = 40
      for (const [col, start, end] of strokes)
        gap = Math.min(gap, Math.hypot(cx - col, Math.max(0, start - cy, cy - end)))
      const amount = Math.max(0, Math.min(1, ((1.65 - gap) * n) / 40 + 0.5))
      const pixel = (3 * n + 1) * y + 1 + 3 * x
      for (const [i, value] of [105, 81, 239].entries())
        rgb[pixel + i] = Math.round(value + (255 - value) * amount)
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rgb)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

export const shellAsset = (name: string) =>
  /^assets\/[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8}\.(?:js|css)$/.test(name)
export function appShell(): Plugin {
  return {
    name: 'wordcut-offline-editor',
    apply: 'build',
    enforce: 'post',
    async writeBundle({ dir }) {
      if (!dir) return
      const icons = [180, 192, 512].map((n) => 'app-icon-' + n + '.png')
      for (const n of [180, 192, 512]) await writeFile(join(dir, 'app-icon-' + n + '.png'), appIcon(n))
      const assets = (await readdir(join(dir, 'assets')))
        .map((f) => 'assets/' + f)
        .filter(shellAsset)
        .sort()
      const files = [
        'index.html',
        'brand.svg',
        'manifest.webmanifest',
        'demo.mp3',
        'demo-en.mp3',
        ...icons,
        ...assets,
      ]
      const code = await readFile('scripts/service-worker.js', 'utf8')
      const version = createHash('sha256').update(code)
      const resources = []
      for (const name of files) {
        const data = await readFile(join(dir, name))
        version.update(name).update(data)
        resources.push([
          name === 'index.html' ? './' : name,
          'sha256-' + createHash('sha256').update(data).digest('base64'),
        ])
      }
      await writeFile(
        join(dir, 'service-worker.js'),
        'const version = ' +
          JSON.stringify(version.digest('hex').slice(0, 16)) +
          '\n' +
          'const resources = ' +
          JSON.stringify(resources) +
          '\n' +
          code,
      )
    },
  }
}
