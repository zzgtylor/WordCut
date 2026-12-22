import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { Input, BlobSource, MP4 } from 'mediabunny'
import { button, exportMovie, jsonFile, timed } from './studioHelpers'

// A generated 2 s gradient: 10-bit HLG HEVC, stored on its side as phones do.
const movie = 'e2e/fixtures/hlg-portrait.mp4'

async function open(page: Page) {
  await page.goto('./')
  await button(page, 'Import').click()
  const inputs = page.locator('.import-dialog input[type=file]')
  await inputs.first().setInputFiles(movie)
  await expect(page.locator('.import-dialog')).toContainText('choose HDR when you export')
  await button(page, 'Project / JSON').click()
  await inputs.last().setInputFiles(jsonFile(timed(0.6)))
  await button(page, 'Open project').click()
  await page.locator('.import-dialog').waitFor({ state: 'detached' })
}

async function describe(path: string) {
  const input = new Input({ source: new BlobSource(new Blob([await readFile(path)])), formats: [MP4] })
  const video = (await input.getPrimaryVideoTrack())!
  const result = {
    codec: (await video.getCodecParameterString())!,
    hdr: await video.hasHighDynamicRange(),
    size: [await video.getDisplayWidth(), await video.getDisplayHeight()],
    frames: (await video.computePacketStats()).packetCount,
    audio: await (await input.getPrimaryAudioTrack())?.getCodec(),
  }
  input.dispose()
  return result
}

test('an upright HDR recording can stay HDR and still exports SDR by default', async ({ page }, info) => {
  await open(page)
  await button(page, 'Export').click()
  const dialog = page.getByRole('dialog')
  const color = dialog.getByLabel('Color')
  await expect(color).toHaveValue('sdr')
  await exportMovie(page, info.outputPath('sdr.mp4'))
  const sdr = await describe(info.outputPath('sdr.mp4'))
  expect(sdr).toMatchObject({ hdr: false, size: [180, 320], audio: 'aac' })
  expect(sdr.codec).toMatch(/^avc1/)

  if (!(await dialog.isVisible())) await button(page, 'Export').click()
  await color.selectOption('hdr')
  await expect(dialog.getByLabel('Resolution')).toBeDisabled()
  await expect(dialog).toContainText('not in QuickTime')
  await page.screenshot({ path: info.outputPath('hdr.png') })
  await exportMovie(page, info.outputPath('hdr.mp4'))
  const hdr = await describe(info.outputPath('hdr.mp4'))
  expect(hdr).toMatchObject({ hdr: true, size: [180, 320], frames: sdr.frames, audio: 'aac' })
  expect(hdr.codec).toMatch(/^vp09\.02\.\d\d\.10/)
})

test('HDR survives moving a paragraph', async ({ page }, info) => {
  await open(page)
  const words = page.locator('.words .token:not(.silence)')
  await words.nth(2).click()
  await page.keyboard.press('Control+x')
  await expect(words).toHaveCount(2)
  await words.first().click()
  await page.keyboard.press('Control+v')
  await expect(words.first()).toHaveText('A better opening.')
  await button(page, 'Export').click()
  await page.getByRole('dialog').getByLabel('Color').selectOption('hdr')
  await exportMovie(page, info.outputPath('moved.mp4'))
  const moved = await describe(info.outputPath('moved.mp4'))
  expect(moved).toMatchObject({ hdr: true, size: [180, 320], frames: 50, audio: 'aac' })
})

test('a browser without HEVC previews and exports the picture with the bundled decoder', async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const ask = VideoDecoder.isConfigSupported.bind(VideoDecoder)
    VideoDecoder.isConfigSupported = async (config) =>
      /^(hvc1|hev1)/.test(config.codec) ? { supported: false, config } : ask(config)
    const { set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!
    Object.defineProperty(HTMLVideoElement.prototype, 'src', {
      set(this: HTMLVideoElement) {
        set!.call(this, 'data:video/mp4;base64,AAAA')
      },
    })
  })
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  await open(page)
  const picture = page.locator('.workspace .vp-picture canvas')
  await expect(picture).toBeVisible()
  // The gradient runs from dark to bright.
  const range = () =>
    picture.evaluate((canvas: HTMLCanvasElement) => {
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
      const red = data.filter((_, i) => i % 4 === 0)
      return red.reduce((a, b) => Math.max(a, b), 0) - red.reduce((a, b) => Math.min(a, b), 255)
    })
  await expect.poll(range).toBeGreaterThan(150)
  await expect(picture).toHaveJSProperty('width', 180)
  await page.screenshot({ path: info.outputPath('preview.png') })
  await button(page, 'Export').click()
  await exportMovie(page, info.outputPath('sdr.mp4'))
  const result = await describe(info.outputPath('sdr.mp4'))
  expect(result).toMatchObject({ hdr: false, size: [180, 320] })
  const { origin } = new URL(page.url())
  expect(requests.filter((url) => /^https?:/.test(url) && !url.startsWith(origin))).toEqual([])
})
