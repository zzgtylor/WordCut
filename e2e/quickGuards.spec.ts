import { test, expect } from '@playwright/test'
import { button, jsonFile, silence } from './studioHelpers'

test('closed mobile tools defer long transcript guards even with desktop preference open', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 820 })
  await page.addInitScript(() => localStorage.setItem('wordcut:quick-edits', 'open'))
  const workers: string[] = []
  page.on('request', (request) => workers.push(request.url()))
  await page.goto('./')
  await button(page, 'Import').click()
  const input = page.locator('.import-dialog input[type=file]')
  await input.first().setInputFiles({ name: 'long.wav', mimeType: 'audio/wav', buffer: silence(450) })
  await button(page, 'Project / JSON').click()
  const words = Array.from({ length: 1800 }, (_, i) => ({
    start: i / 4,
    end: (i + 1) / 4,
    text: i === 500 ? '嗯' : '录',
    speaker: 'A',
  }))
  await input.last().setInputFiles(jsonFile(words))
  await button(page, 'Open project').click()
  const panel = page.locator('aside#quick-edits')
  await expect(panel).toBeAttached()
  await expect(panel).toBeEmpty()
  expect(workers.filter((url) => url.includes('guard.worker'))).toHaveLength(0)
  await page.setViewportSize({ width: 901, height: 820 })
  await expect(panel.locator('.rough-start')).toBeEnabled()
  await expect.poll(() => workers.filter((url) => url.includes('guard.worker'))).toHaveLength(1)
  await page.setViewportSize({ width: 900, height: 820 })
  await expect(panel).toBeEmpty()
})
