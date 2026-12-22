import { test, expect } from '@playwright/test'
import { recordUnexpectedRequests } from './browserRequests'
import { readFile } from 'node:fs/promises'
import { button, jsonFile } from './studioHelpers'
test('applying unchanged speakers preserves redo and the playback position', async ({ page }) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const d = page.getByRole('dialog'),
    files = d.locator('input[type=file]')
  await files.first().setInputFiles('public/demo-en.mp3')
  await button(page, 'Project / JSON').click()
  const words = JSON.parse(await readFile('src/demo-en.json', 'utf8'))
  await files
    .last()
    .setInputFiles(jsonFile(words.map((t: { text: string }) => ({ ...t, speaker: 'Narrator' }))))
  await button(page, 'Open project').click()
  const word = page.locator('.words .token:not(.silence)').nth(30)
  await word.click()
  await page.keyboard.press('Backspace')
  await button(page, 'Undo').click()
  await expect(button(page, 'Redo')).toBeEnabled()
  const wave = page.locator('.wave')
  const before = await wave.getAttribute('aria-valuenow')
  await button(page, 'Speakers').click()
  await d.getByLabel('Speaker count').selectOption('1')
  await button(page, 'Detect speakers').click()
  await expect(d.locator('.speaker-fields input')).toHaveValue('Narrator', { timeout: 60000 })
  await button(page, 'Apply speakers').click()
  await expect(d).toHaveCount(0)
  await expect(button(page, 'Redo')).toBeEnabled({ timeout: 1800 })
  await expect(button(page, 'Undo')).toBeDisabled()
  await expect(wave).toHaveAttribute('aria-valuenow', before!)
  await button(page, 'Redo').click()
  await expect(word).toHaveClass(/deleted/)
})
test('two local synthetic voices are separated without using the existing labels or a remote API, then corrected by hand', async ({
  page,
}, info) => {
  const outside: string[] = []
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, outside))
  const original = JSON.parse(await readFile('src/demo.json', 'utf8')) as {
    text: string
    speaker: string
    start: number
    end: number
  }[]
  await page.goto('./')
  await button(page, 'Import').click()
  const d = page.getByRole('dialog'),
    files = d.locator('input[type=file]')
  await files.first().setInputFiles('public/demo.mp3')
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles(jsonFile(original.map((t) => ({ ...t, speaker: 'Unlabelled' }))))
  await button(page, 'Open project').click()
  await expect(d).toHaveCount(0)
  await expect(button(page, 'Speakers')).toBeEnabled({ timeout: 2000 })
  await button(page, 'Speakers').click()
  await button(page, 'Detect speakers').click()
  await expect(d.locator('.speaker-fields input')).toHaveCount(2, { timeout: 60000 })
  await expect(d).not.toContainText('The voice model did not load')
  await d.locator('.speaker-fields input').nth(0).fill('Host')
  await d.locator('.speaker-fields input').nth(1).fill('Guest')
  const turns = d.locator('.passage-list > li')
  expect(await turns.count()).toBeGreaterThan(5)
  await turns.first().getByRole('button').click()
  await expect(turns.first().getByRole('button')).toHaveAttribute('aria-pressed', 'true')
  await turns.first().getByRole('button').click()
  await page.screenshot({ path: info.outputPath('speakers.png') })
  await turns.first().locator('select').selectOption('1')
  await button(page, 'Apply speakers').click()
  await expect(d).toHaveCount(0)
  await expect(page.locator('.rename-speaker').first()).toContainText('Guest')
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(page.locator('.rename-speaker').first()).toContainText('Guest')
  await button(page, 'Undo').click()
  await expect(page.locator('.rename-speaker').first()).toContainText('Unlabelled')
  expect(outside).toEqual([])
})
test('speaker grouping still works, and says so, when the voice model cannot load', async ({ page }) => {
  await page.route('**/models/**/wespeaker*/**', (route) => route.abort())
  await page.goto('./')
  await button(page, 'Speakers').click()
  await button(page, 'Detect speakers').click()
  const d = page.getByRole('dialog')
  await expect(d.locator('.speaker-fields input')).toHaveCount(2, { timeout: 60000 })
  await expect(d).toContainText('The voice model did not load')
})
