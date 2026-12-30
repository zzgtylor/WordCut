import { test, expect, type Page } from '@playwright/test'
import { recordUnexpectedRequests } from './browserRequests'
import { readFile } from 'node:fs/promises'
import { button } from './studioHelpers'

/** The Mandarin demo with some words cut out in the middle of the voice. */
async function openCuts(page: Page, cuts: string[]) {
  // High enough to show every paragraph, so each word can be clicked.
  await page.setViewportSize({ width: 1366, height: 2600 })
  await page.goto('./')
  await button(page, 'Import').click()
  const files = page.locator('.import-dialog input[type=file]')
  await files.first().setInputFiles({
    name: 'walk.mp3',
    mimeType: 'audio/mpeg',
    buffer: await readFile('public/demo.mp3'),
  })
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles('src/demo.json')
  await button(page, 'Open project').click()
  await expect(page.locator('.import-dialog')).toHaveCount(0)
  for (const text of cuts) {
    await page.locator('.words .token').getByText(text, { exact: true }).click()
    await page.keyboard.press('Delete')
  }
  await expect(page.locator('.words .token.deleted')).toHaveText(cuts)
  await page.setViewportSize({ width: 1366, height: 768 })
  await button(page, 'Review cuts').click()
}
const listen = (page: Page) =>
  page.getByRole('button', { name: /^Let the speech model find clearer edges( \(about \d+ MB once\))?$/ })

test('the speech model finds clearer edges on this device, and one click accepts them all', async ({
  page,
}, info) => {
  const outside: string[] = []
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, outside))
  await openCuts(page, ['门口', '从', '两张'])
  const total = page.locator('.stats strong')
  const before = await total.innerText()
  await expect(listen(page)).toContainText('MB once')
  await listen(page).click()
  await expect(page.getByRole('button', { name: /^Cancel scan · / })).toBeVisible()
  const dialog = page.getByRole('dialog', { name: 'Review cuts' })
  const spot = dialog.locator('.review-index')
  await expect(dialog.getByRole('status')).toHaveText(
    '2 suggested. Listen first. Nothing changes until you accept.',
    {
      timeout: 120000,
    },
  )
  // The first cut is clean already.
  await expect(spot).toHaveText('2 / 3')
  await expect(dialog.locator('.review-proposal')).toContainText(/[+-]\d+ ms/)
  await expect(button(page, 'Apply review')).toBeDisabled()
  await button(page, 'Listen to cut').click()
  await expect(button(page, 'Stop listening')).toBeVisible()
  await expect(listen(page)).not.toContainText('MB')
  await dialog.screenshot({ path: info.outputPath('suggestions.png') })
  await page.setViewportSize({ width: 375, height: 720 })
  expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await dialog.screenshot({ path: info.outputPath('suggestions-phone.png') })
  await page.setViewportSize({ width: 1366, height: 768 })

  await button(page, 'Accept all 2 suggestions').click()
  await expect(dialog.locator('.review-count')).toContainText('2 of 3 reviewed')
  await expect(page.getByRole('button', { name: /^Accept all/ })).toHaveCount(0)
  await button(page, 'Apply review').click()
  await expect(dialog).toHaveCount(0)
  await expect(total).not.toHaveText(before)
  await button(page, 'Fine trim').click()
  const trim = page.getByRole('dialog')
  const edges = async (cut: string) => {
    await trim.getByRole('combobox', { name: 'Choose a cut' }).selectOption(cut)
    const values = ['Cut start', 'Cut end'].map((name) => trim.getByRole('slider', { name }).inputValue())
    return (await Promise.all(values)).map(Number)
  }
  expect(await edges('0')).toEqual([0, 0])
  for (const cut of ['1', '2']) expect((await edges(cut)).some((ms) => ms !== 0)).toBe(true)
  await button(page, 'Cancel').click()
  await button(page, 'Undo').click()
  await expect(total).toHaveText(before)
  expect(outside).toEqual([])
})

test('stopping the model or losing it leaves every cut as it was', async ({ page }) => {
  let wait = true
  await page.route(/\/models\/.*\/model\.int8\.onnx(?:\.parts\/[^/]+)?$/, async (route) => {
    if (wait) await new Promise((resolve) => setTimeout(resolve, 3000))
    await route.abort().catch(() => {})
  })
  await openCuts(page, ['从'])
  await listen(page).click()
  await page.getByRole('button', { name: /^Cancel scan · .*SenseVoice/ }).click()
  await expect(page.getByText('Scan cancelled. Existing cuts kept.')).toBeVisible()
  wait = false
  // The next scan loads no model, so it must not show the progress of the last one.
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = [])
    new MutationObserver(() => {
      const text = [...document.querySelectorAll('button')].find((b) => /^Cancel scan/.test(b.innerText))
      if (text) seen.push(text.innerText)
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await button(page, 'Suggest quieter edges').click()
  await expect(button(page, 'Suggest quieter edges')).toBeEnabled()
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen)
  expect(seen.length).toBeGreaterThan(0)
  for (const text of seen) expect(text).toMatch(/^Cancel scan · \d+ \/ 1$/)
  await listen(page).click()
  const dialog = page.getByRole('dialog', { name: 'Review cuts' })
  await expect(dialog).toContainText('The speech model could not run. Cuts unchanged.', { timeout: 60000 })
  await expect(dialog.locator('.review-proposal')).toHaveCount(0)
  await expect(button(page, 'Suggest quieter edges')).toBeEnabled()
})
