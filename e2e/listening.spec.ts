import { test, expect } from '@playwright/test'
test('blind listening requires both complete plays, keeps notes local and resets when switching encoders', async ({
  page,
}) => {
  const external: string[] = []
  page.on('request', (r) => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).hostname !== '127.0.0.1') external.push(r.url())
  })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (t: string) => {
          Reflect.set(window, 'copyTest', t)
        },
      },
    })
  })
  await page.goto('listening.html')
  const a = page.getByRole('button', { name: 'Play A', exact: true })
  const b = page.getByRole('button', { name: 'Play B', exact: true })
  const reveal = page.getByRole('button', { name: 'Show comparison', exact: true })
  const report = page.locator('#report')
  await expect(reveal).toBeDisabled()
  await expect(report).toBeHidden()
  for (const format of ['preview', 'wav', 'mp3']) {
    await page.locator('#mode').selectOption(format)
    await expect(report).toBeHidden()
    await expect(reveal).toBeDisabled()
    await a.click()
    await expect(page.locator('#status')).toContainText('A heard')
    await expect(reveal).toBeDisabled()
    await b.click()
    await expect(reveal).toBeEnabled()
    await page.locator('#device').fill('Test headphones')
    await page.locator('#a-click').check()
    await reveal.click()
    await expect(report).toBeVisible()
    await expect(page.locator('#notes')).toHaveValue(/A.*click/)
    await expect(page.locator('#notes')).toHaveValue(/Test headphones/)
    await expect(page.locator('#notes')).toHaveValue(/3840.*4370/)
    await expect(page.locator('#notes')).toHaveValue(new RegExp(format, 'i'))
    await page.locator('#copy').click()
    const safe = await page.evaluate(() => Reflect.get(window, 'copyTest'))
    expect(safe).toContain(format)
    expect(safe).toMatch(/A.*click/)
    expect(safe).not.toMatch(/Test headphones|Device/)
    await expect(report.locator('#discuss')).toHaveAttribute(
      'href',
      'https://github.com/zzgtylor/WordCut/discussions/21',
    )
    await expect(report.locator('#discuss')).toHaveAttribute('rel', /noreferrer/)
  }
  await page.getByRole('button', { name: '中文' }).click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  await page.setViewportSize({ width: 360, height: 780 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  expect(external).toEqual([])
})
