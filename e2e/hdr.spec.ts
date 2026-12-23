import { test, expect, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { Input, BlobSource, MP4 } from 'mediabunny'
import { button, exportMovie, jsonFile, timed } from './studioHelpers'

// A generated 2 s gradient: 10-bit HLG HEVC, stored on its side as phones do.
const movie = 'e2e/fixtures/hlg-portrait.mp4'

async function open(page: Page) {
  await page.goto('./')
  await openFile(page, movie)
}

async function openFile(page: Page, path: string) {
  await button(page, 'Import').click()
  const inputs = page.locator('.import-dialog input[type=file]')
  await inputs.first().setInputFiles(path)
  await expect(page.locator('.import-dialog')).toContainText('choose HDR when you export')
  await button(page, 'Project / JSON').click()
  await inputs.last().setInputFiles(jsonFile(timed(0.6)))
  await button(page, 'Open project').click()
  await page.locator('.import-dialog').waitFor({ state: 'detached' })
}

/** Chrome leaves HEVC to an encoder of the system, which Linux does not have.
 * Ask the browser, not the app, so that a format missing in the app still fails. */
const writesHevc = (page: Page) =>
  page.evaluate(async () => {
    const config = { codec: 'hvc1.1.6.L120.B0', width: 320, height: 180, bitrate: 1e6, framerate: 25 }
    return !!(await VideoEncoder.isConfigSupported(config)).supported
  })
const NO_HEVC = 'This browser cannot write HEVC'

/** Leave HEVC to the bundled decoder, as Chrome on Linux does. */
const hideHevcDecoder = (page: Page) =>
  page.addInitScript(() => {
    const ask = VideoDecoder.isConfigSupported.bind(VideoDecoder)
    VideoDecoder.isConfigSupported = async (config) =>
      /^(hvc1|hev1)/.test(config.codec) ? { supported: false, config } : ask(config)
  })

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
  const offered = await color
    .locator('option')
    .evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).value))
  expect(offered).toEqual((await writesHevc(page)) ? ['sdr', 'hevc', 'vp9'] : ['sdr', 'vp9'])
  await exportMovie(page, info.outputPath('sdr.mp4'))
  const sdr = await describe(info.outputPath('sdr.mp4'))
  expect(sdr).toMatchObject({ hdr: false, size: [180, 320], audio: 'aac' })
  expect(sdr.codec).toMatch(/^avc1/)

  if (!(await dialog.isVisible())) await button(page, 'Export').click()
  await color.selectOption('vp9')
  await expect(dialog.getByLabel('Resolution')).toBeDisabled()
  await expect(dialog).toContainText('not in QuickTime')
  await page.screenshot({ path: info.outputPath('hdr.png') })
  await exportMovie(page, info.outputPath('hdr.mp4'))
  const hdr = await describe(info.outputPath('hdr.mp4'))
  expect(hdr).toMatchObject({ hdr: true, size: [180, 320], frames: sdr.frames, audio: 'aac' })
  expect(hdr.codec).toMatch(/^vp09\.02\.\d\d\.10/)
})

/** The number of bright pixels in a part of the height, by default the lower
 * half, as a browser shows the file. */
async function brightPixels(page: Page, path: string, from = 0.5, to = 1) {
  const bytes = (await readFile(path)).toString('base64')
  return page.evaluate(
    async ([data, from, to]) => {
      const video = document.createElement('video')
      video.muted = true
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
      await new Promise((resolve, reject) => {
        video.onloadeddata = resolve
        video.onerror = () => reject(new Error('cannot play'))
      })
      video.currentTime = 0.3
      await new Promise((resolve) => (video.onseeked = resolve))
      const canvas = document.createElement('canvas')
      const { videoWidth: width, videoHeight: height } = video
      Object.assign(canvas, { width, height })
      const context = canvas.getContext('2d')!
      context.drawImage(video, 0, 0)
      const top = Math.round(height * from)
      const pixels = context.getImageData(0, top, width, Math.round(height * to) - top).data
      // White text in HDR is darker than the brightest highlight.
      return pixels.filter((v, i) => i % 4 === 1 && v > 150).length
    },
    [bytes, from, to] as const,
  )
}

for (const format of ['hevc', 'vp9'])
  test(`captions are burned into an upright ${format} HDR movie`, async ({ page }, info) => {
    await open(page)
    test.skip(format === 'hevc' && !(await writesHevc(page)), NO_HEVC)
    await button(page, 'Export').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Color').selectOption(format)
    await exportMovie(page, info.outputPath('plain.mp4'))
    if (!(await dialog.isVisible())) await button(page, 'Export').click()
    await dialog.getByLabel('Color').selectOption(format)
    await dialog.getByRole('checkbox', { name: /caption/i }).check()
    await page.screenshot({ path: info.outputPath('dialog.png') })
    await exportMovie(page, info.outputPath('captions.mp4'))
    const result = await describe(info.outputPath('captions.mp4'))
    expect(result).toMatchObject({ hdr: true, size: [180, 320], audio: 'aac' })
    expect(result.codec).toMatch(format === 'hevc' ? /^hvc1\.1\.6/ : /^vp09\.02\.\d\d\.10/)
    // The gradient is dark there, so only the white letters count.
    expect(await brightPixels(page, info.outputPath('plain.mp4'))).toBe(0)
    expect(await brightPixels(page, info.outputPath('captions.mp4'))).toBeGreaterThan(100)
  })

test('an HEVC movie without captions can follow one with captions', async ({ page }, info) => {
  await open(page)
  const format = (await writesHevc(page)) ? 'hevc' : 'vp9'
  const dialog = page.getByRole('dialog')
  for (const captions of [true, false]) {
    if (!(await dialog.isVisible())) await button(page, 'Export').click()
    await dialog.getByLabel('Color').selectOption(format)
    await dialog.getByRole('checkbox', { name: /caption/i }).setChecked(captions)
    await exportMovie(page, info.outputPath(`${captions}.mp4`))
    const result = await describe(info.outputPath(`${captions}.mp4`))
    expect(result).toMatchObject({ hdr: true, size: [180, 320], audio: 'aac' })
  }
  expect(await brightPixels(page, info.outputPath('true.mp4'))).toBeGreaterThan(100)
  expect(await brightPixels(page, info.outputPath('false.mp4'))).toBe(0)
})

test('an exported 8-bit HDR movie can be edited again, before a 10-bit one', async ({ page }, info) => {
  // This browser leaves only the 8-bit kind of HEVC to the bundled decoder.
  await page.addInitScript(() => {
    const ask = VideoDecoder.isConfigSupported.bind(VideoDecoder)
    VideoDecoder.isConfigSupported = async (config) =>
      /^(hvc1|hev1)\.1\./.test(config.codec) ? { supported: false, config } : ask(config)
  })
  await open(page)
  // VP9 has ten bits, so only HEVC makes the 8-bit movie.
  test.skip(!(await writesHevc(page)), NO_HEVC)
  const dialog = page.getByRole('dialog')
  await button(page, 'Export').click()
  await dialog.getByLabel('Color').selectOption('hevc')
  await exportMovie(page, info.outputPath('8-bit.mp4'))
  await page.reload()
  for (const path of [info.outputPath('8-bit.mp4'), movie]) {
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await openFile(page, path)
    await button(page, 'Export').click()
    await dialog.getByLabel('Color').selectOption('hevc')
    await dialog.getByRole('checkbox', { name: /caption/i }).check()
    await exportMovie(page, info.outputPath('captions.mp4'))
    const result = await describe(info.outputPath('captions.mp4'))
    expect(result).toMatchObject({ hdr: true, size: [180, 320], audio: 'aac' })
    expect(await brightPixels(page, info.outputPath('captions.mp4'))).toBeGreaterThan(100)
  }
})

for (const decoder of ['own', 'bundled'])
  test(`a picture with wide pixels keeps its proportions with the ${decoder} decoder`, async ({
    page,
  }, info) => {
    if (decoder === 'bundled') await hideHevcDecoder(page)
    // Each pixel is shown a third wider than it is high, before the turn.
    const bytes = await readFile(movie)
    const shape = bytes.indexOf('pasp') + 4
    bytes.writeUInt32BE(4, shape)
    bytes.writeUInt32BE(3, shape + 4)
    await writeFile(info.outputPath('wide.mp4'), bytes)
    await page.goto('./')
    await openFile(page, info.outputPath('wide.mp4'))
    const format = (await writesHevc(page)) ? 'hevc' : 'vp9'
    const dialog = page.getByRole('dialog')
    // Captions come last, because they switch the page to the bundled decoder.
    for (const [color, captions] of [
      ['sdr', false],
      [format, false],
      [format, true],
    ] as const) {
      if (!(await dialog.isVisible())) await button(page, 'Export').click()
      await dialog.getByLabel('Color').selectOption(color)
      await dialog.getByRole('checkbox', { name: /caption/i }).setChecked(captions)
      const path = info.outputPath(`${color}-${captions}.mp4`)
      await exportMovie(page, path)
      const { hdr, size } = await describe(path)
      const [width, height] = size
      expect.soft(hdr, `HDR in ${color}`).toBe(color !== 'sdr')
      expect.soft(width / height, `${color}, captions ${captions}`).toBeCloseTo(180 / ((320 * 4) / 3), 2)
      // The gradient is bright at the top, where black bars would show.
      expect.soft(await brightPixels(page, path, 0, 0.05), `top of ${color}`).toBeGreaterThan(100)
    }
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
  await page.getByRole('dialog').getByLabel('Color').selectOption('vp9')
  await exportMovie(page, info.outputPath('moved.mp4'))
  const moved = await describe(info.outputPath('moved.mp4'))
  expect(moved).toMatchObject({ hdr: true, size: [180, 320], frames: 50, audio: 'aac' })
})

test('a browser without HEVC previews and exports the picture with the bundled decoder', async ({
  page,
}, info) => {
  await hideHevcDecoder(page)
  await page.addInitScript(() => {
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
  expect(requests.filter((url) => /^https?:/.test(url) && new URL(url).origin !== origin)).toEqual([])
})
