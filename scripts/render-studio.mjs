import assert from 'node:assert/strict'

// Exercise import, two edits, draft persistence and MP4 export through the UI.
export async function studio(browser, path, output, words, { resolution, hdr, nativeAudio = false } = {}) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1366, height: 768 } })
  try {
    const button = (name) => page.getByRole('button', { name, exact: true })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(180000)
    // Exercise the small movie fallback without altering the browser's
    // native Web Audio decoder, video support or encoders.
    if (nativeAudio) await page.addInitScript(() => Reflect.deleteProperty(globalThis, 'AudioDecoder'))
    await page.goto('http://127.0.0.1:4298/WordCut/')
    if (nativeAudio) assert.equal(await page.evaluate(() => typeof AudioDecoder), 'undefined')
    await button('Import').click()
    await button('Project / JSON').click()
    const files = page.locator('.import-dialog input[type=file]')
    await files.first().setInputFiles(path)
    await files.last().setInputFiles({
      name: 'marks.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(words)),
    })
    await button('Open project').click()
    for (const index of [1, 3]) {
      await button(words[index].text).click()
      await page.keyboard.press('Backspace')
      await page.locator('.token.deleted').filter({ hasText: words[index].text }).waitFor()
    }
    await page.locator('.draft-btn.saved').waitFor()
    await page.reload()
    for (const i of [1, 3])
      await page.locator('.token.deleted').filter({ hasText: words[i].text }).waitFor()
    await button('Export').click()
    if (resolution) {
      await page.getByText('Checking video codecs…').waitFor({ state: 'hidden' })
      if (hdr) await page.getByText(/HDR source.*SDR/).waitFor()
      if (!(await button('Export MP4').isEnabled()))
        throw new Error('MP4 is unavailable. Verify HEVC support, or run the phone test with --cli-only.')
      await page.locator('#resolution').selectOption(resolution)
    }
    const download = Promise.race([
      page.waitForEvent('download'),
      page
        .getByRole('dialog')
        .getByRole('alert')
        .innerText()
        .then((t) => {
          throw Error(t)
        }),
    ])
    await button('Export MP4').click()
    await (await download).saveAs(output)
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
