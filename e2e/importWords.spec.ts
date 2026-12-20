import { test, expect } from '@playwright/test'
import { recordUnexpectedRequests } from './browserRequests'
import { readFile } from 'node:fs/promises'
import { button, jsonFile } from './studioHelpers'

test('word JSON walkthrough checks seconds, reversible cuts and content-based relinking', async ({
  page,
}) => {
  const external: string[] = []
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, external))
  await page.goto('./')
  const inputs = page.locator('.import-dialog input[type=file]')
  const open = async () => {
    await button(page, 'Import').click()
    await button(page, 'Project / JSON').click()
  }
  await open()
  await inputs.first().setInputFiles('public/demo-en.mp3')
  const examples = (await readFile('docs/import-word-json.md', 'utf8'))
    .split('## 中文')[0]
    .split('```json')
    .slice(1)
    .map((x) => JSON.parse(x.split('```')[0]))
  for (const i of [1, 3, 5]) {
    await inputs.last().setInputFiles(jsonFile(examples[i]))
    await button(page, 'Open project').click()
    await expect(page.getByText(/Word timestamps do not match/)).toBeVisible()
  }
  await inputs.last().setInputFiles(
    jsonFile([
      { text: 'hello', start: 0, end: 0.5 },
      { text: 'world', start: 1, end: 1 },
    ]),
  )
  await button(page, 'Open project').click()
  await expect(page.getByText(/Word timestamps do not match.*2/)).toBeVisible({ timeout: 3000 })
  await inputs.last().setInputFiles('src/demo-en.json')
  await button(page, 'Open project').click()
  const words = page.locator('.words .token:not(.silence)')
  await expect(words.first()).toHaveText('Sam,')
  const well = button(page, 'Well,')
  const over = button(page, 'over.')
  await well.click()
  await over.click({ modifiers: ['Shift'] })
  await page.keyboard.press('Backspace')
  await expect(well).toHaveClass(/deleted/)
  await expect(over).toHaveClass(/deleted/)
  await button(page, 'Export').click()
  await page.getByRole('dialog').getByRole('button', { name: /^JSON/ }).click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export JSON').click()
  const project = JSON.parse(await readFile(await (await pending).path(), 'utf8'))
  expect(project.audio.duration).toBeCloseTo(30, 1)
  expect(project.title).toEqual('demo-en')
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.context().setOffline(true)
  await open()
  await inputs.first().setInputFiles('public/demo.mp3')
  await inputs.last().setInputFiles(jsonFile(project))
  await button(page, 'Open project').click()
  await expect(page.getByText(/Media does not match this project/)).toBeVisible()
  await inputs.first().setInputFiles({
    name: 'renamed.mp3',
    mimeType: 'audio/mpeg',
    buffer: await readFile('public/demo-en.mp3'),
  })
  await button(page, 'Open project').click()
  await expect(page.locator('.import-dialog')).toHaveCount(0)
  await expect(well).toHaveClass(/deleted/)
  await expect(over).toHaveClass(/deleted/)
  expect(external).toEqual([])
})
