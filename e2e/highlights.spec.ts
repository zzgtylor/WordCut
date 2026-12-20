import { test, expect } from '@playwright/test'
import { recordUnexpectedRequests } from './browserRequests'
import { readFile } from 'node:fs/promises'
import { button, openMovie, exportMovie, pixels } from './studioHelpers'
test('local highlights play and render a real excerpt, reuse it in the timeline and undo with no upload', async ({
  page,
}, info) => {
  const external: string[] = []
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, external))
  const words = [
    'Welcome.',
    'What if we could save an hour?',
    'This editing trick saves 50% of your time!',
    'Use shortcuts.',
    'A small update.',
    'Thanks for coming.',
  ]
  await openMovie(
    page,
    words.map((text, i) => ({ text, start: i * 5, end: i * 5 + 5, speaker: 'Voice' })),
  )
  const d = page.getByRole('dialog')
  await expect(button(page, 'Highlights')).toBeVisible({ timeout: 1800 })
  await button(page, 'Highlights').click()
  await d.getByLabel('Target length').selectOption('10')
  const clips = d.locator('.highlight-list > li')
  expect(await clips.count()).toBeGreaterThan(1)
  await clips.first().getByRole('checkbox').check()
  await clips
    .first()
    .getByRole('button', { name: /Listen/ })
    .click()
  await expect(clips.first().getByRole('button', { name: /Stop/ })).toBeVisible()
  await page.screenshot({ path: info.outputPath('highlights.png') })
  await button(page, 'Export selection').click()
  const file = info.outputPath('excerpt.mp4')
  await exportMovie(page, file)
  expect((await pixels(page, file, 2)).duration).toBeCloseTo(10, 1)
  const tokens = page.locator('.words .token')
  await expect(tokens).toHaveCount(6)
  await button(page, 'Highlights').click()
  await d.getByLabel('Target length').selectOption('10')
  await clips.first().getByRole('checkbox').check()
  await button(page, 'Keep selection').click()
  await expect(tokens).toHaveCount(2)
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(tokens).toHaveCount(2)
  await button(page, 'Undo').click()
  await expect(tokens).toHaveText(words)
  expect(external).toEqual([])
  expect((await readFile(file)).length).toBeGreaterThan(1000)
})
