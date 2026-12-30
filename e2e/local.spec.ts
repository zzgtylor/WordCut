import { checkedOnnxRequests } from './modelRequests'
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test'
import { recordUnexpectedRequests } from './browserRequests'
import { readFile } from 'node:fs/promises'
import { Input, BlobSource, MP4 } from 'mediabunny'
import manifest from '../src/localModels.json' with { type: 'json' }
import { runtimeDir, loaderName } from '../src/runtimePath'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const file = (page: Page) => page.locator('.import-dialog input[type=file]').first()
// Cold WASM startup and first audio inference are separate waits. Use a
// finite wall-clock bound even if the elapsed-seconds indicator still ticks.
async function waitForRecognition(page: Page, ready: Locator, windows = 1) {
  const failure = dialog(page).getByRole('alert')
  const running = dialog(page)
    .getByRole('status')
    .filter({ hasText: /Transcribing locally/ })
  await expect(running.or(ready).or(failure).first()).toBeVisible({ timeout: 120000 })
  await expect(ready.or(failure).first()).toBeVisible({ timeout: 150000 * windows })
  if (await failure.isVisible()) throw new Error(await failure.innerText())
  await expect(ready).toBeVisible()
}

async function enter(page: Page) {
  const unexpected: string[] = []
  const models: string[] = []
  page.context().on('request', recordUnexpectedRequests(test.info().project.use.baseURL, unexpected))
  page.context().on('request', (request) => {
    const url = new URL(request.url())
    if (!['http:', 'https:'].includes(url.protocol)) return
    if (url.pathname.includes('/models/')) models.push(url.pathname + url.search)
  })
  page.on('requestfailed', (r) =>
    console.log('Network error', r.url().slice(0, 170), r.failure()?.errorText),
  )
  page.on('pageerror', (e) => console.log('page error', e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('error', m.text().slice(0, 200))
  })
  await page.goto('./')
  await button(page, 'Import').click()
  await expect(button(page, 'On device')).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog(page).locator('input[type=password]')).toHaveCount(0)
  expect(models).toHaveLength(0)
  return { unexpected, models }
}

// Word error rate for the fixed English clip, independent of case, punctuation,
// word-boundary spans, and the visual pause chips. Keep contractions together.
const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/['’]/gu, '')
    .match(/[\p{L}\p{N}]+/gu) ?? []

function wordErrorRate(reference: string[], actual: string[]) {
  const row = Array.from({ length: actual.length + 1 }, (_, i) => i)
  for (const expected of reference) {
    let diagonal = row[0]++
    actual.forEach((word, i) => {
      const above = row[i + 1]
      row[i + 1] = word === expected ? diagonal : 1 + Math.min(diagonal, above, row[i])
      diagonal = above
    })
  }
  return row[actual.length] / reference.length
}

// These regression limits describe one sample, not a quality claim for other recordings.
const samples = {
  base: { size: '101 MB', label: 'Whisper Base', folder: '/whisper-base/', wer: 0.2 },
  tiny: { size: '65 MB', label: 'Whisper Tiny', folder: '/whisper-tiny/', wer: 0.65 },
  sense: { size: '261 MB', label: 'SenseVoice', folder: '/sherpa-onnx-sense-voice', wer: 0.2 },
}
for (const model of ['base', 'tiny', 'sense'] as const) {
  const sample = samples[model]
  test(`LibriSpeech WER and private on-device transcription with ${model}`, async ({ page }, info) => {
    test.setTimeout(330000)
    const { unexpected, models } = await enter(page)
    const runtimeRequests: string[] = []
    page.context().on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname.includes('/ort/')) runtimeRequests.push(url.href)
    })
    // A returning visitor still has the previous cache key. Even a stale
    // response with the right byte count must not win over the new pair.
    await page.evaluate(async ({ name, bytes, sha256 }) => {
      const cache = await caches.open('transformers-cache')
      await cache.put(`./ort/${name}?v=${sha256.slice(0, 12)}`, new Response(new Uint8Array(bytes)))
    }, manifest.runtime)
    const select = page.getByLabel('Local model')
    await expect(select).toHaveValue('base')
    if (model !== 'base') await select.selectOption(model)
    await file(page).setInputFiles('public/voice/before.wav')
    await expect(dialog(page)).toContainText(sample.size)
    // The terms of SenseVoice ask for its source wherever it is used.
    const terms = dialog(page).getByRole('link', { name: 'Model license' })
    if (model === 'sense') {
      await expect(dialog(page)).toContainText('FunASR, Alibaba Group')
      const response = await page.request.get(new URL((await terms.getAttribute('href'))!, page.url()).href)
      expect(await response.text()).toContain('FunASR Model Open Source License Agreement')
    } else await expect(terms).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('import.png') })
    await button(page, 'Transcribe locally').click()
    await expect(dialog(page).getByRole('status')).toContainText(new RegExp(sample.label + ' .*%', 'i'))
    await waitForRecognition(page, dialog(page).getByRole('heading', { name: 'AI Rough Cut' }))
    await dialog(page).getByRole('button', { name: 'Close', exact: true }).click()
    await expect(page.locator('.draft-btn.saved')).toBeVisible()
    const words: { text: string }[] = JSON.parse(await readFile('public/voice/words.json', 'utf8'))
    const reference = normalize(words.map((word) => word.text).join(' '))
    const spoken = await page.locator('.words .token:not(.silence)').allTextContents()
    const actual = normalize(spoken.join(' '))
    expect(reference.length).toBeGreaterThan(0)
    const wer = wordErrorRate(reference, actual)
    console.log(
      `LibriSpeech ${model} WER ${(wer * 100).toFixed(1)}% (${reference.length} reference words)`,
      actual.join(' '),
    )
    expect(wer).toBeLessThanOrEqual(sample.wer)
    // Only the chosen model and the small voice detector are downloaded.
    const [detector, recognizer] = [true, false].map((small) =>
      models.filter((url) => url.includes('/silero-vad/') === small),
    )
    expect(detector).toHaveLength(1)
    expect(checkedOnnxRequests(detector, 'speech')).toHaveLength(1)
    expect(checkedOnnxRequests(recognizer, model)).toHaveLength(model === 'sense' ? 1 : 2)
    expect(recognizer.every((url) => url.includes(sample.folder))).toBe(true)
    const dir = new URL(runtimeDir, info.project.use.baseURL)
    expect(runtimeRequests.filter((url) => url.endsWith('.wasm'))).toEqual([
      new URL(manifest.runtime.name, dir).href,
    ])
    expect(runtimeRequests).toContain(new URL(loaderName, dir).href)
    expect(runtimeRequests.every((url) => url.startsWith(dir.href))).toBe(true)
    await page.screenshot({ path: info.outputPath('speech.png') })
    await button(page, 'Import').click()
    await select.selectOption(model)
    await expect(dialog(page)).toContainText('Cached')
    expect(unexpected).toEqual([])
  })
}

test('imports a real MP4, applies a rough cut and exports H.264/AAC', async ({ page }, info) => {
  const { unexpected, models } = await enter(page)
  await file(page).setInputFiles('public/examples/before.mp4')
  await button(page, 'Project / JSON').click()
  await dialog(page).locator('input[type=file]').last().setInputFiles('public/examples/words.json')
  await button(page, 'Open project').click()
  await expect(dialog(page)).toHaveCount(0)
  await button(page, 'AI Rough Cut').click()
  await page.screenshot({ path: info.outputPath('rough.png') })
  await button(page, 'Apply all').click()
  await expect(button(page, 'Undo')).toBeEnabled()
  // The public 559-frame case study also cuts “Well,” before the retake.
  await page.locator('.token').filter({ hasText: 'Well,' }).click()
  await page.keyboard.press('Backspace')
  await expect(page.locator('.token.deleted').filter({ hasText: 'Well,' })).toHaveCount(1)
  await verifyExport(page, info, true)
  expect(models).toHaveLength(0)
  expect(unexpected).toEqual([])
})

test('60 s local preview protects the tail, resumes after reload and preserves undo', async ({
  page,
}, info) => {
  test.setTimeout(900000)
  const { unexpected, models } = await enter(page)
  // Hold the original's SHA-256 stream open. The preview must be editable
  // before verification, with no unverified draft, backup or continuation.
  await page.evaluate(() => {
    const stream = File.prototype.stream
    let release!: () => void
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    Object.assign(window, { finishVerification: release })
    File.prototype.stream = function () {
      const raw = stream.call(this)
      if (this.name !== 'demo.mp3') return raw
      return raw.pipeThrough(
        new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
          async transform(chunk, controller) {
            await hold
            controller.enqueue(chunk)
          },
        }),
      )
    }
  })
  await file(page).setInputFiles('public/demo.mp3')
  await dialog(page).getByRole('checkbox').uncheck()
  await button(page, 'Try 60 s').click()
  await waitForRecognition(page, button(page, 'Continue transcription'), 3)
  await expect(page.locator('.words').first()).toContainText(/\p{Script=Han}/u)
  const count = await page.locator('.words [data-idx]').count()
  await page.locator('.words [data-idx]').first().click()
  await page.keyboard.press('Backspace')
  await expect(button(page, 'Undo')).toBeEnabled()
  await expect(button(page, 'Continue transcription')).toBeDisabled()
  await expect(page.locator('.draft-btn')).toContainText('Verifying')
  await button(page, 'Export').click()
  await dialog(page).getByRole('button', { name: /^JSON/ }).click()
  await expect(button(page, 'Export JSON')).toBeDisabled()
  await button(page, 'Cancel').click()
  await button(page, 'Drafts').click()
  await expect(dialog(page)).toContainText('Saving changes')
  await button(page, 'Cancel switch').click()
  await page.evaluate(() => (window as unknown as { finishVerification: () => void }).finishVerification())
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(button(page, 'Continue transcription')).toBeVisible()
  await page.screenshot({ path: info.outputPath('trial.png') })
  await button(page, 'Continue transcription').click()
  await Promise.race([
    expect(page.locator('.preview-banner')).toHaveCount(0, { timeout: 210000 }),
    dialog(page)
      .getByRole('alert')
      .innerText({ timeout: 210000 })
      .then((text) => {
        throw new Error(text)
      }),
  ])
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, 'Undo')).toBeEnabled()
  expect(await page.locator('.words [data-idx]').count()).toBeGreaterThan(count)
  await button(page, 'Undo').click()
  await expect(button(page, 'Redo')).toBeEnabled()
  // Encoder, decoder and the voice detector, each loaded from the network once.
  expect(checkedOnnxRequests(models, 'base', 'speech')).toHaveLength(3)
  expect(unexpected).toEqual([])
})

test('model unavailable leaves media local and a visible path to retry', async ({ page }) => {
  const { unexpected } = await enter(page)
  await page.context().route('**/models/**', (route) => route.fulfill({ status: 404, body: '' }))
  await file(page).setInputFiles('public/voice/before.wav')
  await button(page, 'Transcribe locally').click()
  await expect(dialog(page).getByRole('alert')).toContainText('No media was uploaded')
  await expect(button(page, 'Transcribe locally')).toBeEnabled()
  await expect(button(page, 'On device')).toHaveAttribute('aria-pressed', 'true')
  expect(unexpected).toEqual([])
})

async function verifyExport(page: Page, info: TestInfo, reference: boolean) {
  await button(page, 'Export').click()
  await page.screenshot({ path: info.outputPath('mp4.png') })
  const downloaded = Promise.race([
    page.waitForEvent('download', { timeout: 100000 }),
    dialog(page)
      .getByRole('alert')
      .innerText({ timeout: 100000 })
      .then((text) => {
        throw new Error(text)
      }),
  ])
  await button(page, 'Export MP4').click()
  const download = await downloaded
  expect(download.suggestedFilename()).toMatch(/-edited\.mp4$/)
  const path = info.outputPath('cut.mp4')
  await download.saveAs(path)
  const input = new Input({
    formats: [MP4],
    source: new BlobSource(new Blob([new Uint8Array(await readFile(path))])),
  })
  try {
    const video = await input.getPrimaryVideoTrack()
    const audio = await input.getPrimaryAudioTrack()
    expect(await video?.getCodec()).toBe('avc')
    expect(await audio?.getCodec()).toBe('aac')
    expect(await video?.getDisplayWidth()).toBe(960)
    expect(Math.abs((await video!.computeDuration()) - (await audio!.computeDuration()))).toBeLessThan(0.08)
    const duration = await input.computeDuration()
    expect(duration).toBeLessThan(30)
    expect(duration).toBeGreaterThan(10)
    if (reference) {
      expect(Math.abs(duration - 22.3717)).toBeLessThan(0.08)
      expect(Math.round((await video!.computeDuration()) * 25)).toEqual(559)
    }
    console.log(
      'H.264 + AAC video and audio durations',
      await video!.computeDuration(),
      await audio!.computeDuration(),
    )
  } finally {
    input.dispose()
  }
}

test('transcribes a video, checks the suggested edits and exports it without JSON or a key', async ({
  page,
}, info) => {
  test.setTimeout(420000)
  const { unexpected, models } = await enter(page)
  await file(page).setInputFiles('public/examples/before.mp4')
  await button(page, 'Transcribe locally').click()
  await waitForRecognition(page, dialog(page).getByRole('heading', { name: 'AI Rough Cut' }))
  await button(page, 'Review edits').click()
  await expect(dialog(page).getByRole('checkbox').first()).toBeVisible()
  await page.screenshot({ path: info.outputPath('local-video.png') })
  // Same three internal silences as the word-JSON path. Check the actual media
  // timing instead of treating a successful download as a successful edit.
  await expect(
    dialog(page).locator('.rough-categories button').filter({ hasText: 'Long gaps' }).locator('strong'),
  ).toHaveText('3', { timeout: 2000 })
  await expect(
    page
      .locator('.words')
      .filter({ hasText: /croissant/i })
      .first(),
  ).toBeAttached()
  await dialog(page)
    .getByRole('button', { name: /^Apply (all|selected)$/ })
    .click()
  await expect(button(page, 'Undo')).toBeEnabled()
  await verifyExport(page, info, false)
  // Encoder, decoder and the voice detector, each loaded from the network once.
  expect(checkedOnnxRequests(models, 'base', 'speech')).toHaveLength(3)
  expect(unexpected).toEqual([])
})

test('the model downloads while the options are open, once, and only until it is stopped', async ({
  page,
}) => {
  const { unexpected, models } = await enter(page)
  await page.getByLabel('Local model').selectOption('tiny')
  // Nothing before there is a recording, and nothing for a finished transcript.
  await page.waitForTimeout(500)
  expect(models).toEqual([])
  const early = dialog(page).locator('.early-download')
  let release = () => {}
  const hold = new Promise<void>((resolve) => (release = resolve))
  const decoder = /\/onnx\/decoder_model_merged_quantized\.onnx(?:\.parts\/[a-f0-9]{64})?$/
  const held: string[] = []
  await page.route(decoder, async (route) => {
    held.push(new URL(route.request().url()).pathname)
    await hold
    await route.continue().catch(() => {})
  })
  await file(page).setInputFiles('public/voice/before.wav')
  await expect(early).toContainText(/Whisper Tiny · \d+%/)
  await expect.poll(() => held.length).toBe(1)
  await button(page, 'Stop download').click()
  await expect(early).toHaveCount(0)
  await expect(dialog(page)).toContainText('65 MB')
  // The first decoder request was deliberately cancelled. Count the complete retry separately.
  expect(models.filter((url) => url.includes('.onnx'))).toEqual(held)
  const retry = models.length
  release()
  await page.unroute(decoder)
  await button(page, 'Gemini').click()
  await button(page, 'On device').click()
  await expect(dialog(page)).toContainText('Whisper Tiny is cached', { timeout: 60000 })
  await expect(early).toHaveCount(0)
  expect(checkedOnnxRequests(models.slice(retry), 'tiny')).toHaveLength(2)
  const before = models.length
  await button(page, 'Transcribe locally').click()
  await waitForRecognition(page, dialog(page).getByRole('heading', { name: 'AI Rough Cut' }))
  // Only the small voice detector was still missing.
  expect(checkedOnnxRequests(models.slice(before), 'speech')).toHaveLength(1)
  expect(models.slice(before).filter((url) => !url.includes('/silero-vad/'))).toEqual([])
  expect(unexpected).toEqual([])
})
