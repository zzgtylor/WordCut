import { test, expect, type Page } from '@playwright/test'
import { button, exportMovie, openMovie } from './studioHelpers'

const SOURCE = 'public/examples/before.mp4'

/** Compare a frame of the download with parts of the original recording. */
async function compare(page: Page, path: string, at: number) {
  await page.evaluate(() => {
    for (const id of ['made', 'source']) {
      const input = document.createElement('input')
      input.type = 'file'
      input.id = 'compare-' + id
      input.hidden = true
      document.body.append(input)
    }
  })
  await page.locator('#compare-made').setInputFiles(path)
  await page.locator('#compare-source').setInputFiles(SOURCE)
  return page.evaluate(async (time) => {
    const load = async (id: string) => {
      const input = document.querySelector<HTMLInputElement>('#compare-' + id)!
      const video = document.createElement('video')
      video.muted = true
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => (video.currentTime = time)
        video.onseeked = () => resolve()
        video.onerror = () => reject(Error('undecodable ' + id))
        video.src = URL.createObjectURL(input.files![0])
      })
      input.remove()
      return video
    }
    const made = await load('made')
    const source = await load('source')
    const [w, h] = [90, Math.round((90 * made.videoHeight) / made.videoWidth)]
    const draw = (video: HTMLVideoElement, x: number, width: number) => {
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const context = canvas.getContext('2d')!
      context.imageSmoothingQuality = 'high'
      context.drawImage(video, x, 0, width, video.videoHeight, 0, 0, w, h)
      return context.getImageData(0, 0, w, h).data
    }
    const frame = draw(made, 0, made.videoWidth)
    const part = (source.videoHeight * made.videoWidth) / made.videoHeight
    const difference = (focus: number) => {
      const other = draw(source, (source.videoWidth - part) * focus, part)
      return frame.reduce((sum, v, i) => sum + Math.abs(v - other[i]), 0) / (w * h * 3)
    }
    // Where the captions are: golden now, but another color in the recording.
    const behind = draw(source, source.videoWidth - part, part)
    const rows: number[] = []
    const columns: number[] = []
    for (let i = 0; i < frame.length; i += 4) {
      const golden = frame[i] > 205 && frame[i + 1] > 170 && frame[i + 2] < 145
      const change = [0, 1, 2].reduce((sum, c) => sum + Math.abs(frame[i + c] - behind[i + c]), 0)
      if (!golden || change < 120) continue
      rows.push(Math.floor(i / 4 / w) / h)
      columns.push(((i / 4) % w) / w)
    }
    return {
      width: made.videoWidth,
      height: made.videoHeight,
      duration: made.duration,
      left: difference(0),
      middle: difference(0.5),
      right: difference(1),
      gold: rows.length,
      top: Math.min(...rows),
      bottom: Math.max(...rows),
      from: Math.min(...columns),
      to: Math.max(...columns),
    }
  }, at)
}

test('a landscape recording becomes a full vertical video of the chosen part', async ({ page }, info) => {
  test.setTimeout(120000)
  await openMovie(page)
  await button(page, 'Export').click()
  const shape = page.getByLabel('Picture shape')
  const preview = page.locator('.caption-preview canvas')
  await expect(shape).toHaveValue('source', { timeout: 5000 })
  await expect(preview).toHaveCount(0)
  await shape.selectOption('9:16')
  await expect(page.getByLabel('Resolution')).toContainText('1080 × 1920')
  await page.getByLabel('Resolution').selectOption('360')
  // The part is chosen in a preview with the same proportions.
  const size = await preview.evaluate((c: HTMLCanvasElement) => c.width / c.height)
  expect(size).toBeCloseTo(9 / 16, 1)
  const position = page.getByLabel('Visible part')
  await position.fill('0')
  await preview.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('vertical-dialog.png') })
  const left = info.outputPath('left.mp4')
  await exportMovie(page, left)
  const a = await compare(page, left, 5)
  expect([a.width, a.height]).toEqual([360, 640])
  expect(a.duration).toBeCloseTo(30, 0)
  expect(a.left).toBeLessThan(8)
  expect(a.right).toBeGreaterThan(2 * a.left)

  await button(page, 'Export').click()
  await shape.selectOption('9:16')
  await page.getByLabel('Resolution').selectOption('360')
  await position.fill('100')
  await page.getByLabel('Burn captions into MP4').check()
  await page.getByRole('button', { name: 'Highlight', exact: true }).click()
  await expect(page.getByLabel('Caption style')).toHaveValue('gold')
  await preview.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('captions-dialog.png') })
  const right = info.outputPath('right.mp4')
  await exportMovie(page, right)
  const b = await compare(page, right, 5)
  expect(b.left).toBeGreaterThan(1.5 * b.right)
  // Captions stay away from the buttons of the apps.
  expect(b.gold).toBeGreaterThan(20)
  expect(b.top).toBeGreaterThan(0.12)
  expect(b.bottom).toBeLessThan(0.8)
  expect(b.from).toBeGreaterThan(0.11)
  expect(b.to).toBeLessThan(0.89)
})

test('caption changes in a landscape picture keep the captions clear of the buttons in a vertical one', async ({
  page,
}) => {
  await openMovie(page)
  await button(page, 'Export').click()
  const shape = page.getByLabel('Picture shape')
  const clear = page.getByLabel('Keep clear of short-video buttons')
  await expect(shape).toHaveValue('source', { timeout: 5000 })
  await page.getByLabel('Burn captions into MP4').check()
  await button(page, 'Highlight').click()
  await page.getByLabel('Caption size').selectOption('small')
  await page.getByLabel('Show speaker names').check()
  await expect(clear).toHaveCount(0)
  await shape.selectOption('9:16')
  await expect(clear).toBeChecked()
  await expect(page.getByLabel('Caption style')).toHaveValue('gold')
  await expect(page.getByLabel('Caption size')).toHaveValue('small')

  // A choice made here is kept in both directions.
  await clear.uncheck()
  await shape.selectOption('source')
  await page.getByLabel('Caption position').selectOption('top')
  await shape.selectOption('9:16')
  await expect(clear).not.toBeChecked()
  await clear.check()
  await shape.selectOption('source')
  await page.getByLabel('Caption position').selectOption('bottom')
  await shape.selectOption('9:16')
  await expect(clear).toBeChecked()
})
