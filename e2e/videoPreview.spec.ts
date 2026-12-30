import { test, expect, type Locator } from '@playwright/test'

const position = (video: Locator) => video.evaluate((element: HTMLVideoElement) => element.currentTime)

test('video follows transcript seeks, the local rough-cut player and skipped edits', async ({
  page,
}, info) => {
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const video = page.locator('.workspace .video-preview video')
  await page.goto('./')
  await expect(video).toHaveCount(0)
  await click('Import')
  const files = page.locator('.import-dialog input[type=file]')
  await files.first().setInputFiles('public/examples/before.mp4')
  await expect(page.locator('.video-estimate')).toContainText(/about \d+ MB at default size/)
  await click('Project / JSON')
  await files.last().setInputFiles('public/examples/words.json')
  await click('Open project')
  await expect(video).toBeVisible()
  await expect(video).toHaveJSProperty('muted', true)
  await expect(video).toHaveJSProperty('volume', 0)
  await expect(video).toHaveJSProperty('videoWidth', 960)
  await expect(video).toHaveAttribute('src', /^blob:/)
  const well = page.locator('.token', { hasText: 'Well,' })
  await well.click()
  await expect.poll(() => position(video)).toBeCloseTo(6.9732, 2)

  await click('AI Rough Cut')
  await click('Preview cut')
  const audition = page.locator('.rough-dialog video')
  await expect(audition).toBeVisible()
  await expect(audition).toHaveJSProperty('muted', true)
  await expect.poll(() => position(audition)).toBeGreaterThan(0.1)
  await page.getByRole('dialog').getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.poll(() => position(video)).toBeCloseTo(6.9732, 2)
  await page.screenshot({ path: info.outputPath('rough-video.png') })
  await click('Apply all')
  await expect(audition).toHaveCount(0)

  // Paused inspection keeps the selected source frame in both modes.
  const source = page.locator('.workspace .video-preview .vp-meta time')
  async function inspect(label: RegExp) {
    await expect(source).toHaveText(label)
    await expect(video).toHaveJSProperty('paused', true)
    await expect.poll(() => position(video)).toBeCloseTo(10.2368, 2)
    await expect(video).toHaveJSProperty('seeking', false)
  }
  await page.locator('.token.deleted', { hasText: 'Wait,' }).click()
  await inspect(/^Cut source /)
  await click('Original')
  await inspect(/^Source /)
  await click('Edited')
  await inspect(/^Cut source /)

  // Arm before Play so even a brief start inside the cut is observable.
  const playback = await video.evaluateHandle((element: HTMLVideoElement) => {
    let firstSeek: number | undefined
    const events: number[] = []
    const frames: number[] = []
    const listeners = new AbortController()
    function sample(event: Event) {
      if (event.type === 'seeking') firstSeek ??= element.currentTime
      if (!element.paused && !element.seeking) events.push(element.currentTime)
    }
    for (const name of ['seeking', 'play', 'playing', 'seeked', 'timeupdate']) {
      element.addEventListener(name, sample, { signal: listeners.signal })
    }
    function frame(_: number, metadata: VideoFrameCallbackMetadata) {
      if (!element.paused && !element.seeking) frames.push(metadata.mediaTime)
      callback = element.requestVideoFrameCallback(frame)
    }
    let callback = element.requestVideoFrameCallback(frame)
    return {
      frames,
      stop() {
        listeners.abort()
        element.cancelVideoFrameCallback(callback)
        return { firstSeek, events, frames }
      },
    }
  })
  await click('Play')
  await expect(source).toHaveText(/^Source /)
  await expect
    .poll(() => playback.evaluate(({ frames }) => frames.length))
    .toBeGreaterThan(2)
  await click('Pause')
  const { firstSeek, events, frames } = await playback.evaluate((recording) => recording.stop())
  await playback.dispose()
  const cutEnd = 11.9015
  // The seek targets the first full 25 fps frame after the cut. The media
  // clock may already have advanced through the shortened gap when it settles.
  expect(firstSeek).toBeCloseTo(Math.ceil(cutEnd * 25) / 25, 2)
  expect(events[0]).toBeGreaterThanOrEqual(cutEnd)
  expect(Math.min(...events, ...frames)).toBeGreaterThanOrEqual(cutEnd)
  expect(frames.at(-1)!).toBeGreaterThan(frames[0])

  // Normal continuous playback from the preceding kept word still crosses the cut.
  await well.click()
  await click('Play')
  await expect.poll(() => position(video)).toBeGreaterThan(12.75)
  await click('Pause')
  await expect(video).toHaveJSProperty('paused', true)
  await expect(video).toHaveJSProperty('seeking', false)
  await page.screenshot({ path: info.outputPath('timeline-video.png') })
  const stopped = await position(video)
  await click('Hide video preview')
  await expect(video).toHaveCount(0)
  await click('Show video preview')
  await expect.poll(() => position(video)).toBeCloseTo(stopped, 2)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(video).toBeInViewport()
  await expect(page.locator('.page')).toBeInViewport()
  await page.screenshot({ path: info.outputPath('mobile-video.png') })
})
