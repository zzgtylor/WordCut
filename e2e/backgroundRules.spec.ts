import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { plainHost } from './plainHost'
import { button } from './studioHelpers'

// Only a file of 8 MB or more is checked in the background. The extra block
// makes this one long enough without adding a second of sound.
async function largeRecording() {
  const wav = await readFile('public/voice/before.wav')
  const extra = Buffer.alloc(8 + 8 * 1024 ** 2)
  extra.write('JUNK')
  extra.writeUInt32LE(extra.length - 8, 4)
  const file = Buffer.concat([wav, extra])
  file.writeUInt32LE(file.length - 8, 4)
  return { name: 'large.wav', mimeType: 'audio/wav', buffer: file }
}

test('background tasks work and follow the rules of the page on a host that sends none', async ({
  page,
}) => {
  test.setTimeout(420000)
  const host = await plainHost()
  try {
    await page.goto(host.url)
    await button(page, 'Import').click()
    const d = page.getByRole('dialog')
    await d.getByLabel('Local model').selectOption('tiny')
    await d
      .locator('input[type=file]')
      .first()
      .setInputFiles(await largeRecording())
    await button(page, 'Transcribe locally').click()
    await expect(d.getByRole('heading', { name: 'AI Rough Cut' })).toBeVisible({ timeout: 300000 })
    await d.getByRole('button', { name: 'Close', exact: true }).click()
    expect(await page.locator('.words .token:not(.silence)').count()).toBeGreaterThan(10)

    // Phones keep the editing tools behind one button.
    if (!(await button(page, 'Speakers').isVisible())) await button(page, 'Quick edits').click()
    await button(page, 'Speakers').click()
    await button(page, 'Detect speakers').click()
    await expect(d.locator('.speaker-fields input')).not.toHaveCount(0, { timeout: 100000 })
    await expect(d).not.toContainText('The voice model did not load')
    await d.getByRole('button', { name: 'Close', exact: true }).click()

    await button(page, 'Export').click()
    await d.getByRole('button', { name: /^MP3/ }).click()
    const pending = page.waitForEvent('download')
    await button(page, 'Export MP3').click()
    expect((await readFile(await (await pending).path())).length).toBeGreaterThan(10000)

    const held = { script: expect.any(String), call: 'refused', answer: 'worked' }
    expect(host.tasks).toEqual({ localAsr: held, mediaHash: held, mp3: held, voicePrint: held })
    expect(host.reached).toEqual([])

    // The same script started directly has no rules here, so the call arrives.
    await page.evaluate((script) => void new Worker(script, { type: 'module' }), host.tasks.mp3.script)
    await expect.poll(() => host.tasks.mp3.call).toBe('sent')
    expect(host.reached).toHaveLength(1)
  } finally {
    await page.close()
    await host.close()
  }
})
