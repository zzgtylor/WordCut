import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { button } from './studioHelpers'
import { remoteEdit } from '../src/cloudClient'
import { openDocument, type Track } from '../src/project'
import { buildPlan, edit, initial } from '../src/edl'

test('cloud engine renders the exact public human speech edit and rejects different source bytes', async ({
  page,
}) => {
  test.skip(process.env.WORDCUT_CLOUD !== '1', 'The isolated remote engine only ships with a cloud build.')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const bytes = await readFile('public/voice/before.wav')
  const file = new File([bytes], 'before.wav', { type: 'audio/wav' })
  const legacy = await readFile('public/voice/edit.json', 'utf8')
  const project = JSON.parse(legacy)
  expect(project.version).toBe(2)
  const hash = (file: Buffer) => createHash('sha256').update(file).digest('hex')
  expect(hash(bytes)).toBe(project.audio.sha256)
  const track = { file, name: file.name, title: project.title, hash: hash(bytes), duration: 9.9 } as Track
  const { tokens } = openDocument(project, track)
  const input = remoteEdit(track, tokens, 'wav', 480)
  const documentText = await input.files[0].text()
  const clean = JSON.parse(documentText)
  expect(clean.version).toBe(5)
  expect(clean.title).toBe('')
  expect(clean.tokens).toHaveLength(tokens.length)
  for (const token of clean.tokens) {
    expect(token.speaker).toBe('1')
    expect(token.text).toBe(token.kind === 'word' ? 'x' : '')
  }
  for (const privateText of [file.name, project.title, 'John Rose', 'Greek', 'after'])
    expect(documentText).not.toContain(privateText)
  await page.goto('./render.html')
  const body = await page.evaluate(
    async ({ request, documentText, legacy }) => {
      const renderer = (window as any).wordcutRender
      if (!renderer) throw Error('Cloud engine not published')
      const source = new Uint8Array(await (await fetch('./voice/before.wav')).arrayBuffer())
      const input = [new TextEncoder().encode(documentText), source]
      const send = async (b: Uint8Array) => {
        for (let i = 0; i < b.length; i += 256 * 1024) {
          const data = (b.subarray(i, i + 256 * 1024) as any).toBase64()
          const r = await renderer.write(data)
          if (r.error) throw Error(r.error)
        }
      }
      const old = new TextEncoder().encode(legacy)
      await renderer.init({ ...request, files: [{ ext: 'json', bytes: old.length }, request.files[1]] })
      await send(old)
      await send(source)
      const rejected = (await renderer.prepare()).error
      await renderer.init(request)
      for (const bytes of input) await send(bytes)
      const check = await renderer.prepare()
      if (check.error) throw Error(check.error)
      const { data: size, error } = await renderer.finish()
      if (error) throw Error(error)
      const parts: string[] = []
      for (let i = 0; i < size; i += 256 * 1024) parts.push((await renderer.read()).data)
      input[1][800] ^= 1
      await renderer.init(request)
      for (const bytes of input) await send(bytes)
      const mismatch = (await renderer.prepare()).error
      return { parts, mismatch, rejected }
    },
    { request: input.request, documentText, legacy },
  )
  expect(body.rejected).toBe('protocol')
  const got = Buffer.concat(body.parts.map((b: string) => Buffer.from(b, 'base64')))
  const reference = await readFile('public/voice/after.wav')
  expect(got.length).toBe(reference.length)
  expect(reference.length).toBe(435404)
  expect(hash(reference)).toBe('49655aaa91ed3c03b91fe261f83bba2e384c013a288f7ba6a627bc311df77b3c')
  // Re-open the same project through the editor, independently of the cloud API.
  await page.goto('./')
  await button(page, 'Import').click()
  const files = page.locator('.import-dialog input[type=file]')
  await files.first().setInputFiles('public/voice/before.wav')
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles('public/voice/edit.json')
  await button(page, 'Open project').click()
  await page.locator('.import-dialog').waitFor({ state: 'detached' })
  await button(page, 'Export').click()
  const download = page.waitForEvent('download')
  await button(page, 'Export WAV').click()
  const ui = await readFile(await (await download).path())
  expect(hash(got)).toEqual(hash(ui))
  expect(hash(got)).toEqual(hash(reference))
  expect(body.mismatch).toBe('source')
  expect(errors).toEqual([])
})

test('the cloud MP4 follows the text cut on both sides of a retake', async ({ page }) => {
  test.skip(process.env.WORDCUT_CLOUD !== '1', 'Only the cloud build includes the renderer.')
  const bytes = await readFile('public/examples/before.mp4')
  const file = new File([bytes], 'before.mp4', { type: 'video/mp4' })
  const source = {
    file,
    name: file.name,
    title: 'Do not send the title',
    hash: createHash('sha256').update(bytes).digest('hex'),
    duration: 30,
    video: { width: 960, height: 540, fps: 25 },
  } as Track
  const words = JSON.parse(await readFile('public/examples/words.json', 'utf8'))
  const { tokens } = openDocument(words, source)
  const first = tokens.findIndex((t) => t.text === 'Well,')
  const last = tokens.findIndex((t) => t.text === 'over.')
  expect(first).toBeGreaterThan(0)
  expect(last).toBeGreaterThan(first)
  const indices = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const cut = edit(initial(tokens), { type: 'toggle', indices })
  const plan = buildPlan(cut.tokens, source.duration)
  expect(plan.total).toBeCloseTo(25.0717, 3)
  const input = remoteEdit(source, cut.tokens, 'mp4', 720)
  const documentText = await input.files[0].text()
  for (const privateText of [file.name, source.title, 'bakery', 'Well,'])
    expect(documentText).not.toContain(privateText)

  await page.goto('./render.html')
  const result = await page.evaluate(async ({ request, documentText, removed }) => {
    const renderer = (window as any).wordcutRender
    const call = async (method: string, arg?: unknown) => {
      const result = await renderer[method](arg)
      if (result.error) throw Error(method + ' ' + result.error)
      return result.data
    }
    const source = new Uint8Array(await (await fetch('./examples/before.mp4')).arrayBuffer())
    await call('init', request)
    const block = 256 * 1024
    for (const item of [new TextEncoder().encode(documentText), source])
      for (let i = 0; i < item.length; i += block)
        await call('write', (item.subarray(i, i + block) as any).toBase64())
    await call('prepare')
    const size: number = await call('finish')
    if (!size || size > 96 * 1024 * 1024) throw Error('MP4 size outside the transfer limits')
    const chunks: Uint8Array<ArrayBuffer>[] = []
    for (let i = 0; i < size; i += block) chunks.push((Uint8Array as any).fromBase64(await call('read')))
    const movie = new Blob(chunks, { type: 'video/mp4' })
    if (movie.size !== size) throw Error('Incomplete MP4 transfer')
    const video = document.createElement('video')
    const url = URL.createObjectURL(movie)
    try {
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve()
        video.onerror = () => reject(Error('Browser could not read the rendered MP4'))
        video.preload = 'metadata'
        video.src = url
      })
      // Compare the loudness contour of four two-second passages, allowing
      // for AAC priming. A file with the right duration but a tail cut fails.
      const context = new OfflineAudioContext(1, 1, 16000)
      const envelope = async (bytes: ArrayBuffer) => {
        const pcm = (await context.decodeAudioData(bytes)).getChannelData(0)
        return Array.from({ length: Math.floor(pcm.length / 160) }, (_, i) => {
          let square = 0
          for (let j = 160 * i; j < 160 * (i + 1); j++) square += pcm[j] ** 2
          return Math.sqrt(square / 160)
        })
      }
      const before = await envelope(source.buffer)
      const after = await envelope(await movie.arrayBuffer())
      const scores = [110, 890, 1420, 2080].map((at) => {
        const x = after.slice(at, at + 200)
        const best = (offset: number) =>
          Math.max(...Array.from({ length: 13 }, (_, i) => {
            const start = at + offset + i - 6
            const y = before.slice(start, start + x.length)
            const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
            const a = mean(x), b = mean(y)
            const xy = x.reduce((n, v, j) => n + (v - a) * (y[j] - b), 0)
            const power = (xs: number[], m: number) => xs.reduce((n, v) => n + (v - m) ** 2, 0)
            return xy / Math.sqrt(power(x, a) * power(y, b))
          }))
        return { aligned: best(at === 110 ? 0 : removed), wrong: best(at === 110 ? removed : 0) }
      })
      return { scores, width: video.videoWidth, height: video.videoHeight, seconds: video.duration }
    } finally {
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
    }
  }, {
    request: input.request,
    documentText,
    removed: Math.round(100 * (source.duration - plan.total)),
  })
  expect(result.width).toBe(960)
  expect(result.height).toBe(540)
  expect(Math.abs(result.seconds - plan.total)).toBeLessThan(0.05)
  for (const { aligned, wrong } of result.scores) {
    expect(aligned).toBeGreaterThan(0.8)
    expect(aligned - wrong).toBeGreaterThan(0.15)
  }
})

test('the cloud speech window is mono 16k audio and the response applies real timestamps', async ({
  page,
}) => {
  test.skip(process.env.WORDCUT_CLOUD !== '1', 'Only a cloud build includes the transfer engine.')
  await page.goto('./render.html')
  const result = await page.evaluate(async () => {
    const engine = (window as any).wordcutRender
    const data = new Uint8Array(await (await fetch('./voice/before.wav')).arrayBuffer())
    await engine.init({ task: 'transcribe', lang: 'en', files: [{ bytes: data.length, ext: 'wav' }] })
    for (let i = 0; i < data.length; i += 256 * 1024)
      await engine.write((data.subarray(i, i + 256 * 1024) as any).toBase64())
    const { data: n } = await engine.prepare()
    const audio = (await engine.samples(0)).data
    const v = new DataView((Uint8Array as any).fromBase64(audio).buffer)
    await engine.align({
      i: 0,
      chunks: [
        { text: 'He', timestamp: [0.5, 0.68] },
        { text: 'said', timestamp: [0.68, 0.97] },
      ],
    })
    const { data: response } = await engine.finish()
    return {
      n,
      channels: v.getUint16(22, true),
      rate: v.getUint32(24, true),
      overviewLength: new Float32Array((Uint8Array as any).fromBase64(response.overview).buffer).length,
      first: response.words[0],
      duration: response.duration,
    }
  })
  expect(result).toMatchObject({
    n: 1,
    channels: 1,
    rate: 16000,
    duration: 9.9,
    overviewLength: 1980,
    first: { text: 'He', start: 0.5, end: 0.68 },
  })
})

import type { Page } from '@playwright/test'
import { openMovie } from './studioHelpers'

async function capture(page: Page, path: string) {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path, animations: 'disabled' })
}

test('the command menu, chapters, saved cuts and delivery zip work in a real editing session', async ({
  page,
}, info) => {
  await page.goto('./')
  await button(page, 'Export').waitFor()
  await page.keyboard.press('Control+k')
  const field = page.getByRole('searchbox')
  await expect(field).toBeFocused()
  await field.fill('00:07')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('m')
  const dialog = page.getByRole('dialog')
  const name = dialog.getByLabel('Chapter name')
  await name.fill('A new start')
  await button(page, 'Save chapter').click()
  await expect(dialog).toHaveCount(0)
  await button(page, 'Saved versions').click()
  await dialog.getByLabel('Version name').fill('Short intro')
  await button(page, 'Save version').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await button(page, 'Chapters').click()
  await expect(dialog).toContainText('A new start')
  await capture(page, info.outputPath('chapters.png'))
  await dialog.getByRole('button', { name: 'Remove A new start' }).click()
  await expect(dialog).toHaveCount(0)
  await button(page, 'Saved versions').click()
  await dialog.getByRole('button', { name: 'Restore Short intro' }).click()
  await expect(dialog).toHaveCount(0)
  await button(page, 'Undo').click()
  await button(page, 'Chapters').click()
  await expect(dialog).not.toContainText('A new start')
  await page.keyboard.press('Escape')
  await button(page, 'Redo').click()
  await button(page, 'Export').click()
  const pending = page.waitForEvent('download')
  await button(page, 'Transcript & captions ZIP').click()
  const zip = await readFile(await (await pending).path())
  expect(zip.readUInt32LE()).toBe(0x04034b50)
  const text = zip.toString('utf8')
  for (const part of ['chapters.txt', 'A new start', 'captions.srt', 'captions.vtt', 'transcript.txt'])
    expect(text).toContain(part)
  expect(text).not.toContain('wordcut-edl')
})

test('the responsive workspace keeps the main actions visible and unclipped', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('./')
  await button(page, 'Import').waitFor()
  for (const locale of ['en', 'zh']) {
    if (locale === 'zh') {
      await button(page, 'Switch to Chinese').click()
      await expect(button(page, '切换至英语')).toBeEnabled()
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    for (const [width, height] of [
      [1440, 900],
      [1280, 720],
      [1024, 700],
      [768, 960],
      [390, 844],
      [320, 620],
    ]) {
      await page.setViewportSize({ width, height })
      await page.evaluate(
        () => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))),
      )
      await capture(page, info.outputPath(locale + '-' + width + '.png'))
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
      expect.soft(overflow, locale + width).toBe(false)
      const blocked = await page
        .locator('header button,header a,.studio-rail button,.mobile-studio, .edit-bar button')
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => {
              const { left, top, width, height } = node.getBoundingClientRect()
              if (!width || !height) return false
              return !node.contains(document.elementFromPoint(left + width / 2, top + height / 2))
            })
            .map((node) => node.getAttribute('aria-label') || node.textContent),
        )
      expect.soft(blocked, locale + width).toEqual([])
    }
  }
  expect(errors).toEqual([])
})
test('video preview, dialogs and commands fit the studio at desktop and phone widths', async ({
  page,
}, info) => {
  await openMovie(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await capture(page, info.outputPath('movie-desktop.png'))
  await button(page, 'Commands').click()
  await expect(page.getByRole('searchbox')).toBeFocused()
  await capture(page, info.outputPath('commands.png'))
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await capture(page, info.outputPath('movie-mobile.png'))
  await button(page, 'Commands').click()
  await page.getByRole('searchbox').fill('versions')
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Version name')).toBeVisible()
  await page.keyboard.press('Escape')
  await button(page, 'Export').click()
  await expect(button(page, 'Transcript & captions ZIP')).toBeVisible()
  await capture(page, info.outputPath('export-mobile.png'))
})
test('an authorized user must explicitly initiate every cloud job, including after a reconnect', async ({
  page,
}, info) => {
  test.skip(process.env.WORDCUT_CLOUD !== '1', 'private cloud build')
  const events: string[] = []
  let authorized = false
  await page.route('**/api/cloud/**', async (route) => {
    const req = route.request()
    const action = req.url().split('/').pop()!
    events.push(action)
    if (action === 'unlock') {
      expect(req.method()).toBe('POST')
      expect(req.headers().authorization).toBe('Bearer ' + 'test-'.repeat(9))
      authorized = true
    }
    if (action === 'lock') authorized = false
    if (action === 'quota')
      return route.fulfill({ json: { state: 'available', remaining: 498, reserve: 125 } })
    if (action === 'session' && !authorized) return route.fulfill({ status: 401, json: {} })
    return route.fulfill({ json: { ok: true, ready: true } })
  })
  const sent: string[] = []
  await page.routeWebSocket('**/api/cloud/run', (socket) => {
    socket.onMessage((msg) => {
      if (typeof msg === 'string' && msg.startsWith('{')) {
        sent.push(msg)
        socket.send(JSON.stringify({ kind: 'waiting', seconds: 4 }))
        socket.send(JSON.stringify({ kind: 'ready' }))
      } else if (typeof msg !== 'string') {
        socket.send(JSON.stringify({ kind: 'ack' }))
      } else if (msg === 'finish') {
        socket.send(JSON.stringify({ kind: 'processing' }))
        socket.send(JSON.stringify({ kind: 'error', code: 'busy' }))
      }
    })
  })
  await page.goto('./')
  await button(page, 'Cloud processing').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Access code').fill('test-'.repeat(9))
  await button(page, 'Connect').click()
  await expect(dialog).toContainText('498')
  await page.keyboard.press('Escape')
  await button(page, 'Import').click()
  await dialog.locator('input[type=file]').first().setInputFiles('public/voice/before.wav')
  await expect(dialog).toContainText('before.wav')
  await capture(page, info.outputPath('cloud-import.png'))
  expect(sent.length).toBe(0)
  await button(page, 'Upload & transcribe').click()
  await expect(dialog.getByRole('alert')).toContainText('busy')
  expect(sent).toHaveLength(1)
  expect(sent[0]).not.toContain('before.wav')
  await page.keyboard.press('Escape')
  await button(page, 'Export').click()
  await expect(button(page, 'Upload & render')).toBeVisible()
  await capture(page, info.outputPath('cloud-export.png'))
  await page.keyboard.press('Escape')
  await button(page, 'Cloud processing').click()
  await button(page, 'Disconnect').click()
  await expect(dialog.getByLabel('Access code')).toBeVisible()
  expect(events.filter((x) => x === 'lock')).toHaveLength(1)
  expect(sent).toHaveLength(1)
  const leaked = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage, location.href]).includes('test-'.repeat(9)),
  )
  expect(leaked).toBe(false)
})

test('the installed shell works offline under a project path without caching private jobs or transcription models', async ({
  page,
  context,
}, info) => {
  await page.goto('./')
  await button(page, 'Install WordCut').click()
  await expect(button(page, 'Enable offline editing')).toBeVisible()
  await capture(page, info.outputPath('install.png'))
  await button(page, 'Enable offline editing').click()
  await expect(page.getByRole('dialog')).toContainText('Offline editing is ready', { timeout: 60000 })
  await page.keyboard.press('Escape')
  const state = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel=manifest]')!
    const m = await (await fetch(link.href)).json()
    const icons = await Promise.all(
      m.icons.map(async (icon: { src: string }) => {
        const img = new Image()
        img.src = new URL(icon.src, link.href).href
        await img.decode()
        return img.naturalWidth
      }),
    )
    await fetch('/api/cloud/health').catch(() => {})
    const registration = await navigator.serviceWorker.ready
    const keys = await caches.keys()
    const urls = (
      await Promise.all(
        keys.map(async (name) => (await (await caches.open(name)).keys()).map((k) => k.url)),
      )
    ).flat()
    return { icons, start: new URL(m.start_url, link.href).href, scope: registration.scope, urls }
  })
  expect(state.icons).toEqual(expect.arrayContaining([192, 512]))
  expect(state.scope).toBe(state.start)
  expect(new URL(state.scope).pathname).toBe(process.env.WORDCUT_ROOT === '1' ? '/' : '/WordCut/')
  expect(state.urls).toContain(state.start)
  expect(
    state.urls.filter((s) => /\/api\/|\/models\/|\/ort\/|\.wasm|render\.html|\.wav$|\.zip$/.test(s)),
  ).toEqual([])
  // Safari and mobile storage pressure can evict only the CacheStorage data.
  await page.evaluate(async () => {
    for (const key of await caches.keys()) if (key.startsWith('wordcut-shell:')) await caches.delete(key)
  })
  await button(page, 'Install WordCut').click()
  await expect(button(page, 'Enable offline editing')).toBeEnabled()
  await button(page, 'Enable offline editing').click()
  await expect(page.getByRole('dialog')).toContainText('Offline editing is ready', { timeout: 60000 })
  await page.keyboard.press('Escape')
  await context.setOffline(true)
  try {
    await page.reload()
    await button(page, 'Export').click()
    const pending = page.waitForEvent('download')
    await button(page, 'Transcript & captions ZIP').click()
    expect((await readFile(await (await pending).path())).length).toBeGreaterThan(500)
  } finally {
    await context.setOffline(false)
  }
})
