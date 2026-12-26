import { test, expect } from '@playwright/test'
import { stat } from 'node:fs/promises'
import { packProject } from '../src/projectPackage'
import { button, openMovie } from './studioHelpers'

const example = JSON.stringify({
  format: 'wordcut-edl',
  version: 2,
  title: 'Example',
  audio: { name: 'example.wav', sha256: 'b'.repeat(64), duration: 1 },
  tokens: [{ kind: 'word', text: 'Hello', start: 0, end: 1 }],
})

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
  const packed = await packProject(example, [])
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
  // A JSON-only archive must not silently pick up the previous recording.
  await expect(page.locator('.import-dialog')).not.toContainText('before.wav', { timeout: 3000 })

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

test('a damaged recording is refused before any archived media or project can be selected', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const input = page.locator('.import-dialog input[type=file]').first()
  const payload = 'original-content-for-verification'
  const buffer = Buffer.from(
    await (await packProject(example, [new File([payload], 'broken.wav')])).arrayBuffer(),
  )
  const at = buffer.indexOf(payload)
  expect(at).toBeGreaterThan(0)
  buffer[at] ^= 1
  await input.setInputFiles({ name: 'broken.wordcut.zip', mimeType: 'application/zip', buffer })
  await expect(page.getByRole('alert')).toContainText('not complete or damaged')
  await expect(page.locator('.import-dialog')).not.toContainText('broken.wav')
  await expect(page.locator('.import-dialog')).not.toContainText('project.wordcut.json')
  await input.setInputFiles('public/voice/before.wav')
  await expect(button(page, 'Transcribe locally')).toBeEnabled()
  // Both counts claim the bad recording never existed, but its directory entry remains.
  buffer.writeUInt16LE(1, buffer.length - 14)
  buffer.writeUInt16LE(1, buffer.length - 12)
  await input.setInputFiles({ name: 'short.wordcut.zip', mimeType: 'application/zip', buffer })
  await expect(page.getByRole('alert')).toContainText('not complete or damaged')
  await expect(page.locator('.import-dialog')).toContainText('before.wav')
  await expect(page.locator('.import-dialog')).not.toContainText('project.wordcut.json')
})

test('stop verification discards the pending archive without replacing the current choice', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const slice = File.prototype.slice
    const pending = new WeakSet<Blob>()
    let unblock!: () => void
    const waiting = new Promise<void>((resolve) => {
      unblock = resolve
    })
    Object.assign(window, { releasePackage: unblock })
    File.prototype.slice = function (...args) {
      const part = slice.apply(this, args)
      if (this.name === 'pending.zip') pending.add(part)
      return part
    }
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = async function () {
      if (pending.has(this)) await waiting
      return read.call(this)
    }
  })
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.locator('.import-dialog')
  const input = dialog.locator('input[type=file]').first()
  const buffer = Buffer.from(
    await (await packProject(example, [new File(['recording'], 'pending.wav')])).arrayBuffer(),
  )
  await input.setInputFiles({ name: 'pending.zip', mimeType: 'application/zip', buffer })
  await expect(dialog.getByRole('status')).toContainText('Verifying project package')
  await button(page, 'Stop verification').click()
  await expect(button(page, 'Stop verification')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { releasePackage: () => void }).releasePackage())
  await expect(dialog).not.toContainText('pending.wav')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await input.setInputFiles({ name: 'same.zip', mimeType: 'application/zip', buffer })
  await expect(dialog).toContainText('pending.wav')
})

test('a foreign ZIP containing JSON cannot replace the selected recording', async ({ page }) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.locator('.import-dialog')
  const input = dialog.locator('input[type=file]').first()
  await input.setInputFiles('public/voice/before.wav')
  const buffer = Buffer.from(
    await (await packProject('{"notes":"other app"}', [new File(['bad'], 'other.wav')])).arrayBuffer(),
  )
  await input.setInputFiles({ name: 'notes.zip', mimeType: 'application/zip', buffer })
  await expect(dialog.getByRole('alert')).toContainText('no WordCut project')
  await expect(dialog).toContainText('before.wav')
  await expect(dialog).not.toContainText('other.wav')
  await expect(button(page, 'Transcribe locally')).toBeEnabled()
})
