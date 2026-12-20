import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { button, openMovie, pixels, exportMovie } from './studioHelpers'

const words = (page: Page) => page.locator('.words .token:not(.silence)')
const labels = ['Hello from Taipei!', 'Listen to this part.', 'A better opening.']
async function backup(page: Page) {
  await button(page, 'Export').click()
  await page.getByRole('dialog').getByRole('button', { name: /^JSON/ }).click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export JSON').click()
  const path = await (await pending).path()
  return JSON.parse(await readFile(path, 'utf8'))
}
test('internal clip clipboard changes picture, script and output order, survives a draft reload and restores both history stacks', async ({
  page,
}) => {
  await openMovie(page)
  await words(page).nth(2).click()
  await page.keyboard.press('Control+x')
  await expect(words(page)).toHaveText(labels.slice(0, 2), { timeout: 2400 })
  await words(page).first().click()
  await page.keyboard.press('Control+v')
  await expect(words(page)).toHaveText([labels[2], labels[0], labels[1]])
  await words(page).first().click()
  await expect
    .poll(() => page.locator('.workspace video').evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeCloseTo(20, 1)
  await page.keyboard.press('Control+c')
  await words(page).last().click()
  await button(page, 'Paste after').click()
  await expect(words(page)).toHaveText([labels[2], labels[0], labels[1], labels[2]])
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(words(page)).toHaveCount(4)
  await button(page, 'Undo').click()
  await expect(words(page)).toHaveText([labels[2], labels[0], labels[1]])
  await button(page, 'Undo').click()
  await expect(words(page)).toHaveText(labels.slice(0, 2))
  await button(page, 'Redo').click()
  const project = await backup(page)
  expect(project.version).toBe(5)
  expect(project.sequence[0].start).toBe(20)
  expect(project.tokens[0].start).toBe(0)
  await button(page, 'Import').click()
  await button(page, 'Project / JSON').click()
  await page
    .getByRole('dialog')
    .locator('input[type=file]')
    .last()
    .setInputFiles({
      name: 'back.wordcut.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(project)),
    })
  await button(page, 'Open project').click()
  await expect(words(page)).toHaveText([labels[2], labels[0], labels[1]])
})

test('dragging and keyboard movement in the paragraph list both update the real script order', async ({
  page,
}, info) => {
  await openMovie(page)
  await expect(button(page, 'Arrange paragraphs')).toBeVisible({ timeout: 2500 })
  await button(page, 'Arrange paragraphs').click()
  const rows = page.locator('.arrange-list > li')
  await expect(rows).toHaveCount(3)
  const handle = rows.last().locator('.drag-handle')
  const at = await handle.boundingBox()
  const to = await rows.first().boundingBox()
  await page.mouse.move(at!.x + 10, at!.y + 10)
  await page.mouse.down()
  await page.mouse.move(at!.x + 10, to!.y + 4, { steps: 12 })
  await page.mouse.up()
  await expect(rows.first()).toContainText(labels[2])
  await rows.first().locator('.drag-handle').press('Alt+ArrowDown')
  await expect(rows.nth(1)).toContainText(labels[2])
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))))
  await page.screenshot({ path: info.outputPath('arrange.png') })
  await button(page, 'Apply order').click()
  await expect(words(page)).toHaveText([labels[0], labels[2], labels[1]])
  await button(page, 'Undo').click()
  await expect(words(page)).toHaveText(labels)
})

test('append another recording, reopen from both Drafts and JSON, render black for audio and picture for video', async ({
  page,
}, info) => {
  await openMovie(page)
  await expect(button(page, 'Add media')).toBeVisible({ timeout: 2500 })
  await button(page, 'Add media').click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('input[type=file]').first().setInputFiles('public/voice/before.wav')
  await button(page, 'Append clips').click()
  await expect(words(page).last()).toContainText('before.wav')
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(words(page)).toHaveCount(4)
  await words(page).last().click()
  await expect(page.locator('.vp-picture')).toContainText('Audio only')
  const project = await backup(page)
  expect(project.assets).toHaveLength(2)
  await button(page, 'Import').click()
  const inputs = dialog.locator('input[type=file]')
  await inputs.first().setInputFiles(['public/voice/before.wav', 'public/examples/before.mp4'])
  await button(page, 'Project / JSON').click()
  await inputs.last().setInputFiles({
    name: 'mix.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(project)),
  })
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0)
  await expect(words(page)).toHaveCount(4)
  await button(page, 'Export').click()
  const file = info.outputPath('joined.mp4')
  await exportMovie(page, file)
  const v = await pixels(page, file, 5)
  const a = await pixels(page, file, 31)
  expect(v.duration).toBeCloseTo(39.9, 0)
  expect(v.top.light + v.bottom.light).toBeGreaterThan(15)
  expect(a.top.light + a.bottom.light).toBeLessThan(6)
})

test('a drag released before animation still commits the final pointer position', async ({ page }) => {
  await openMovie(page)
  await button(page, 'Arrange paragraphs').click()
  const rows = page.locator('.arrange-list > li')
  await rows
    .last()
    .locator('.drag-handle')
    .evaluate((el) => {
      const parent = el.closest('ol')!
      const top = parent.children[0].getBoundingClientRect().top
      Object.defineProperty(el, 'setPointerCapture', { value: () => {} })
      for (const [type, clientY] of [
        ['pointerdown', el.getBoundingClientRect().top + 5],
        ['pointerup', top + 1],
      ] as const)
        el.dispatchEvent(
          new PointerEvent(type, { pointerId: 1, isPrimary: true, bubbles: true, clientY, button: 0 }),
        )
    })
  await expect(rows.first()).toContainText(labels[2], { timeout: 1300 })
})

test('project rename after a structural cut must keep original duration, labels and undo media', async ({
  page,
}) => {
  await openMovie(page)
  await words(page).last().click()
  await page.keyboard.press('Control+x')
  await expect(words(page)).toHaveCount(2)
  await button(page, 'Rename project').click()
  const name = page.getByLabel('Project name')
  await name.fill('New name')
  await name.press('Enter')
  await expect(button(page, 'Rename project')).toContainText('New name')
  const project = await backup(page)
  expect(project.title).toBe('New name')
  expect(project.assets[0].duration).toBeCloseTo(30, 0)
  await button(page, 'Undo').click()
  await expect(words(page)).toHaveText(labels)
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(words(page)).toHaveText(labels)
  await expect(button(page, 'Rename project')).toContainText('New name')
})

test('copying text from protected speech clears the previous media clipboard', async ({ page }) => {
  await openMovie(page, [
    { start: 0, end: 5, text: 'Safe', speaker: 'A' },
    { start: 5, end: 22, text: 'Shared', speaker: 'A' },
    { start: 14, end: 20, text: 'Overlap', speaker: 'B' },
    { start: 22, end: 30, text: 'After', speaker: 'A' },
  ])
  await words(page).first().click()
  await page.keyboard.press('Control+c')
  await expect(button(page, 'Paste after')).toBeEnabled()
  await words(page).nth(1).click()
  await page.keyboard.press('Control+c')
  await expect(button(page, 'Paste after')).toBeDisabled({ timeout: 1400 })
  await page.keyboard.press('Control+v')
  await expect(words(page)).toHaveCount(4)
})

test('two video sidecars import by filename and both XML formats carry each original path', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const modal = page.getByRole('dialog')
  const files = modal.locator('input[type=file]')
  await files.first().setInputFiles(['public/examples/before.mp4', 'public/examples/after.mp4'])
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles(['public/examples/after.srt', 'public/examples/before.vtt'])
  await button(page, 'Open project').click()
  await expect(modal).toHaveCount(0)
  await expect(words(page).filter({ hasText: 'two stops early' })).toHaveCount(2)
  await expect(words(page).filter({ hasText: 'last Friday' })).toHaveCount(1)
  const sources = ['before.mp4', 'after.mp4']
  for (const kind of ['FCPXML', 'XML']) {
    await button(page, 'Export').click()
    await modal.getByRole('button', { name: new RegExp('^' + kind) }).click()
    const paths = modal.locator('.xml-settings input')
    await expect(paths).toHaveCount(2, { timeout: 1700 })
    for (const [i, filename] of sources.entries()) {
      await expect(paths.nth(i)).toHaveAccessibleName(new RegExp(filename))
      await paths.nth(i).fill('/Movies/Take ' + (i + 1) + '/' + filename)
    }
    const pending = page.waitForEvent('download')
    await button(page, 'Export ' + kind).click()
    const text = await readFile(await (await pending).path(), 'utf8')
    expect(text).toContain('/Movies/Take%201/before.mp4')
    expect(text).toContain('/Movies/Take%202/after.mp4')
    expect(
      await page.evaluate(
        (xml) =>
          new DOMParser().parseFromString(xml, 'application/xml').querySelector('parsererror') === null,
        text,
      ),
    ).toBe(true)
  }
})

test('a sidecar alone follows the edited clock across files and survives a draft reload', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const files = dialog.locator('input[type=file]')
  await files.first().setInputFiles(['public/examples/before.mp4', 'public/examples/after.mp4'])
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles(['public/examples/before.vtt', 'public/examples/after.srt'])
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0)
  await words(page).first().click()
  await page.keyboard.press('Backspace')
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await button(page, 'Import').click()
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles({
    name: 'combined.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(
      '1\n00:00:00,000 --> 00:00:02,000\nFirst.\n\n2\n00:00:35,000 --> 00:00:37,000\nSecond.',
    ),
  })
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0, { timeout: 5000 })
  await expect(words(page)).toHaveText(['First.', 'Second.'])
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(words(page)).toHaveText(['First.', 'Second.'])
  await expect(page.locator('.words .audible').first()).toBeVisible({ timeout: 2500 })
  const saved = await backup(page)
  expect(saved.assets.map((a: { name: string }) => a.name)).toEqual(['before.mp4', 'after.mp4'])
  expect(saved.sequence.map((s: { asset: number }) => s.asset)).toEqual([0, 1])
  expect(saved.sequence[0].start).toBeGreaterThan(3)
  expect(saved.tokens.find((t: { text: string }) => t.text === 'Second.').start).toBe(35)
})
