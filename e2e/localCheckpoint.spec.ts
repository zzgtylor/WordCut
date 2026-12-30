import { checkedOnnxRequests } from './modelRequests'
import { recordUnexpectedRequests } from './browserRequests'
import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import type { Token } from '../src/edl'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function fullTranscription(page: Page) {
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  await page.getByLabel('Local model').selectOption('tiny')
  await dialog.locator('input[type=file]').first().setInputFiles('public/demo.mp3')
  await dialog.getByRole('checkbox', { name: 'Preview rough cut after transcription' }).uncheck()
  await button(page, 'Transcribe locally').click()
}

// A refresh interrupts inference after the first committed window. Resume via
// the same UI a creator would use. No mocks of the worker, IDB or media hash.
test('resumes an interrupted local transcription after reloading and reimporting the same recording', async ({
  page,
}, info) => {
  test.setTimeout(540000)
  await page.goto('./')
  const dialog = page.getByRole('dialog')
  const status = dialog.getByRole('status')
  await fullTranscription(page)
  // The timer runs from 0% now. Interrupt only after the first 20 s window
  // has been saved and the next window is actually running on the CPU.
  await expect(status).toContainText(
    /Transcribing locally · CPU \(WASM\) · [1-9]\d?% · Part 2\/4 · \d+ s elapsed/,
    { timeout: 180000 },
  )
  await expect(status).not.toContainText('Resume unavailable')
  await page.reload()
  await fullTranscription(page)
  await expect(status).toContainText('Resumed at 20 s', { timeout: 60000 })
  await page.screenshot({ path: info.outputPath('checkpoint.png') })
  await expect(dialog).toHaveCount(0, { timeout: 240000 })
  await expect(page.locator('.draft-btn.saved')).toBeVisible()

  await button(page, 'Export').click()
  await dialog.getByRole('button', { name: /^JSON/ }).click()
  const saved = page.waitForEvent('download')
  await button(page, 'Export JSON').click()
  const path = await (await saved).path()
  const doc = JSON.parse(await readFile(path, 'utf8'))
  const words: Token[] = doc.tokens.filter((token: Token) => token.kind === 'word')
  expect(words[0].start).toBeLessThan(5)
  expect(words.at(-1)!.end).toBeGreaterThan(60)
  expect(words.every((word, i) => !i || word.start >= words[i - 1].end)).toBe(true)
  expect(doc.partial).toBeUndefined()
})

function savedParts(page: Page) {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('wordcut-local-asr')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          try {
            const count = db.transaction('parts').objectStore('parts').count()
            count.onsuccess = () => resolve(count.result)
            count.onerror = () => reject(count.error)
          } catch (e) {
            reject(e)
          } finally {
            db.close()
          }
        }
      }),
  )
}

test('a failed second import keeps every window of the first recording until retry succeeds', async ({
  page,
}) => {
  test.setTimeout(540000)
  let recognizers = 0
  page.on('request', (r) => {
    if (r.url().includes('/localAsr.worker-')) recognizers++
  })
  // The page downloads the model in advance. The recognizer must not do it again.
  const unexpected: string[] = []
  page.context().on('request', recordUnexpectedRequests(test.info().project.use.baseURL, unexpected))
  const requests: string[] = []
  await page.context().route(/\/whisper-tiny\/onnx\/.*\.onnx(?:\.parts\/.*)?(?:\?.*)?$/, async (route) => {
    const url = new URL(route.request().url())
    requests.push(url.pathname + url.search)
    await route.continue()
  })
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  await page.getByLabel('Local model').selectOption('tiny')
  await dialog
    .locator('input[type=file]')
    .first()
    .setInputFiles([
      { name: 'demo.mp3', mimeType: 'audio/mpeg', buffer: await readFile('public/demo.mp3') },
      { name: 'broken.wav', mimeType: 'audio/wav', buffer: Buffer.from('invalid audio') },
    ])
  await dialog.getByRole('checkbox', { name: 'Preview rough cut after transcription' }).uncheck()
  await button(page, 'Transcribe locally').click()
  await expect(dialog.getByRole('alert')).toBeVisible({ timeout: 375000 })
  const models = checkedOnnxRequests(requests, 'tiny')
  expect(new Set(models).size).toBe(2)
  expect(models).toHaveLength(2)
  expect(recognizers).toBeGreaterThan(0)
  expect(await savedParts(page)).toBe(4)
  const before = recognizers
  await page.reload()
  await fullTranscription(page)
  await expect(dialog).toHaveCount(0, { timeout: 45000 })
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  expect(recognizers).toBe(before)
  expect(await page.locator('.words .token:not(.silence)').count()).toBeGreaterThan(10)
  await expect.poll(() => savedParts(page)).toBe(0)
  expect(checkedOnnxRequests(requests, 'tiny')).toEqual(models)
  expect(unexpected).toEqual([])
})

test('large batches explain the resume limit only for local transcription', async ({ page }) => {
  const files = Array.from({ length: 9 }, (_, i) => ({
    name: 'clip-' + i + '.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from([i]),
  }))
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const input = dialog.locator('input[type=file]').first()
  const notice = dialog.getByText(/progress for up to 8 transcription jobs/)
  await input.setInputFiles(files.slice(0, 8))
  await expect(notice).toHaveCount(0)
  await input.setInputFiles(files)
  await expect(notice).toBeVisible()
  await expect(button(page, 'Transcribe locally')).toBeEnabled()
  await button(page, 'Project / JSON').click()
  await expect(notice).toHaveCount(0)
  await button(page, 'Close').click()
  await button(page, 'Add media').click()
  await input.setInputFiles(files)
  await expect(notice).toHaveCount(0)
  await dialog.getByRole('combobox').selectOption('zh')
  await expect(notice).toBeVisible()
  await expect(button(page, 'Append clips')).toBeEnabled()
  await button(page, 'Remove clip-0.wav').click()
  await expect(notice).toHaveCount(0)
})
