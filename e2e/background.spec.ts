import { test, expect, type Page } from '@playwright/test'
import { recordUnexpectedRequests } from './browserRequests'
import { readFile } from 'node:fs/promises'
import { button, jsonFile } from './studioHelpers'

type Word = { text: string; start: number; end: number; speaker: string }
/** The Mandarin demo, with its second voice as quiet as a television next door. */
async function openQuietVoice(page: Page, gain: number, prepare?: () => Promise<void>) {
  const words = JSON.parse(await readFile('src/demo.json', 'utf8')) as Word[]
  const speakers = [...new Set(words.map((w) => w.speaker))]
  const quiet = words.filter((w) => w.speaker === speakers[1])
  await page.goto('./')
  const mp3 = (await readFile('public/demo.mp3')).toString('base64')
  const wav = await page.evaluate(
    async ({ mp3, ranges, gain }) => {
      const bytes = Uint8Array.from(atob(mp3), (c) => c.charCodeAt(0))
      const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes.buffer)
      const samples = audio.getChannelData(0)
      for (const [from, to] of ranges)
        for (let i = Math.round(from * 16000); i < Math.min(samples.length, to * 16000); i++)
          samples[i] *= gain
      const out = new DataView(new ArrayBuffer(44 + samples.length * 2))
      const text = (at: number, s: string) =>
        [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)))
      text(0, 'RIFF')
      out.setUint32(4, 36 + samples.length * 2, true)
      text(8, 'WAVEfmt ')
      out.setUint32(16, 16, true)
      out.setUint16(20, 1, true)
      out.setUint16(22, 1, true)
      out.setUint32(24, 16000, true)
      out.setUint32(28, 32000, true)
      out.setUint16(32, 2, true)
      out.setUint16(34, 16, true)
      text(36, 'data')
      out.setUint32(40, samples.length * 2, true)
      samples.forEach((v, i) => out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true))
      let binary = ''
      const all = new Uint8Array(out.buffer)
      for (let i = 0; i < all.length; i += 8192) binary += String.fromCharCode(...all.subarray(i, i + 8192))
      return btoa(binary)
    },
    { mp3, ranges: quiet.map((w) => [w.start, w.end] as const), gain },
  )
  await prepare?.()
  await button(page, 'Import').click()
  const files = page.locator('.import-dialog input[type=file]')
  await files
    .first()
    .setInputFiles({ name: 'room.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav, 'base64') })
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles(jsonFile(words.map((w) => ({ ...w, speaker: 'Host' }))))
  await button(page, 'Open project').click()
  await expect(page.locator('.import-dialog')).toHaveCount(0)
  return { words, quiet }
}
const hint = (page: Page) => page.getByRole('button', { name: /^Check \d+ much quieter passages?$/ })
const plain = (words: { text: string }[]) =>
  words
    .map((w) => w.text)
    .join('')
    .replace(/\s/g, '')

test('a quiet background voice is found on this device, heard, and taken out with or without its sound', async ({
  page,
}, info) => {
  const outside: string[] = []
  page.on('request', recordUnexpectedRequests(test.info().project.use.baseURL, outside))
  const { words, quiet } = await openQuietVoice(page, 0.18)
  const total = await page.locator('.stats strong').innerText()
  await hint(page).click()
  const dialog = page.getByRole('dialog', { name: 'Background voices' })
  const rows = dialog.locator('.passage-list > li')
  await expect(rows.first()).toBeVisible({ timeout: 60000 })
  // Nothing of the main speaker, and nearly everything of the other voice.
  const found = (await rows.locator('p').allInnerTexts()).join('').replace(/\s/g, '')
  const other = plain(quiet)
  expect(found.length).toBeGreaterThan(other.length * 0.9)
  expect(found.length).toBeLessThanOrEqual(other.length)
  await expect(rows.first().locator('small')).toContainText('dB quieter')
  await rows.first().getByRole('button').click()
  await expect(rows.first().getByRole('button')).toHaveAttribute('aria-pressed', 'true')
  await rows.first().getByRole('button').click()
  await page.screenshot({ path: info.outputPath('background.png') })

  const first = await rows.first().locator('p').innerText()
  await rows.first().getByRole('checkbox').uncheck()
  await button(page, 'Remove words only').click()
  await expect(dialog).toHaveCount(0)
  // The transcript only renders the paragraphs in view, but counts all words.
  const listed = words.filter((w) => w.speaker !== quiet[0].speaker).length
  const left = page.locator('.words .token:not(.silence)')
  await expect(left.filter({ hasText: first.slice(0, 2) }).first()).toBeVisible()
  const count = async () => Number((await page.getByText(/^\d+ words$/).innerText()).split(' ')[0])
  const opening = quiet.findIndex((_, i) => plain(quiet.slice(0, i + 1)) === first.replace(/\s/g, '')) + 1
  expect(opening).toBeGreaterThan(0)
  expect(await count()).toBe(listed + opening)
  await expect(page.locator('.words .token.audible').first()).toBeVisible()
  await expect(page.locator('.stats strong')).toHaveText(total)

  await button(page, 'Undo').click()
  await expect.poll(count).toBe(words.length)
  await hint(page).click()
  await expect(rows.first()).toBeVisible({ timeout: 60000 })
  await button(page, 'Cut passages').click()
  await expect(dialog).toHaveCount(0)
  for (const text of await page.locator('.words .token.deleted:not(.silence)').allInnerTexts())
    expect(quiet.map((w) => w.text)).toContain(text.trim())
  await expect(left.filter({ hasText: quiet[0].text }).first()).toHaveClass(/deleted/)
  await expect(page.locator('.stats strong')).not.toHaveText(total)
  await expect(hint(page)).toHaveCount(0)
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(page.locator('.words .token.deleted').first()).toBeVisible()
  expect(outside).toEqual([])
})

test('a recording whose volume is read in the background offers the check, also in a reopened draft', async ({
  page,
}) => {
  // As with every video and every recording of five minutes or more.
  const chunks = () => page.evaluate(() => Reflect.deleteProperty(window, 'OfflineAudioContext'))
  await openQuietVoice(page, 0.18, async () => void (await chunks()))
  await expect(hint(page)).toBeVisible()
  const offered = await hint(page).innerText()
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.addInitScript(() => Reflect.deleteProperty(window, 'OfflineAudioContext'))
  await page.reload()
  await expect(hint(page)).toHaveText(offered)
  await hint(page).click()
  const rows = page.getByRole('dialog', { name: 'Background voices' }).locator('.passage-list > li')
  await expect(rows.first()).toBeVisible({ timeout: 60000 })
})

test('two people at a normal volume are never offered as background', async ({ page }) => {
  await openQuietVoice(page, 0.7)
  await expect(button(page, 'Speakers')).toBeEnabled()
  // Long enough to read the volume of this short recording.
  await page.waitForTimeout(2000)
  await expect(hint(page)).toHaveCount(0)
})

test('without the voice model the list says that it only compares volume and selects nothing', async ({
  page,
}) => {
  await page.route('**/models/**/wespeaker*/**', (route) => route.abort())
  await openQuietVoice(page, 0.18)
  await hint(page).click()
  const dialog = page.getByRole('dialog', { name: 'Background voices' })
  await expect(dialog).toContainText('The voice model did not load', { timeout: 60000 })
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await expect(button(page, 'Cut passages')).toBeDisabled()
  await dialog.getByRole('checkbox').first().check()
  await expect(button(page, 'Cut passages')).toBeEnabled()
})
