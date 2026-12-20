import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { button, jsonFile, timed, silence } from './studioHelpers'

test('clipboard guards keep the exported PCM identical after unsafe cut, copy and paste attempts', async ({
  page,
}) => {
  const pcm = silence(4)
  for (let i = 0; i < 32000; i++)
    pcm.writeInt16LE(Math.round(6000 * Math.cos(i * (1 + Math.floor(i / 8000)) * 0.2)), 44 + 2 * i)
  await page.goto('./')
  await button(page, 'Import').click()
  const files = page.locator('.import-dialog input[type=file]')
  await files.first().setInputFiles({ name: 'handles.wav', mimeType: 'audio/wav', buffer: pcm })
  await button(page, 'Project / JSON').click()
  await files
    .last()
    .setInputFiles(
      jsonFile(['A', 'B', 'C', 'D'].map((text, i) => ({ text, start: i, end: i + 1, speaker: 'Test' }))),
    )
  await button(page, 'Open project').click()
  const words = page.locator('.words .token')
  await words.nth(1).click()
  await page.keyboard.press('Delete')
  await button(page, 'Fine trim').click()
  const end = page.getByRole('slider', { name: 'Cut end' })
  for (let i = 0; i < 20; i++) await button(page, 'End 10 ms later').click()
  await expect(end).toHaveValue('200')
  await button(page, 'Apply trim').click()
  async function wav() {
    await button(page, 'Export').click()
    const file = page.waitForEvent('download')
    await button(page, 'Export WAV').click()
    return readFile(await (await file).path())
  }
  const before = await wav()
  expect((before.length - 44) / before.readUInt32LE(28)).toBeCloseTo(2.8, 4)
  await words.nth(2).click()
  await page.keyboard.press('ControlOrMeta+x')
  await expect(page.locator('.toast')).toContainText('different audio', { timeout: 1800 })
  await expect(words).toHaveText(['A', 'B', 'C', 'D'])
  await words.nth(2).click()
  await button(page, 'Copy clip').click()
  await expect(button(page, 'Paste before')).toBeDisabled()
  await words.nth(3).click()
  await button(page, 'Copy clip').click()
  await words.nth(2).click()
  await page.keyboard.press('ControlOrMeta+v')
  await expect(page.locator('.toast')).toContainText('different audio', { timeout: 1800 })
  await expect(words).toHaveCount(4)
  expect((await wav()).equals(before)).toBeTruthy()
})
test('optimize both edges against real PCM without silently applying changes', async ({ page }) => {
  const pcm = silence(3)
  for (let i = 0; i < 24000; i++) {
    const t = i / 8000
    if ((t > 1.035 && t < 1.14) || (t > 1.84 && t < 1.95)) continue
    pcm.writeInt16LE(Math.round(6000 * Math.cos(i * 0.41)), 44 + i * 2)
  }
  await page.goto('./')
  await button(page, 'Import').click()
  const files = page.locator('.import-dialog input[type=file]')
  await files.first().setInputFiles({ name: 'quiet.wav', mimeType: 'audio/wav', buffer: pcm })
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles(jsonFile(timed(1).map((w) => ({ ...w, speaker: 'A' }))))
  await button(page, 'Open project').click()
  await page.locator('.words .token').nth(1).click()
  await page.keyboard.press('Delete')
  await button(page, 'Fine trim').click()
  const dialog = page.getByRole('dialog')
  await button(page, 'Optimize cut').click()
  await expect(dialog.locator('[role="status"]')).toContainText('adjusted')
  expect(
    Number(await dialog.getByRole('slider', { name: 'Cut start' }).inputValue()),
  ).toBeGreaterThanOrEqual(55)
  expect(Number(await dialog.getByRole('slider', { name: 'Cut end' }).inputValue())).toBeLessThanOrEqual(
    -70,
  )
  await button(page, 'Cancel').click()
  await button(page, 'Fine trim').click()
  await expect(dialog.getByRole('slider', { name: 'Cut start' })).toHaveValue('0')
  await button(page, 'Optimize cut').click()
  await button(page, 'Apply trim').click()
  await button(page, 'Fine trim').click()
  expect(Number(await dialog.getByRole('slider', { name: 'Cut start' }).inputValue())).toBeGreaterThan(0)
})

test('fine trim auditions an actual loop and saves the millisecond edges for WAV and draft undo', async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start
    Object.defineProperty(AudioBufferSourceNode.prototype, 'start', {
      value: function (...args: []) {
        const w = window as Window & { starts?: number; loops?: boolean }
        w.starts = (w.starts || 0) + 1
        if (this.loop) w.loops = true
        return start.apply(this, args)
      },
    })
  })
  await page.goto('./')
  await button(page, 'Import').click()
  const files = page.locator('.import-dialog input[type=file]')
  await files.first().setInputFiles('public/voice/before.wav')
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles(jsonFile(timed(3.3)))
  await button(page, 'Open project').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveCount(0)
  const items = page.locator('.words .token')
  await items.nth(1).click()
  await page.keyboard.press('Delete')
  await expect(items.nth(1)).toHaveClass(/deleted/)
  await expect(button(page, 'Fine trim')).toBeEnabled({ timeout: 1800 })
  await button(page, 'Fine trim').click()
  const left = dialog.getByRole('slider', { name: 'Cut start' })
  await button(page, 'Optimize cut').click()
  await expect(dialog.locator('[role="status"]')).toContainText(/kept|adjusted/i)
  await button(page, 'Reset').click()
  await left.press('ArrowRight')
  await expect(left).toHaveValue('1')
  await button(page, 'Start 10 ms later').click()
  await button(page, 'End 10 ms earlier').click()
  await expect(dialog.locator('.trim-total')).toContainText('6.621')
  await button(page, 'Loop preview').click()
  await expect(button(page, 'Stop loop')).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => {
        const w = window as Window & { starts?: number; loops?: boolean }
        return w.loops || Number(w.starts) > 4
      }),
    )
    .toBe(true)
  await page.screenshot({ path: info.outputPath('trim.png') })
  await button(page, 'Stop loop').click()
  await button(page, 'Apply trim').click()
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(items.nth(1)).toHaveClass(/deleted/)
  await button(page, 'Fine trim').click()
  await expect(left).toHaveValue('11')
  await button(page, 'Cancel').click()
  await button(page, 'Export').click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export WAV').click()
  const wav = await readFile(await (await pending).path())
  expect((wav.length - 44) / wav.readUInt32LE(28)).toBeCloseTo(6.621, 4)
  await button(page, 'Undo').click()
  await button(page, 'Fine trim').click()
  await expect(left).toHaveValue('0')
  await button(page, 'Cancel').click()
  await button(page, 'Undo').click()
  await expect(items.nth(1)).not.toHaveClass(/deleted/)
})
