import { test, expect } from '@playwright/test'
import { recordUnexpectedRequests } from './browserRequests'
import { button } from './studioHelpers'

const feedback = 'https://github.com/zzgtylor/WordCut/discussions/21'

test('a report is opt-in, previewed locally and shares no project data or URLs', async ({ page }) => {
  const external: string[] = []
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, external))
  await page.addInitScript(() => {
    const capture = { copy: '' }
    Object.defineProperty(window, 'capture', { value: capture })
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (t: string) => {
          capture.copy = t
        },
      },
    })
    localStorage.setItem('project-name', 'never-report-this')
  })
  await page.setViewportSize({ width: 360, height: 760 })
  await page.goto('feedback.html?file=private.mov#private-caption')
  const note = page.locator('#note')
  const copy = page.getByRole('button', { name: 'Copy note' })
  const link = page.locator('#discuss')
  await expect(copy).toBeDisabled()
  await expect(note).toHaveValue('')
  await page.locator('#device').selectOption('macSafari')
  await page.locator('#task').selectOption('phone')
  await page.locator('#result').selectOption('rotated')
  await expect(note).toHaveValue(/orientation/)
  await expect(link).toHaveAttribute('href', feedback)
  await expect(link).toHaveAttribute('rel', /noreferrer/)
  await expect(link).toHaveAttribute('target', '_blank')
  const copied = () => page.evaluate(() => Reflect.get(window, 'capture').copy)
  expect(await copied()).toBe('')
  await copy.click()
  expect(await copied()).toBe(await note.inputValue())
  expect(await copied()).not.toMatch(/private|never-report|Chrome\/|http/i)
  await page.locator('#task').selectOption('draft')
  await expect(note).toHaveValue('')
  await expect(copy).toBeDisabled()
  await page.locator('#result').selectOption('relinked')
  await page.getByRole('button', { name: '中文' }).click()
  await expect(note).toHaveValue(/重连/)
  await expect(page.locator('#result')).toHaveValue('relinked')
  await page.evaluate(() =>
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async () => {
        throw Error('denied')
      },
    }),
  )
  await page.locator('#copy').click()
  await expect(page.locator('#status')).toContainText('手动复制')
  expect(await note.evaluate((t: HTMLTextAreaElement) => t.selectionEnd - t.selectionStart)).toBe(
    (await note.inputValue()).length,
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  expect(external).toEqual([])
})

test('help and export let people open feedback in a separate tab without touching the edit', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Export').waitFor()
  await page.keyboard.press('?')
  for (const open of ['help', 'export']) {
    if (open === 'export') await button(page, 'Export').click()
    const link = page.getByRole('link', { name: 'Feedback', exact: true })
    await expect(link).toHaveAttribute('href', './feedback.html')
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', /noreferrer/)
    await page.keyboard.press('Escape')
  }
})
