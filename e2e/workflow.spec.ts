import { expect, test } from '@playwright/test'
import { button, openMovie } from './studioHelpers'

test('the practice action only selects a real take and cutting it is reversible', async ({ page }) => {
  await page.goto('./')
  await expect(button(page, 'Import')).toHaveClass(/\bprimary\b/, { timeout: 4000 })
  await expect(button(page, 'Export')).not.toHaveClass(/\bprimary\b/)
  const words = page.locator('.words .token.deleted')
  await button(page, 'Select a sample').click()
  await expect(page.locator('.selection')).toBeVisible()
  await expect(words).toHaveCount(0)
  await expect(button(page, 'Undo')).toBeDisabled()
  await expect(page.locator('.page')).toBeFocused()
  await page.locator('.selection').getByRole('button', { name: /^Cut/ }).click()
  await expect(words.first()).toBeAttached()
  await expect(button(page, 'Export')).toHaveClass(/\bprimary\b/)
  await expect(button(page, 'Review cuts')).toContainText('1')
  await button(page, 'Undo').click()
  await expect(words).toHaveCount(0)
  await expect(button(page, 'Review cuts')).toHaveCount(0)
})

test('an editor can hide the practice tip, jump using the clock and return to the document', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Dismiss tip').click({ timeout: 4000 })
  await page.reload()
  await expect(page.locator('.words .token').first()).toBeVisible()
  await expect(button(page, 'Select a sample')).toHaveCount(0)
  await button(page, 'Go to edited time').click()
  const find = page.getByRole('searchbox', { name: 'Find command or time' })
  await expect(find).toBeFocused()
  await find.fill('00:12')
  await find.press('Enter')
  await expect(page.locator('.time strong')).toHaveText('00:12.0')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.page')).toBeFocused()
})

test('Word guidance reflects real downloads and does not require a new download', async ({ page }) => {
  await page.goto('./')
  await button(page, 'Edit in Word').click()
  const current = page.getByRole('dialog').locator('li[aria-current="step"]')
  await expect(current).toContainText('Download', { timeout: 3000 })
  await expect(button(page, 'Import edits')).toBeEnabled()
  const download = page.waitForEvent('download')
  await button(page, 'Download .docx').click()
  expect((await download).suggestedFilename()).toMatch(/\.docx$/)
  await expect(current).toContainText('Edit')
  await expect(button(page, 'Import edits')).toHaveClass(/\bprimary\b/)
})

test('import and export keep the primary action in view on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  await page.goto('./')
  const panel = page.getByRole('dialog')
  for (const operation of ['Import', 'Export']) {
    await button(page, operation).click()
    const submit = panel.locator('.actions button.primary')
    await expect(submit).toBeInViewport({ ratio: 0.98, timeout: 3500 })
    if (operation === 'Export') {
      await expect(panel.getByRole('group', { name: 'Audio & video' })).toBeVisible()
      await panel
        .getByRole('group', { name: 'Text & captions' })
        .getByRole('button', { name: /SRT/ })
        .click()
      await expect(submit).toHaveText('Export SRT')
      await panel
        .getByRole('group', { name: 'Project & timeline' })
        .getByRole('button', { name: /JSON/ })
        .click()
      await expect(submit).toHaveText('Export JSON')
    }
    await expect(submit).toBeInViewport({ ratio: 0.98 })
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.keyboard.press('Escape')
  }
})

test('real media has no demo tip and keeps its source and output times separate', async ({ page }) => {
  await openMovie(page)
  await expect(button(page, 'Select a sample')).toHaveCount(0)
  await expect(button(page, 'Export')).toHaveClass(/\bprimary\b/)
  const summary = page.locator('.workspace .video-preview .edit-summary')
  // Opening Quick edits should move the summary there, never show it twice.
  const stats = page.locator('aside .stats')
  if (await stats.isVisible()) await button(page, 'Quick edits').click()
  await expect(summary).toBeVisible({ timeout: 3000 })
  await button(page, 'Quick edits').click()
  await expect(stats).toBeVisible()
  await expect(summary).toBeHidden({ timeout: 1500 })
  await button(page, 'Quick edits').click()
  await expect(stats).toBeHidden()
  await expect(summary).toBeVisible()
  const lengths = summary.locator('time')
  await expect(lengths).toHaveCount(3)
  expect(await lengths.first().textContent()).toBe(await lengths.last().textContent())
  await page.locator('.words .token').first().click()
  await page.locator('.selection').getByRole('button', { name: /^Cut/ }).click()
  await expect
    .poll(async () => (await lengths.last().textContent()) !== (await lengths.first().textContent()))
    .toBe(true)
})

test('the video controls follow playback and open only the closest edit for review', async ({ page }) => {
  await openMovie(page)
  await expect(button(page, 'Review nearest cut')).toHaveCount(0)
  await button(page, 'Play video preview').click({ timeout: 4000 })
  await expect(button(page, 'Pause')).toBeVisible()
  // A stationary pointer should not leave a pause icon over a playing face.
  await expect(button(page, 'Pause video preview').locator('svg')).toHaveCSS('opacity', '0', {
    timeout: 1500,
  })
  await button(page, 'Pause video preview').click()
  await expect(button(page, 'Play')).toBeVisible()
  const words = page.locator('.words .token')
  for (const i of [0, 2]) {
    await words.nth(i).click()
    await page.keyboard.press('Delete')
  }
  await expect(page.locator('.token.deleted')).toHaveCount(2)
  await button(page, 'Original').click()
  await button(page, 'Go to edited time').click()
  const find = page.getByRole('searchbox', { name: 'Find command or time' })
  await find.fill('00:08')
  await find.press('Enter')
  await expect(page.locator('.time strong')).toHaveText('00:08.0')
  await expect(button(page, 'Edited')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.vp-meta time')).toContainText('00:18')
  await button(page, 'Review nearest cut').click()
  await expect(page.locator('.review-index')).toHaveText('2 / 2')
  await button(page, 'Cancel').click()
  await button(page, 'Review cuts').click()
  await expect(page.locator('.review-index')).toHaveText('1 / 2')
  await button(page, 'Cancel').click()
  await expect(page.locator('.token.deleted')).toHaveCount(2)
})

for (const locale of ['zh-CN', 'en-US']) {
  test.describe(locale, () => {
    test.use({ locale })
    test('both file actions have visible labels at narrow widths', async ({ page }) => {
      await page.goto('./')
      for (const width of [320, 360, 390, 560, 720]) {
        await page.setViewportSize({ width, height: 700 })
        const header = page.getByRole('banner')
        const upload = header.getByRole('button', {
          name: locale === 'zh-CN' ? '导入' : 'Import',
          exact: true,
        })
        await expect(upload.locator('span')).toBeVisible({ timeout: 2200 })
        const labels = await header.locator('a,button').evaluateAll((nodes) =>
          nodes
            .filter((node) => {
              const box = node.getBoundingClientRect()
              return (
                box.right > innerWidth + 1 ||
                box.left < 0 ||
                !node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
              )
            })
            .map((node) => node.getAttribute('aria-label')),
        )
        expect(labels, String(width)).toEqual([])
      }
    })
  })
}

test.describe('touch video review', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 625 } })
  test('the play target leaves the picture clear and the narrow toolbar fits', async ({ page }) => {
    await openMovie(page)
    const picture = button(page, 'Play video preview')
    await expect(picture).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)', { timeout: 2000 })
    await expect(picture.locator('svg')).toHaveCSS('opacity', '1')
    await picture.tap()
    await expect(button(page, 'Pause')).toBeVisible()
    await button(page, 'Pause video preview').tap()
    await expect(button(page, 'Play')).toBeVisible()
    await picture.focus()
    await page.keyboard.press('Space')
    await expect(button(page, 'Pause')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(button(page, 'Play')).toBeVisible()
    for (const width of [320, 355, 390, 430, 768, 901, 1024]) {
      await page.setViewportSize({ width, height: 670 })
      const overflow = await page
        .locator('.doc-top, .page, .edit-bar, .transport')
        .evaluateAll((areas) =>
          areas.filter((area) => area.scrollWidth - area.clientWidth > 1).map((area) => area.className),
        )
      expect(overflow, 'width ' + width).toEqual([])
    }
  })
})

test('compact model choices and the playback deck do not clip at layout transitions', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 })
  await page.goto('./')
  await button(page, 'Import').click()
  const body = page.locator('.import-dialog .dialog-body')
  await expect(body).toBeVisible()
  expect.soft(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.keyboard.press('Escape')
  await page.locator('.words .token').first().click()
  for (const width of [568, 742, 840, 851, 900, 901, 960, 1024, 1150, 1200, 1279, 1366]) {
    await page.setViewportSize({ width, height: 700 })
    expect
      .soft(
        await page.locator('.transport').evaluate((el) => el.scrollWidth - el.clientWidth),
        String(width),
      )
      .toBeLessThanOrEqual(1)
  }
})
