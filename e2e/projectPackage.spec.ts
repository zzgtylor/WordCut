import { test, expect } from '@playwright/test'
import { stat } from 'node:fs/promises'
import { button, openMovie } from './studioHelpers'

test('one file moves the edit and its recording to another computer', async ({ page, browser }, info) => {
  await openMovie(page)
  await page.locator('.words .token').first().click()
  await page.keyboard.press('Backspace')
  await expect(page.locator('.words .token.deleted')).not.toHaveCount(0)
  const cut = await page.locator('.words .token.deleted').count()
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await button(page, 'Export').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /^JSON/ }).click()
  await dialog.getByLabel('Include the original recordings').check({ timeout: 5000 })
  const pending = page.waitForEvent('download')
  await button(page, 'Export project package').click()
  const download = await pending
  expect(download.suggestedFilename()).toBe('before.wordcut.zip')
  const path = info.outputPath('before.wordcut.zip')
  await download.saveAs(path)
  const original = (await stat('public/examples/before.mp4')).size
  const { size } = await stat(path)
  expect(size).toBeGreaterThan(original)
  expect(size).toBeLessThan(original + 100000)

  // A browser that has never seen this project.
  const context = await browser.newContext({ baseURL: info.project.use.baseURL, locale: 'en-US' })
  try {
    const other = await context.newPage()
    await other.goto('./')
    await button(other, 'Import').click()
    await other.locator('.import-dialog input[type=file]').first().setInputFiles(path)
    await button(other, 'Open project').click()
    await expect(other.locator('.workspace video')).toBeVisible()
    await expect(other.locator('.words .token.deleted')).toHaveCount(cut)
    await expect(other.locator('.draft-btn.saved')).toBeVisible()
    // The restored recording is stored on its own, without the package.
    await other.reload()
    await expect(other.locator('.words .token.deleted')).toHaveCount(cut)
    await expect(other.locator('.workspace video')).toBeVisible()

    await button(other, 'Import').click()
    const broken = { name: 'x.wordcut.zip', mimeType: 'application/zip', buffer: Buffer.from('nothing') }
    await other.locator('.import-dialog input[type=file]').first().setInputFiles(broken)
    await expect(other.getByRole('alert')).toContainText('not complete or damaged')
  } finally {
    await context.close()
  }
})
