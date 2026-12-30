import { type Page } from '@playwright/test'

// Independent PCM fixture. Neither the import nor the browser test needs a model.
export function silence(seconds: number) {
  const rate = 8000
  const bytes = Buffer.alloc(44 + seconds * rate * 2)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24)
  bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  return bytes
}

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
export const jsonFile = (words: unknown) => ({
  name: 'timed.json',
  mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify(words)),
})
export const timed = (step = 10) =>
  ['Hello from Taipei!', 'Listen to this part.', 'A better opening.'].map((text, i) => ({
    start: step * i,
    end: step * (i + 1),
    speaker: 'Voice ' + (i + 1),
    text,
  }))
export async function openMovie(page: Page, words: unknown = timed()) {
  await page.goto('./')
  await button(page, 'Import').click()
  const inputs = page.locator('.import-dialog input[type=file]')
  await inputs.first().setInputFiles('public/examples/before.mp4')
  await button(page, 'Project / JSON').click()
  await inputs.last().setInputFiles(jsonFile(words))
  await button(page, 'Open project').click()
  // A previous draft can already have a video behind this dialog.
  await page.locator('.import-dialog').waitFor({ state: 'detached' })
  await page.locator('.workspace video').waitFor({ state: 'visible' })
}

export async function exportMovie(page: Page, path: string) {
  const pending = page.waitForEvent('download', { timeout: 100000 })
  await button(page, 'Export MP4').click()
  await (await pending).saveAs(path)
}

// Decode the actual download, independent of the application's preview.
export async function pixels(page: Page, path: string, at: number) {
  await page.evaluate(() => {
    const file = document.createElement('input')
    file.type = 'file'
    file.id = 'verify-frame'
    file.hidden = true
    document.body.append(file)
  })
  const input = page.locator('#verify-frame')
  await input.setInputFiles(path)
  return input.evaluate(async (node: HTMLInputElement, time) => {
    const v = document.createElement('video')
    const url = URL.createObjectURL(node.files![0])
    try {
      v.muted = true
      await new Promise<void>((resolve, reject) => {
        v.onloadeddata = () => {
          v.currentTime = time
        }
        v.onseeked = () => resolve()
        v.onerror = () => reject(Error('undecodable MP4'))
        v.src = url
      })
      const c = document.createElement('canvas')
      c.width = v.videoWidth
      c.height = v.videoHeight
      const ctx = c.getContext('2d')!
      ctx.drawImage(v, 0, 0)
      const region = (y: number) => {
        const rgb = ctx.getImageData(0, y, c.width, Math.floor(c.height * 0.3)).data
        let gold = 0,
          energy = 0
        for (let i = 0; i < rgb.length; i += 4) {
          if (rgb[i] > 205 && rgb[i + 1] > 170 && rgb[i + 2] < 145) gold++
          energy += rgb[i] + rgb[i + 1] + rgb[i + 2]
        }
        return { gold, light: energy / (0.75 * rgb.length) }
      }
      return { top: region(0), bottom: region(Math.floor(c.height * 0.7)), duration: v.duration }
    } finally {
      URL.revokeObjectURL(url)
      node.remove()
    }
  }, at)
}

/** Wide screens have a persistent panel toggle. Narrow screens open an overlay. */
export async function ensureQuickEdits(page: Page) {
  const panel = page.locator('aside#quick-edits')
  await panel.waitFor({ state: 'attached' })
  if (!(await panel.isVisible())) await button(page, 'Quick edits').click()
  await panel.waitFor({ state: 'visible' })
}
