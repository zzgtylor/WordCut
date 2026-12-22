import { test, expect, chromium, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { button, jsonFile } from './studioHelpers'

const words = Array.from({ length: 9 }, (_, i) => ({
  text: 'Word' + i,
  start: i,
  end: i + 0.8,
  speaker: 'Host',
}))

/** Stop every process of this browser at once, as a crash or a full memory would. */
function kill(dir: string) {
  const list = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
  const own = list.split('\n').filter((line) => line.includes('--user-data-dir=' + dir))
  expect(own.length).toBeGreaterThan(0)
  for (const line of own) {
    try {
      process.kill(Number.parseInt(line), 'SIGKILL')
    } catch {
      // Children end together with the main process.
    }
  }
}

test('a killed browser loses no finished edit, and the recording opens again by itself', async ({
  baseURL,
}) => {
  test.skip(process.platform === 'win32', 'Needs signals')
  const dir = await mkdtemp(join(tmpdir(), 'wordcut-crash-'))
  const executablePath = process.env.WORDCUT_CHROME
  const start = async () => {
    const context = await chromium.launchPersistentContext(dir, {
      executablePath,
      channel: executablePath ? undefined : 'chrome',
      locale: 'en-US',
      viewport: { width: 1366, height: 768 },
    })
    const page = context.pages()[0] ?? (await context.newPage())
    await page.goto(baseURL!)
    return page
  }
  const cuts = (page: Page) =>
    page.locator('.token.deleted[data-idx]').evaluateAll((list) => list.map((n) => n.textContent?.trim()))
  try {
    let page = await start()
    await button(page, 'Import').click()
    const inputs = page.locator('.import-dialog input[type=file]')
    await inputs.first().setInputFiles('public/voice/before.wav')
    await button(page, 'Project / JSON').click()
    await inputs.last().setInputFiles(jsonFile(words))
    await button(page, 'Open project').click()
    await expect(page.locator('.draft-btn.saved')).toBeVisible()
    for (let round = 1; round <= 4; round++) {
      await page
        .getByText('Word' + round, { exact: true })
        .first()
        .click()
      await page.keyboard.press('Backspace')
      await expect
        .poll(async () => (await cuts(page)).filter((t) => t?.startsWith('Word')).length)
        .toBe(round)
      await expect(page.locator('.draft-btn.saved')).toBeVisible()
      kill(dir)
      page = await start()
      await expect
        .poll(async () => (await cuts(page)).filter((t) => t?.startsWith('Word')))
        .toEqual(Array.from({ length: round }, (_, i) => 'Word' + (i + 1)))
    }
    // The undo history survives as well, and the sound can be exported.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(async () => (await cuts(page)).filter((t) => t?.startsWith('Word')).length).toBe(3)
    await button(page, 'Export').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.context().close()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
