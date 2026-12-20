import { test, expect } from '@playwright/test'
import { recordUnexpectedRequests } from './browserRequests'
import { button, jsonFile } from './studioHelpers'
test('CPU repairs a single missing span from real speech, previews, applies and restores through draft undo', async ({
  page,
}, info) => {
  const sent: string[] = []
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, sent))
  await page.goto('./')
  await button(page, 'Import').click()
  const file = page.locator('.import-dialog input[type=file]')
  await file.first().setInputFiles('public/voice/before.wav')
  await button(page, 'Project / JSON').click()
  await file.last().setInputFiles(
    jsonFile([
      { text: 'Keep me', start: 0, end: 0.12, speaker: 'John' },
      { text: 'Also keep', start: 9.7, end: 9.9, speaker: 'John' },
    ]),
  )
  await button(page, 'Open project').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const gap = page.locator('.words .token.silence')
  await expect(gap).toHaveClass(/audible/)
  await gap.click()
  await expect(button(page, 'Retranscribe selection')).toBeEnabled({ timeout: 2000 })
  await button(page, 'Retranscribe selection').click()
  const dialog = page.getByRole('dialog')
  await button(page, 'Listen to selection').click()
  await expect(button(page, 'Stop listening')).toBeVisible()
  await button(page, 'Stop listening').click()
  await dialog.getByLabel('Spoken language').selectOption('en')
  await button(page, 'Run locally').click()
  const result = dialog.locator('.recognition-result')
  await expect(result).toContainText(/frederick/i, { timeout: 100000 })
  await expect(page.locator('.words .token:not(.silence)')).toHaveCount(2)
  await page.screenshot({ path: info.outputPath('recognition.png') })
  await button(page, 'Apply transcript').click()
  const words = page.locator('.words .token:not(.silence)')
  await expect(words.first()).toHaveText('Keep me')
  await expect(words.last()).toHaveText('Also keep')
  await expect(
    page
      .locator('.words')
      .filter({ hasText: /frederick/i })
      .first(),
  ).toBeVisible()
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(words.first()).toHaveText('Keep me')
  await expect(
    page
      .locator('.words')
      .filter({ hasText: /frederick/i })
      .first(),
  ).toBeVisible()
  await button(page, 'Undo').click()
  await expect(words).toHaveText(['Keep me', 'Also keep'])
  await expect(gap).toHaveClass(/audible/)
  expect(sent).toEqual([])
})
