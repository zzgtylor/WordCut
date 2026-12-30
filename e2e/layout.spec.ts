import { expect, test } from '@playwright/test'
import { button, openMovie } from './studioHelpers'

for (const locale of ['zh-CN', 'en-US']) {
  test.describe(locale, () => {
    test.use({ locale })
    test('editing statistics remain in view on laptop displays', async ({ page }) => {
      await page.goto('./')
      await page.locator('.stats strong').last().waitFor()
      for (const [width, height] of [
        [1366, 768],
        [1280, 800],
        [1024, 700],
        [1440, 900],
      ]) {
        await page.setViewportSize({ width, height })
        const { stats, edge } = await page.evaluate(() => ({
          stats: document.querySelector('.stats')!.getBoundingClientRect().bottom,
          edge: document.querySelector('aside')!.getBoundingClientRect().bottom,
        }))
        expect.soft(stats, `${width}×${height}`).toBeLessThanOrEqual(edge + 1)
      }
    })
    test('the selection bar stays outside the readable text on compact screens', async ({ page }) => {
      await page.goto('./')
      await page.locator('.words .token').first().waitFor()
      for (const [width, height] of [
        [390, 844],
        [360, 720],
        [320, 645],
      ]) {
        await page.setViewportSize({ width, height })
        await page.locator('.words .token').first().click()
        const pageRect = await page.locator('.page').boundingBox()
        const selected = await page.locator('.selection').boundingBox()
        expect.soft(pageRect!.y + pageRect!.height).toBeLessThanOrEqual(selected!.y + 1)
        expect.soft(selected!.height).toBeLessThanOrEqual(54)
        expect.soft(selected!.x).toBeGreaterThanOrEqual(0)
        await page.keyboard.press('Escape')
      }
    })
  })
}

test('correction notices leave undo, redo, text and playback controls accessible immediately', async ({
  page,
}, info) => {
  await openMovie(page)
  const word = page.locator('.words .token').first()
  await expect(word).toHaveText('Hello from Taipei!')
  await word.dblclick()
  const field = page.getByRole('textbox', { name: 'Correct transcript' })
  await field.fill('Taipei')
  await field.press('Enter')
  const notice = page.locator('.toast')
  await expect(notice).toContainText('Audio unchanged')
  for (const [width, height] of [
    [1366, 768],
    [320, 645],
    [390, 844],
    [1024, 700],
  ]) {
    await page.setViewportSize({ width, height })
    const blocked = await notice.evaluate((el) => {
      const a = el.getBoundingClientRect()
      const areas = document.querySelectorAll('header,.doc-top,.edit-bar,.page,.deck,.video-preview')
      return Array.from(areas)
        .filter((target) => {
          const b = target.getBoundingClientRect()
          return (
            Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 &&
            Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1
          )
        })
        .map((target) => target.className || target.tagName)
    })
    expect(blocked, 'notice at width ' + width).toEqual([])
    await expect(button(page, 'Dismiss notification')).toBeInViewport()
    if (width === 390 || width === 1366)
      await page.screenshot({ path: info.outputPath('notice-' + width + '.png') })
  }
  await button(page, 'Undo').click({ timeout: 1500 })
  await expect(word).toHaveText('Hello from Taipei!')
  await expect(notice).toContainText('Undone')
  await button(page, 'Redo').click({ timeout: 1500 })
  await expect(word).toHaveText('Taipei')
  await button(page, 'Dismiss notification').click()
  await expect(notice).toHaveCount(0)
})

// Each size gets its own Playwright page and audio context, including on failure.
for (const [width, height] of [
  [667, 375],
  [568, 320],
  [320, 480],
  [812, 375],
]) {
  test(`short windows keep editing and playback reachable at ${width} × ${height}`, async ({
    page,
  }, info) => {
    await openMovie(page)
    const first = page.locator('.words .token').first()
    await expect(first).toHaveText('Hello from Taipei!')
    await page.setViewportSize({ width, height })
    await first.dblclick({ timeout: 2500 })
    const field = page.getByRole('textbox', { name: 'Correct transcript' })
    await field.fill('Opening')
    await field.press('Enter')
    const notice = page.locator('.toast')
    await expect(notice).toContainText('Audio unchanged')
    const fits = async (stage: string) => {
      const box = await page.locator('.page').evaluate((el) => {
        const app = el.closest('.studio')!
        const doc = el.closest('.document')!
        const bounds = doc.getBoundingClientRect()
        const workspace = doc.closest('.workspace')!.getBoundingClientRect()
        const bar = doc.querySelector('.selection')?.getBoundingClientRect()
        const text = el.getBoundingClientRect()
        return {
          // The transcript has a minimum height even if its grid row collapses.
          slack: Math.abs(workspace.bottom - bounds.bottom),
          spill: Math.max(
            bounds.top - text.top,
            text.bottom - bounds.bottom,
            (bar?.bottom ?? 0) - bounds.bottom,
          ),
          room: el.clientHeight,
          overflow: app.scrollWidth - app.clientWidth,
          canScroll:
            app.scrollHeight <= app.clientHeight + 1 ||
            ['auto', 'scroll'].includes(getComputedStyle(app).overflowY),
        }
      })
      const context = width + '×' + height + ' ' + stage
      expect(box.slack, context).toBeLessThanOrEqual(1)
      expect(box.spill, context).toBeLessThanOrEqual(1)
      expect(box.room, context).toBeGreaterThanOrEqual(80)
      expect(box.overflow, context).toBeLessThanOrEqual(1)
      expect(box.canScroll, context).toBe(true)
    }
    await fits('after correction')
    // Dismiss the known correction notice here. The brief Undo notice can
    // expire on its own without changing the playback check.
    await notice.getByRole('button', { name: 'Dismiss notification' }).click({ timeout: 1800 })
    await expect(notice).toBeHidden()
    await first.scrollIntoViewIfNeeded()
    await expect(first).toBeInViewport({ ratio: 0.95, timeout: 1500 })
    await first.click({ timeout: 1500 })
    await expect(page.locator('.selection')).toBeVisible()
    await fits('with selection')
    const cc = button(page, 'Live caption preview')
    await cc.click()
    await expect(cc).toHaveAttribute('aria-pressed', 'true')
    const compact = button(page, 'Compact caption preview')
    await compact.click()
    await expect(compact).toHaveAttribute('aria-pressed', 'true')
    await expect(first).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Hide video preview').click()
    const show = button(page, 'Show video preview')
    await expect(show).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('.workspace video')).toHaveCount(0)
    await expect(first).toHaveAttribute('aria-pressed', 'true')
    await fits('preview hidden with selection')
    await page.keyboard.press('ControlOrMeta+f')
    await expect(page.getByPlaceholder('Search the transcript')).toBeFocused()
    await fits('preview hidden with search')
    await show.click()
    await expect(button(page, 'Hide video preview')).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('.workspace video')).toBeVisible()
    await fits('with search')
    await expect(cc).toHaveAttribute('aria-pressed', 'true')
    await expect(compact).toHaveAttribute('aria-pressed', 'true')
    await compact.click()
    await cc.click()
    await expect(cc).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByPlaceholder('Search the transcript')).toBeVisible()
    await button(page, 'Close search').click({ timeout: 1800 })
    await button(page, 'Undo').click({ timeout: 1800 })
    await expect(first).toHaveText('Hello from Taipei!')
    const clock = async () => Number(await page.locator('.wave').getAttribute('aria-valuenow'))
    const before = await clock()
    await button(page, 'Play').click({ timeout: 2000 })
    await expect
      .poll(clock, {
        timeout: 3500,
      })
      .toBeGreaterThan(before + 0.1)
    await button(page, 'Pause').click()
    if (width === 667) await page.screenshot({ path: info.outputPath('short-window.png') })
  })
}

test('keyboard users can open a named dialog from the toolbar with Space and return with Escape', async ({
  page,
}) => {
  await openMovie(page)
  const arrange = button(page, 'Arrange paragraphs')
  await arrange.focus()
  await page.keyboard.press('Space')
  const dialog = page.getByRole('dialog', { name: 'Arrange paragraphs' })
  await expect(dialog).toBeVisible({ timeout: 1900 })
  await expect(dialog).toHaveAttribute('aria-labelledby', /.+/)
  await page.keyboard.press('Escape')
  await expect(arrange).toBeFocused()
})

test('the first import screen offers existing subtitles without a model download', async ({ page }) => {
  await page.goto('./')
  await page.setViewportSize({ width: 360, height: 720 })
  await button(page, 'Import').click()
  const pick = page.getByRole('button', { name: /SRT.*VTT/ })
  await expect(pick).toBeVisible({ timeout: 1900 })
  const pending = page.waitForEvent('filechooser')
  await pick.click()
  await (await pending).setFiles('public/examples/before.vtt')
  await expect(button(page, 'Project / JSON')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('dialog')).toContainText('before.vtt')
})

test('closing the review dialog keeps the active transcript search and selection', async ({ page }) => {
  await openMovie(page)
  await page.keyboard.press('Control+f')
  const input = page.getByPlaceholder('Search the transcript')
  await input.fill('Taipei')
  await button(page, 'Retranscribe selection').click()
  const dialog = page.getByRole('dialog', { name: 'Retranscribe selection' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(input).toHaveValue('Taipei', { timeout: 1500 })
  await expect(page.locator('.token.selected')).toContainText('Hello from Taipei!')
  await page.keyboard.press('Escape')
  await expect(input).toHaveCount(0)
})

test('the waveform button preserves both five-second controls and fits between layout breakpoints', async ({
  page,
}, info) => {
  await page.goto('./')
  await page.locator('.wave').waitFor()
  for (const lang of ['en', 'zh']) {
    if (lang === 'zh') {
      await button(page, 'Switch to Chinese').click()
      // Loading the other sample remounts the editor. A detached transport
      // reports zero-width buttons, regardless of the new viewport size.
      await expect(button(page, '切换至英语')).toBeEnabled()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(button(page, '重命名项目')).toContainText('城市漫游')
    }
    for (const w of [
      320, 360, 390, 414, 460, 560, 561, 580, 640, 741, 760, 810, 901, 1024, 1101, 1150, 1201, 1366,
    ]) {
      await page.setViewportSize({ width: w, height: 760 })
      const metrics = await page.locator('.transport').evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const all = [...el.querySelectorAll('button')]
          .map((b) => b.getBoundingClientRect())
          .filter((b) => b.width)
        const skip = [...el.querySelectorAll('.skip')].filter((b) => b.getBoundingClientRect().width > 0)
        return {
          skip: skip.length,
          overflow: all.some(
            (b) =>
              b.right > rect.right + 1 ||
              b.left < rect.left - 1 ||
              b.bottom > rect.bottom + 1 ||
              b.top < rect.top - 1,
          ),
        }
      })
      expect(metrics, lang + ' ' + w).toEqual({ skip: 2, overflow: false })
      if (w === 390) await page.screenshot({ path: info.outputPath('phone-' + lang + '.png') })
    }
  }
})

for (const width of [901, 920, 940, 960, 961]) {
  test('preview controls stay inside the picture column at ' + width, async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    await openMovie(page)
    const first = page.locator('.words .token').first()
    await first.click()
    await page.setViewportSize({ width, height: width < 960 ? 600 : 750 })
    const fits = async () => {
      const outside = await page.locator('.workspace > .video-preview').evaluate((panel) => {
        const bounds = panel.getBoundingClientRect()
        return [...panel.querySelectorAll('.vp-actions button')]
          .filter((button) => {
            const rect = button.getBoundingClientRect()
            return (
              rect.left < bounds.left ||
              rect.right > bounds.right ||
              rect.top < bounds.top ||
              rect.bottom > bounds.bottom
            )
          })
          .map((button) => button.getAttribute('aria-label'))
      })
      expect(outside).toEqual([])
      await expect(first).toHaveAttribute('aria-pressed', 'true')
    }
    await fits()
    const cc = button(page, 'Live caption preview')
    const compact = button(page, 'Compact caption preview')
    await cc.click()
    await expect(compact).toHaveAttribute('aria-pressed', 'false')
    await fits()
    await compact.click()
    await expect(compact).toHaveAttribute('aria-pressed', 'true')
    await fits()
    await button(page, 'Hide video preview').click()
    await fits()
    await button(page, 'Show video preview').click()
    await expect(cc).toHaveAttribute('aria-pressed', 'true')
    await expect(compact).toHaveAttribute('aria-pressed', 'true')
    await fits()
    await compact.click()
    await cc.click()
    await expect(cc).toHaveAttribute('aria-pressed', 'false')
    await fits()
  })
}
