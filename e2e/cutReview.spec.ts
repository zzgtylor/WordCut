import { test, expect, type Page } from '@playwright/test'
import { button, openMovie, silence, jsonFile } from './studioHelpers'
import { readFile } from 'node:fs/promises'

async function twoSeams(page: Page) {
  const pcm = silence(5)
  for (let i = 0; i < 40000; i++) {
    const t = i / 8000
    if ((t > 1.035 && t < 1.14) || (t > 1.84 && t < 1.95)) continue
    pcm.writeInt16LE(Math.round(6000 * Math.cos(i * 0.41)), 44 + i * 2)
  }
  await page.goto('./')
  await button(page, 'Import').click()
  const files = page.locator('.import-dialog input[type=file]')
  await files.first().setInputFiles({ name: 'recording.wav', mimeType: 'audio/wav', buffer: pcm })
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles(
    jsonFile(
      ['Start', 'um', 'and', 'oops', 'finish.'].map((text, i) => ({
        text,
        speaker: 'Host',
        start: i,
        end: i + 1,
      })),
    ),
  )
  await button(page, 'Open project').click()
  for (const i of [1, 3]) {
    await page.locator('.words .token').nth(i).click()
    await page.keyboard.press('Delete')
  }
  await expect(page.locator('.stats strong')).toHaveText('00:03.0')
  await button(page, 'Review cuts').click({ timeout: 3000 })
}
test('play through the actual cut contexts, stage decisions, cancel and undo the full review', async ({
  page,
}, info) => {
  await twoSeams(page)
  const dialog = page.getByRole('dialog', { name: 'Review cuts' })
  const spot = dialog.locator('.review-index')
  await expect(spot).toHaveText('1 / 2')
  await button(page, 'Listen to original').click()
  await expect(button(page, 'Stop listening')).toBeVisible()
  await button(page, 'Stop listening').click()
  await button(page, 'Play through').click()
  await expect(button(page, 'Stop sequence')).toBeVisible()
  await expect(spot).toHaveText('2 / 2', { timeout: 8500 })
  await expect(button(page, 'Stop sequence')).not.toBeVisible({ timeout: 8500 })
  await expect(dialog.getByText('Review playback finished.')).toBeVisible()
  await button(page, 'Restore audio').click()
  await button(page, 'Cancel').click()
  await expect(page.locator('.token.deleted')).toHaveText(['um', 'oops'])
  await button(page, 'Review cuts').click()
  await button(page, 'Accept cut').click()
  await expect(spot).toHaveText('2 / 2')
  await button(page, 'Restore audio').click()
  await expect(dialog.locator('.review-count')).toContainText('2 of 2')
  await dialog.screenshot({ path: info.outputPath('review.png') })
  await button(page, 'Apply review').click()
  await expect(page.locator('.token.deleted')).toHaveText(['um'])
  await expect(page.locator('.stats strong')).toHaveText('00:04.0')
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(page.locator('.token.deleted')).toHaveText(['um'])
  await button(page, 'Undo').click()
  await expect(page.locator('.token.deleted')).toHaveText(['um', 'oops'])
})
test('review across recordings keeps the right speech after restore, undo, reload and WAV export', async ({
  page,
}) => {
  // Six distinct tones let the test check the actual source order in the
  // exported PCM, independently of the transcript and its time labels.
  const tracks = [
    { name: 'first', hz: [300, 500, 700] },
    { name: 'second', hz: [900, 1100, 1300] },
  ]
  const media = tracks.map(({ name, hz }) => {
    const buffer = silence(3)
    for (let i = 0; i < 24000; i++) {
      const frequency = hz[Math.floor(i / 8000)]
      buffer.writeInt16LE(Math.round(5000 * Math.sin((2 * Math.PI * i * frequency) / 8000)), 44 + i * 2)
    }
    return { name: name + '.wav', mimeType: 'audio/wav', buffer }
  })
  const labels = tracks.map(({ name, hz }) => ({
    ...jsonFile(hz.map((n, i) => ({ text: 'Tone' + n, start: i, end: i + 1, speaker: 'Host' }))),
    name: name + '.json',
  }))
  await page.goto('./')
  await button(page, 'Import').click()
  const inputs = page.locator('.import-dialog input[type=file]')
  await inputs.first().setInputFiles(media)
  await button(page, 'Project / JSON').click()
  await inputs.last().setInputFiles(labels.reverse())
  await button(page, 'Open project').click()
  const words = page.locator('.words .token')
  await expect(words).toHaveText(tracks.flatMap((t) => t.hz.map((n) => 'Tone' + n)))
  for (const i of [1, 4]) {
    await words.nth(i).click()
    await page.keyboard.press('Delete')
  }
  const removed = page.locator('.token.deleted')
  await expect(removed).toHaveText(['Tone500', 'Tone1100'])
  await button(page, 'Review cuts').click()
  await expect(page.locator('.review-index')).toHaveText('1 / 2')
  await button(page, 'Accept cut').click()
  await expect(page.locator('.review-index')).toHaveText('2 / 2')
  await button(page, 'Restore audio').click()
  await button(page, 'Apply review').click()
  await expect(removed).toHaveText(['Tone500'])
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(removed).toHaveText(['Tone500'])
  await button(page, 'Undo').click()
  await expect(removed).toHaveText(['Tone500', 'Tone1100'])
  await button(page, 'Redo').click()
  await expect(removed).toHaveText(['Tone500'])
  await button(page, 'Export').click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export WAV').click()
  const wav = await readFile(await (await pending).path())
  const rate = wav.readUInt32LE(24),
    stride = wav.readUInt16LE(32)
  expect(wav.readUInt16LE(34)).toBe(16)
  expect(wav.readUInt32LE(40) / (rate * stride)).toBeCloseTo(5, 4)
  for (const [second, hz] of [300, 700, 900, 1100, 1300].entries()) {
    let crossings = 0
    for (let i = Math.floor(rate * (second + 0.25)); i < Math.floor(rate * (second + 0.75)); i++) {
      const off = 44 + i * stride
      if (wav.readInt16LE(off - stride) <= 0 && wav.readInt16LE(off) > 0) crossings++
    }
    expect(Math.abs(2 * crossings - hz), 'tone at second ' + second).toBeLessThanOrEqual(2)
  }
})
test('only accepted waveform proposals reach the exported WAV', async ({ page }) => {
  await twoSeams(page)
  await button(page, 'Suggest quieter edges').click()
  await expect(page.locator('.review-proposal')).toContainText('ms')
  await expect(button(page, 'Apply review')).toBeDisabled()
  await button(page, 'Accept cut').click()
  await button(page, 'Apply review').click()
  await button(page, 'Fine trim').click()
  const d = page.getByRole('dialog')
  const chooser = d.getByRole('combobox', { name: 'Choose a cut' })
  const start = d.getByRole('slider', { name: 'Cut start' })
  const end = d.getByRole('slider', { name: 'Cut end' })
  await chooser.selectOption('1')
  await expect(start).toHaveValue('0')
  await expect(end).toHaveValue('0')
  await chooser.selectOption('0')
  const left = Number(await start.inputValue()),
    right = Number(await end.inputValue())
  expect(left).toBeGreaterThan(0)
  expect(right).toBeLessThan(0)
  await button(page, 'Cancel').click()
  await button(page, 'Export').click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export WAV').click()
  const data = await readFile(await (await pending).path())
  const duration = data.readUInt32LE(40) / data.readUInt32LE(28)
  expect(duration).toBeCloseTo(3 + (left - right) / 1000, 4)
  expect(duration).toBeGreaterThan(3.12)
  expect(duration).toBeLessThan(3.21)
})
test('discarding an edge proposal does not cancel a queued restoration', async ({ page }) => {
  await twoSeams(page)
  await button(page, 'Suggest quieter edges').click()
  await expect(page.locator('.review-proposal')).toContainText('ms')
  await button(page, 'Restore audio').click()
  await button(page, 'Previous cut').click()
  await button(page, 'Discard suggestion').click()
  await expect(page.locator('.review-count')).toContainText('Restore 1', { timeout: 1500 })
  await button(page, 'Apply review').click()
  await expect(page.locator('.token.deleted')).toHaveText(['oops'])
  await expect(page.locator('.stats strong')).toHaveText('00:04.0')
})
test('even a fully removed video can be auditioned and restored on a phone', async ({ page }, info) => {
  await openMovie(page)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.setViewportSize({ width: 375, height: 720 })
  await button(page, 'Review cuts').click({ timeout: 3000 })
  await expect(button(page, 'Play through')).toBeDisabled()
  await button(page, 'Listen to original').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('video')).toBeVisible()
  await expect
    .poll(() => dialog.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime))
    .toBeGreaterThan(0.2)
  expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: info.outputPath('review-phone.png') })
  for (const width of [929, 930, 1024, 1366, 375]) {
    await page.setViewportSize({ width, height: 720 })
    const obscured = await dialog.evaluate((el) => {
      const video = el.querySelector('.video-preview')!.getBoundingClientRect()
      const controls = el.querySelectorAll(
        '.studio-hint,.review-top,.review-card,.review-progress,.review-line,.actions',
      )
      return Array.from(controls)
        .filter((control) => {
          const r = control.getBoundingClientRect()
          return (
            Math.min(r.bottom, video.bottom) > Math.max(r.top, video.top) + 1 &&
            Math.min(r.right, video.right) > Math.max(r.left, video.left) + 1
          )
        })
        .map((c) => c.className)
    })
    expect(obscured, 'video at width ' + width).toEqual([])
    expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
    if (width === 1366) await dialog.screenshot({ path: info.outputPath('review-desktop.png') })
  }
  await button(page, 'Restore audio').click()
  await button(page, 'Apply review').click()
  await expect(page.locator('.token.deleted')).toHaveCount(0)
  await expect(page.locator('.stats strong')).toHaveText('00:30.0')
})
