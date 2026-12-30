import { readdir } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { button, openMovie } from './studioHelpers'

test.skip(process.env.WORDCUT_CLOUD === '1', 'Public build only')

const privateAsset = /CloudDialog|VaultDialog|MovieDialog|longSpeech|cloudProject|render\.html/

test('the public build has no private renderer or workspace chunks', async () => {
  const files = [...(await readdir('dist')), ...(await readdir('dist/assets'))]
  expect(files.filter((file) => privateAsset.test(file))).toEqual([])
})

test('a host flag cannot enable private jobs or drafts in the public editor', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, '__WORDCUT_CLOUD__', { value: true }))
  const requests: string[] = []
  await page.route('**/api/cloud/**', (route) => {
    requests.push(route.request().url())
    return route.fulfill({ status: 401 })
  })
  page.on('websocket', (socket) => requests.push(socket.url()))
  await openMovie(page)
  expect.soft(await page.getByText('Local + optional Gemini').isVisible()).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  const privateActions = page.getByRole('button', { name: /Cloud processing|Encrypted drafts/ })
  expect.soft(await privateActions.count()).toBe(0)
  await button(page, 'Commands').click()
  await expect(button(page, 'Device drafts')).toBeVisible()
  expect.soft(await privateActions.count()).toBe(0)
  await page.keyboard.press('Escape')
  await button(page, 'API key').click()
  await expect(page.getByLabel('Google AI Studio API Key')).toBeVisible()
  await page.keyboard.press('Escape')
  await button(page, 'Export').click()
  await expect(button(page, 'Export MP4')).toBeEnabled()
  expect(requests.filter((url) => url.includes('/api/cloud/'))).toEqual([])
})

test('the public offline editor caches no private client code', async ({ page }) => {
  await page.goto('./')
  const dialog = page.getByRole('dialog')
  await button(page, 'Install WordCut').click()
  await expect(dialog).toContainText('transcription models')
  expect.soft(await dialog.innerText()).not.toMatch(/cloud jobs|cloud drafts/i)
  await button(page, 'Enable offline editing').click()
  await expect(dialog).toContainText('Offline editing is ready', { timeout: 60000 })
  const scripts = await page.evaluate(async () => {
    const files: string[] = []
    const clients: string[] = []
    for (const key of await caches.keys()) {
      const cache = await caches.open(key)
      for (const request of await cache.keys()) {
        const path = new URL(request.url).pathname
        files.push(path)
        if (path.endsWith('.js') && (await (await cache.match(request))!.text()).includes('/api/cloud/'))
          clients.push(path)
      }
    }
    return { files, clients }
  })
  expect(scripts.files.some((path) => path.endsWith('.js'))).toBe(true)
  expect.soft(scripts.files.filter((path) => privateAsset.test(path))).toEqual([])
  expect.soft(scripts.clients).toEqual([])
  await page.keyboard.press('Escape')
  await button(page, 'Switch to Chinese').click()
  await button(page, '安装 WordCut').click()
  await expect(dialog).toContainText('转写模型')
  expect(await dialog.innerText()).not.toMatch(/云端处理|云草稿/)
})
