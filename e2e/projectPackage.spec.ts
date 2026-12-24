import { test, expect } from '@playwright/test'
import { stat } from 'node:fs/promises'
import { packProject } from '../src/projectPackage'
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

test('a package that is still being read never replaces a later choice', async ({ page }) => {
  await page.addInitScript(() => {
    const { slice, arrayBuffer } = Blob.prototype
    const slow = new WeakSet<Blob>()
    const gate = new Promise<void>((open) => Object.assign(window, { open }))
    File.prototype.slice = function (...range) {
      const part = slice.apply(this, range)
      if (this.name === 'slow.wordcut.zip') slow.add(part)
      return part
    }
    Blob.prototype.arrayBuffer = async function () {
      if (slow.has(this)) await gate
      return arrayBuffer.call(this)
    }
  })
  await page.goto('./')
  await button(page, 'Import').click()
  const input = page.locator('.import-dialog input[type=file]').first()
  const packed = await packProject('{}', [])
  const buffer = Buffer.from(await packed.arrayBuffer())
  await input.setInputFiles({ name: 'slow.wordcut.zip', mimeType: 'application/zip', buffer })
  await input.setInputFiles('public/voice/before.wav')
  await expect(button(page, 'Transcribe locally')).toBeEnabled()
  await page.evaluate(() => (window as unknown as { open: () => void }).open())
  await page.waitForTimeout(500)
  await expect(button(page, 'Transcribe locally')).toBeEnabled({ timeout: 1000 })
  await expect(page.locator('.import-dialog')).toContainText('before.wav')
  await expect(page.locator('.import-dialog')).not.toContainText('project.wordcut.json')
  // Chosen last, the same package is opened.
  await input.setInputFiles({ name: 'slow.wordcut.zip', mimeType: 'application/zip', buffer })
  await expect(page.locator('.import-dialog')).toContainText('project.wordcut.json')

  // An import that was started and canceled in the meantime does not bring it back.
  await page.reload()
  await button(page, 'Import').click()
  await input.setInputFiles('public/voice/before.wav')
  await input.setInputFiles({ name: 'slow.wordcut.zip', mimeType: 'application/zip', buffer })
  await button(page, 'Transcribe locally').click()
  await page.locator('.import-dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.evaluate(() => (window as unknown as { open: () => void }).open())
  await page.waitForTimeout(500)
  await expect(page.locator('.import-dialog')).not.toContainText('project.wordcut.json')
  await expect(button(page, 'Transcribe locally')).toBeEnabled({ timeout: 1000 })
})
