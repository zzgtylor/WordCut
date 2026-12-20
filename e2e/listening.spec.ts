import { test, expect } from '@playwright/test'
import { recordUnexpectedRequests } from './browserRequests'
test('blind listening requires both complete plays, keeps notes local and resets when switching encoders', async ({
  page,
}) => {
  const external: string[] = []
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, external))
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
    const localNote = await page.locator('#notes').inputValue()
    await page.locator('#copy').click()
    const safe = await page.evaluate(() => Reflect.get(window, 'copyTest'))
    expect(safe).toContain(format)
    expect(safe).toMatch(/A.*click/)
    expect(safe).not.toMatch(/Test headphones|Device/)
    await expect(page.locator('#notes')).toHaveValue(localNote, { timeout: 1600 })
    await expect(page.locator('#share-note')).toBeHidden()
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

test('denied and delayed clipboard access selects only the device-free listening note for the current comparison', async ({
  page,
}) => {
  await page.addInitScript(() => {
    let count = 0
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          Reflect.set(window, 'attemptedNote', text)
          if (count++ === 1)
            await new Promise<void>((resolve) => Reflect.set(window, 'finishDenied', resolve))
          throw new Error('No clipboard access')
        },
      },
    })
  })
  await page.goto('listening.html')
  await page.locator('#a').click()
  await expect(page.locator('#status')).toContainText('A heard')
  await page.locator('#b').click()
  await expect(page.locator('#reveal')).toBeEnabled()
  await page.locator('#device').fill('Private monitor model')
  await page.locator('#reveal').click()
  const note = page.locator('#notes'),
    shared = page.locator('#share-note')
  const full = await note.inputValue()
  expect(full).toContain('Private monitor model')
  await page.locator('#copy').click()
  const sent = await page.evaluate(() => Reflect.get(window, 'attemptedNote'))
  expect(sent).not.toMatch(/Private monitor|Device|设备/)
  await expect(note).toHaveValue(full, { timeout: 1500 })
  await expect(shared).toBeFocused()
  await expect(shared).toHaveValue(sent)
  expect(
    await shared.evaluate((t: HTMLTextAreaElement) => t.value.slice(t.selectionStart, t.selectionEnd)),
  ).toBe(sent)
  await page.locator('#device').fill('Another private device')
  await expect(shared).toBeHidden()
  // Wait on the real handler, not just the clipboard stub. The reset itself
  // already satisfies the assertions below until the delayed rejection arrives.
  await page.locator('#copy').evaluate((button: HTMLButtonElement) => {
    const copy = button.onclick
    if (!copy) throw new Error('Missing copy handler')
    button.onclick = (event) => {
      const task = copy.call(button, event)
      Reflect.set(window, 'pendingCopy', task)
      return task
    }
  })
  await page.locator('#copy').click()
  await page.waitForFunction(() => Reflect.has(window, 'finishDenied'))
  await page.locator('#again').click()
  await page.evaluate(async () => {
    const pending = Reflect.get(window, 'pendingCopy')
    if (!(pending instanceof Promise)) throw new Error('Copy did not start')
    Reflect.get(window, 'finishDenied')()
    await pending
  })
  await expect(page.locator('#report')).toBeHidden()
  await expect(note).toHaveValue('')
  await expect(shared).toBeHidden()
  await expect(shared).toHaveValue('')
  await expect(page.locator('#copy-state')).toHaveText('')
  await expect(page.locator('#a')).toBeFocused()
})
