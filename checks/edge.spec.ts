import { expect, test } from '@playwright/test'
import { button } from '../e2e/studioHelpers'
test('only an explicit choice sends the four allowed values, with no referrer or retry', async ({
  page,
}) => {
  const requests: string[] = []
  await page.route('**/api/feedback', async (route) => {
    expect(route.request().headers().referer).toBeUndefined()
    requests.push(route.request().postData()!)
    await route.fulfill({ status: 204 })
  })
  await page.goto('feedback.html?file=private.mov')
  await page.locator('#device').selectOption('other')
  await page.locator('#task').selectOption('word')
  await page.locator('#result').selectOption('conflict')
  expect(requests).toHaveLength(0)
  await button(page, 'Send anonymously').click()
  await expect(page.locator('#status')).toContainText('received')
  await expect(button(page, 'Send anonymously')).toBeDisabled()
  expect(requests.map((x) => JSON.parse(x))).toEqual([
    { task: 'word', result: 'conflict', device: 'other', length: '' },
  ])
  await page.goto('./')
  await button(page, 'Export').click()
  const done = page.waitForEvent('download')
  await button(page, 'Export WAV').click()
  await done
  await expect(page.locator('.export-feedback')).toBeVisible()
  expect(requests).toHaveLength(1)
  await button(page, 'Yes').click()
  await expect(
    page.locator('.export-feedback').or(page.getByText('Thanks for your feedback')),
  ).toContainText('Thanks for your feedback')
  expect(JSON.parse(requests[1])).toEqual({ task: 'export', result: 'ok', device: 'other', length: '' })
})
for (const model of ['tiny', 'sense']) {
  test(
    'real local speech uses split ' + model + ' assets without a full model URL or an external request',
    async ({ page, context }) => {
      const parts = new Set<string>()
      const outside = new Set<string>()
      const missing: string[] = []
      context.on('request', (req) => {
        const url = new URL(req.url())
        if (url.pathname.includes('.parts/')) parts.add(url.pathname)
        if (url.protocol.startsWith('http') && url.hostname !== '127.0.0.1') outside.add(url.origin)
      })
      context.on('response', (res) => {
        if (res.status() >= 400 && res.url().includes('onnx')) missing.push(res.url())
      })
      if (model === 'tiny')
        await page.addInitScript(() =>
          Object.defineProperty(navigator, 'connection', { value: { saveData: true } }),
        )
      await page.goto('./')
      await button(page, 'Import').click()
      const d = page.getByRole('dialog')
      await d.getByLabel('Local model').selectOption(model)
      await d.locator('input[type=file]').first().setInputFiles('public/voice/before.wav')
      await button(page, 'Transcribe locally').click()
      await expect(d.getByRole('heading', { name: 'AI Rough Cut' })).toBeVisible({ timeout: 320000 })
      if (model === 'tiny') {
        await d.getByRole('button', { name: 'Close', exact: true }).click()
        await button(page, 'Import').click()
        await d.getByLabel('Local model').selectOption(model)
        await expect(d.getByText('Cached', { exact: true })).toBeVisible()
      }
      expect(parts.size).toBeGreaterThan(2)
      expect([...outside]).toEqual([])
      expect(missing).toEqual([])
    },
  )
}

test('copy success without clipboardData never asks for an export vote', async ({ page }) => {
  await page.goto('./')
  await page.locator('.words .token:not(.silence)').first().click()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } })
    window.dispatchEvent(new ClipboardEvent('copy', { cancelable: true }))
  })
  await expect(page.locator('.toast')).toContainText('Selection copied')
  expect(await page.locator('.export-feedback').count()).toBe(0)
})

test('sending blind results is voluntary and freezes only the first comparison before reveal', async ({
  page,
}) => {
  const requests: string[] = []
  await page.route('**/api/feedback', async (route) => {
    expect(route.request().headers().referer).toBeUndefined()
    requests.push(route.request().postData()!)
    await route.fulfill({ status: 204 })
  })
  await page.goto('listening.html?who=private')
  const send = button(page, 'Send anonymous comparison')
  await expect(send).toBeHidden()
  await button(page, 'Play A').click()
  await expect(page.locator('#status')).toContainText('A heard')
  await button(page, 'Play B').click()
  await expect(button(page, 'Show comparison')).toBeEnabled()
  await page.locator('#device').fill('My headphones')
  await page.locator('#a-click').check()
  await button(page, 'Show comparison').click()
  const marked = (await page.locator('#notes').inputValue())
    .split('\n')
    .find((line) => line.startsWith('A ·'))!
  const result = marked.includes('WordCut') ? 'wordcut' : 'hard'
  await page.locator('#b-attack').check()
  await button(page, 'Show comparison').click()
  await expect(send).toBeVisible()
  expect(requests).toEqual([])
  await send.click()
  await expect(page.locator('#vote-state')).toContainText('received')
  await expect(send).toBeDisabled()
  expect(requests.map((x) => JSON.parse(x))).toEqual([
    { task: 'blind-preview', result, device: 'other', length: '' },
  ])
  await button(page, 'Shuffle again').click()
  await expect(send).toBeHidden()
  await expect(page.locator('#vote-state')).toBeEmpty()
})
