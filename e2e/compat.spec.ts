import { expect, test, type Page } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordUnexpectedRequests } from './browserRequests'
import { button, jsonFile } from './studioHelpers'

// The core path in Safari's engine, desktop and phone. The larger suite runs in
// Chrome only. Media here is WAV, so no codec from the system is needed.
const word = (page: Page, i: number) => page.locator('[data-idx="' + i + '"]')

async function open(page: Page) {
  await page.goto('./')
  await button(page, 'Import').click()
  const inputs = page.getByRole('dialog').locator('input[type=file]')
  await inputs.first().setInputFiles('public/voice/before.wav')
  await button(page, 'Project / JSON').click()
  const words = JSON.parse(await readFile('public/voice/words.json', 'utf8'))
  await inputs.last().setInputFiles(jsonFile(words))
  await button(page, 'Open project').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
}

test('edit, undo, recover after a reload and export the exact length', async ({ page }) => {
  const errors: string[] = []
  const outside: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, outside))
  await open(page)
  const target = page.locator('.words .token:not(.silence)').nth(2)
  const index = Number(await target.getAttribute('data-idx'))
  await target.click()
  // A phone has no Backspace key, so use the visible button on both.
  await page.locator('.selection button').filter({ hasText: 'Cut' }).click()
  await expect(word(page, index)).toHaveClass(/deleted/)
  await button(page, 'Undo').click()
  await expect(word(page, index)).not.toHaveClass(/deleted/)
  await button(page, 'Redo').click()
  await expect(word(page, index)).toHaveClass(/deleted/)
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(word(page, index)).toHaveClass(/deleted/)

  await button(page, 'Export').click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export WAV').click()
  const wav = await readFile(await (await pending).path())
  const source = await readFile('public/voice/before.wav')
  const seconds = (b: Buffer) => (b.length - 44) / b.readUInt32LE(28)
  // Only the one word, 0.35 s, is gone.
  expect(seconds(source) - seconds(wav)).toBeGreaterThan(0.2)
  expect(seconds(source) - seconds(wav)).toBeLessThan(0.5)
  expect(errors).toEqual([])
  expect(outside).toEqual([])
})

test('edit, undo and redo after a full browser restart with the first saved recording', async ({
  playwright,
  browserName,
  channel,
  baseURL,
  viewport,
  isMobile,
  hasTouch,
}) => {
  // A reload may keep a working Blob in memory even when the disk copy
  // contains only the WebKit storage probe. Use two separate processes.
  const dir = await mkdtemp(join(tmpdir(), 'wordcut-reopen-'))
  const session = async <T>(run: (page: Page) => Promise<T>) => {
    const context = await playwright[browserName].launchPersistentContext(dir, {
      baseURL,
      channel,
      viewport,
      isMobile,
      hasTouch,
      locale: 'en-US',
    })
    try {
      return await run(context.pages()[0] ?? (await context.newPage()))
    } finally {
      await context.close()
    }
  }
  try {
    const index = await session(async (page) => {
      await open(page)
      const target = page.locator('.words .token:not(.silence)').nth(2)
      const i = Number(await target.getAttribute('data-idx'))
      await target.click()
      await page.locator('.selection button').filter({ hasText: 'Cut' }).click()
      await expect(word(page, i)).toHaveClass(/deleted/)
      await expect(page.locator('.draft-btn.saved')).toBeVisible()
      return i
    })
    await session(async (page) => {
      await page.goto('./')
      await expect(word(page, index)).toHaveClass(/deleted/)
      await expect(page.locator('.draft-btn.saved')).toBeVisible()
      await button(page, 'Undo').click()
      await expect(word(page, index)).not.toHaveClass(/deleted/)
      await button(page, 'Redo').click()
      await expect(word(page, index)).toHaveClass(/deleted/)
    })
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('the page fits the screen and playback moves', async ({ page }) => {
  await open(page)
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
  expect(width[0]).toBeLessThanOrEqual(width[1] + 1)
  const wave = page.locator('.wave')
  const before = Number(await wave.getAttribute('aria-valuenow'))
  await button(page, 'Play').first().click()
  await expect.poll(async () => Number(await wave.getAttribute('aria-valuenow'))).toBeGreaterThan(before)
})

test('local transcription and speaker grouping run without a server', async ({ page }) => {
  test.setTimeout(420000)
  const outside: string[] = []
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, outside))
  await page.goto('./')
  await button(page, 'Import').click()
  const d = page.getByRole('dialog')
  await d.getByLabel('Local model').selectOption('tiny')
  await d.locator('input[type=file]').first().setInputFiles('public/voice/before.wav')
  await button(page, 'Transcribe locally').click()
  await expect(d.getByRole('heading', { name: 'AI Rough Cut' })).toBeVisible({ timeout: 300000 })
  await d.getByRole('button', { name: 'Close', exact: true }).click()
  expect(await page.locator('.words .token:not(.silence)').count()).toBeGreaterThan(10)
  // Phones keep the editing tools behind one button.
  if (!(await button(page, 'Speakers').isVisible())) await button(page, 'Quick edits').click()
  await button(page, 'Speakers').click()
  await button(page, 'Detect speakers').click()
  await expect(d.locator('.speaker-fields input')).not.toHaveCount(0, { timeout: 100000 })
  await expect(d).not.toContainText('The voice model did not load')
  expect(outside).toEqual([])
})

test('a Chinese page picks the model that suits the device and it runs', async ({ page }) => {
  test.setTimeout(420000)
  const { hasTouch } = test.info().project.use
  await page.addInitScript(() => localStorage.setItem('wordcut:language', 'zh'))
  await page.goto('./')
  await button(page, '导入').click()
  const d = page.getByRole('dialog')
  // The better model needs more memory than most phones give a page.
  await expect(d.getByLabel('本地模型')).toHaveValue(hasTouch ? 'base' : 'sense')
  await d.locator('input[type=file]').first().setInputFiles('public/voice/before.wav')
  await d.locator('.btn.primary', { hasText: '本地转写' }).click()
  await expect(d.getByRole('heading', { name: 'AI Rough Cut · 一键智能粗剪' })).toBeVisible({
    timeout: 300000,
  })
  await d.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.locator('.words')).toContainText(/doubts/i)
})

test('a stalled audio clock stops with a useful message and permits a retry', async ({ page }) => {
  await open(page)
  // Send real nodes far into the future while the browser reports a stopped clock.
  await page.evaluate(() => {
    Object.defineProperty(AudioContext.prototype, 'currentTime', { configurable: true, get: () => 500 })
  })
  const wave = page.locator('.wave')
  const start = Number(await wave.getAttribute('aria-valuenow'))
  await button(page, 'Play').first().click()
  await expect(page.locator('.toast')).toContainText('Check your audio output', { timeout: 15000 })
  await expect(button(page, 'Play').first()).toBeVisible()
  expect(Number(await wave.getAttribute('aria-valuenow'))).toBe(start)
  await page.evaluate(() => Reflect.deleteProperty(AudioContext.prototype, 'currentTime'))
  await button(page, 'Play').first().click()
  await expect.poll(async () => Number(await wave.getAttribute('aria-valuenow'))).toBeGreaterThan(start)
})
