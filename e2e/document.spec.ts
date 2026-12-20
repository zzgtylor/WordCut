import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { button, openMovie, timed } from './studioHelpers'

const speech = (...labels: string[]) => timed().map((r, i) => ({ ...r, speaker: 'Host', text: labels[i] }))

test('the text caret navigates words and edits the selected passage inline without changing audio', async ({
  page,
}, info) => {
  await openMovie(page, speech('Try', 'word', 'cat'))
  const words = page.locator('.words .token')
  await words.first().click()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.token.selected')).toHaveText(['word'], { timeout: 1800 })
  await page.keyboard.press('Shift+ArrowRight')
  await expect(page.locator('.token.selected')).toHaveText(['word', 'cat'])
  await page.keyboard.press('Enter')
  const field = page.getByRole('textbox', { name: 'Correct transcript' })
  await expect(field).toHaveValue('word cat')
  await field.fill('')
  await field.press('Enter')
  await expect(field).toBeVisible()
  await expect(page.locator('.token.deleted')).toHaveCount(0)
  await field.fill('WordCut')
  await page.screenshot({ path: info.outputPath('inline.png') })
  await field.press('Enter')
  await expect(words).toHaveText(['Try', 'WordCut'])
  await expect(page.locator('.stats strong')).toHaveText('00:30.0')
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(words).toHaveText(['Try', 'WordCut'])
  await button(page, 'Undo').click()
  await expect(words).toHaveText(['Try', 'word', 'cat'])
  await words.first().dblclick()
  await expect(field).toBeFocused()
  await field.fill('Finish')
  await field.press('Escape')
  await expect(words).toHaveText(['Try', 'word', 'cat'])
  await words.nth(1).click()
  await words.nth(2).click({ modifiers: ['Shift'] })
  await button(page, 'Correct text').click()
  await field.fill('试试看')
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
  await expect(field).toBeFocused()
  await button(page, 'Save correction').click()
  await expect(words).toHaveText(['Try', '试试看'])
  await words.first().click()
  await page.keyboard.press('F2')
  await expect(field).toBeFocused()
  await field.press('ControlOrMeta+a')
  await expect(field).toHaveJSProperty('selectionEnd', 3)
  await expect(field).toHaveJSProperty('selectionStart', 0)
  await field.press('Backspace')
  await expect(field).toHaveValue('')
  await field.press('Escape')
  await expect(words).toHaveText(['Try', '试试看'])
})

test('scrolling a long document preserves the focused correction and its text', async ({ page }) => {
  await openMovie(
    page,
    Array.from({ length: 150 }, (_, i) => ({
      text: 'Word' + i,
      start: i / 5,
      end: (i + 1) / 5,
      speaker: 'Voice ' + (i % 2),
    })),
  )
  const scroller = page.locator('.page')
  await page.locator('.words .token').first().dblclick()
  const field = page.getByRole('textbox', { name: 'Correct transcript' })
  await field.fill('Unsaved')
  await scroller.evaluate((e) => {
    e.scrollTop = e.scrollHeight
  })
  await expect(page.locator('.words .token').last()).toHaveText('Word149')
  await expect(field).toBeFocused({ timeout: 1600 })
  await expect(field).toHaveValue('Unsaved')
  await field.press('Enter')
  await expect(page.locator('.words .token').first()).toHaveText('Unsaved')
})
test('a keyboard cut during a pointer gesture cannot revive an obsolete word index', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openMovie(page, speech('One', 'Two', 'Three'))
  const words = page.locator('.words .token')
  await words.last().hover()
  await page.mouse.down()
  await page.keyboard.press('ControlOrMeta+x')
  await expect(words).toHaveText(['One', 'Two'])
  await page.mouse.up()
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
  expect(errors).toEqual([])
  await expect(words).toHaveText(['One', 'Two'])
  await expect(page.locator('.selection')).toHaveCount(0)
})
test('drag selected words to reorder the media itself and undo, while a new drag selects', async ({
  page,
}, info) => {
  await openMovie(page, speech('One', 'Two', 'Three'))
  const words = page.locator('.words .token')
  const selected = page.locator('.token.selected')
  const from = (await words.first().boundingBox())!,
    mid = (await words.nth(1).boundingBox())!
  await page.mouse.move(from.x + 6, from.y + 12)
  await page.mouse.down()
  await page.mouse.move(mid.x + 12, mid.y + 12, { steps: 10 })
  await page.mouse.up()
  await expect(selected).toHaveText(['One', 'Two'])
  await page.mouse.move(from.x + 6, from.y + 12)
  await page.mouse.down()
  await page.mouse.move(3, 8, { steps: 10 })
  await page.mouse.up()
  await expect(words).toHaveText(['One', 'Two', 'Three'])
  await expect(selected).toHaveText(['One', 'Two'])
  const a = (await words.first().boundingBox())!,
    to = (await words.last().boundingBox())!
  await page.mouse.move(a.x + 5, a.y + 12)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width - 3, to.y + 12, { steps: 10 })
  await expect(page.locator('.drop-caret')).toBeVisible({ timeout: 1600 })
  await page.screenshot({ path: info.outputPath('move.png') })
  await page.mouse.up()
  await expect(words).toHaveText(['Three', 'One', 'Two'])
  await button(page, 'Undo').click()
  await expect(words).toHaveText(['One', 'Two', 'Three'])
  await button(page, 'Redo').click()
  await button(page, 'Export').click()
  await page.getByRole('dialog').getByRole('button', { name: /^JSON/ }).click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export JSON').click()
  const data = JSON.parse(await readFile(await (await pending).path(), 'utf8'))
  expect(data.sequence).toEqual([
    { asset: 0, start: 20, end: 30 },
    { asset: 0, start: 0, end: 20 },
  ])
})

test('shared Mandarin timing can be auditioned, split and cut one character at a time', async ({
  page,
}, info) => {
  await openMovie(page, speech('同学们，', '明天明天', '见。'))
  const words = page.locator('.words .token')
  await button(page, 'AI Rough Cut').click()
  await button(page, 'Align shared timing').click({ timeout: 3000 })
  const dialog = page.getByRole('dialog', { name: 'Align words' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.timing-unit')).toHaveCount(4)
  const point = dialog.getByRole('spinbutton', { name: 'Boundary in seconds' })
  await point.fill('10.001')
  await expect(button(page, 'Apply timing')).toBeDisabled()
  await point.fill('12.319')
  await button(page, 'Listen to unit').click()
  await expect(button(page, 'Stop listening')).toBeVisible()
  await button(page, 'Stop listening').click()
  await dialog.screenshot({ path: info.outputPath('timing.png') })
  await button(page, 'Apply timing').click()
  await expect(words).toHaveText(['同学们，', '明', '天', '明', '天', '见。'])
  await words.nth(1).click()
  await page.keyboard.press('Backspace')
  await expect(page.locator('.token.deleted')).toHaveText(['明'])
  await button(page, 'Undo').click()
  await expect(page.locator('.token.deleted')).toHaveCount(0)
  await button(page, 'Undo').click()
  await expect(words).toHaveText(['同学们，', '明天明天', '见。'])
  await button(page, 'Redo').click()
  await words.nth(1).click()
  await words.nth(2).click({ modifiers: ['Shift'] })
  await button(page, 'Align words').click()
  await expect(point).toHaveValue('12.319')
  await button(page, 'Cancel').click()
  await expect(words).toHaveCount(6)
})
test('a sentence can be split into words on a phone without changing the media', async ({ page }, info) => {
  await openMovie(page)
  await page.setViewportSize({ width: 375, height: 720 })
  const words = page.locator('.words .token')
  await words.first().click()
  for (const width of [320, 360, 375, 430, 550, 820, 1024, 1366, 375]) {
    await page.setViewportSize({ width, height: 720 })
    const bar = page.locator('.selection')
    expect.soft(await bar.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), String(width)).toBe(true)
    expect.soft((await bar.boundingBox())!.height, String(width)).toBeLessThanOrEqual(55)
  }
  await button(page, 'Align words').click({ timeout: 3000 })
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('.timing-unit')).toHaveCount(3)
  await dialog.locator('.timing-unit').last().click()
  await expect(button(page, 'Listen to unit')).toBeEnabled()
  expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: info.outputPath('phone.png') })
  await button(page, 'Apply timing').click()
  await expect(words).toHaveText(['Hello', 'from', 'Taipei!', 'Listen to this part.', 'A better opening.'])
  await expect(page.locator('.stats strong')).toHaveText('00:30.0')
})
