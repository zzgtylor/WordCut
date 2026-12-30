import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const words = [
  { text: '公开介绍。', speaker: '甲', start: 0, end: 1 },
  { text: '内部备注。', speaker: '甲', start: 1, end: 2 },
  { text: '谢谢。', speaker: '甲', start: 2, end: 3 },
  { text: 'Good', speaker: 'B', start: 4, end: 5 },
  { text: 'morning.', speaker: 'B', start: 5, end: 9.6 },
]
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const en = (page: Page) => button(page, 'Import')
const word = (page: Page, i: number) => page.locator('[data-idx="' + i + '"]')
const dialog = (page: Page) => page.getByRole('dialog')
const saved = (page: Page) => expect(page.locator('.draft-btn.saved')).toBeVisible()
async function open(page: Page, zh = false, buffer = Buffer.from(JSON.stringify(words))) {
  await page.goto('./')
  await button(page, zh ? '导入' : 'Import').click()
  const inputs = dialog(page).locator('input[type=file]')
  await inputs.first().setInputFiles('public/voice/before.wav')
  await button(page, zh ? '项目 / JSON' : 'Project / JSON').click()
  await inputs.last().setInputFiles({ name: 'private.json', mimeType: 'application/json', buffer })
  await button(page, zh ? '打开项目' : 'Open project').click()
  await expect(dialog(page)).toHaveCount(0)
  await saved(page)
}
async function cut(page: Page, i = 1) {
  await word(page, i).click()
  await page.keyboard.press('Backspace')
  await expect(page.locator('.token.deleted[data-idx="' + i + '"]')).toBeVisible()
}
async function clipboard(page: Page, expected: string, mod = 'Control') {
  await page.evaluate(() => navigator.clipboard.writeText('unchanged'))
  await page.keyboard.press(mod + '+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected)
}
async function quota(page: Page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (this.name === 'edits') throw new DOMException('No space', 'QuotaExceededError')
      return put.apply(this, args)
    }
    Object.assign(window, {
      releaseQuota: () => {
        IDBObjectStore.prototype.put = put
      },
    })
  })
}
test('clipboard hides deleted text with cuts visible or hidden, including reverse cross-paragraph selection', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page)
  await cut(page)
  const clean = '甲: 公开介绍。谢谢。\n\nB: Good morning.'
  await page.keyboard.press('Control+a')
  await clipboard(page, clean)
  for (const i of [1, 3]) {
    await word(page, i).click()
    await clipboard(page, 'unchanged')
    await expect(page.getByText('No retained words to copy')).toBeVisible()
    if (i === 3) await expect(button(page, 'Paste after')).toBeEnabled()
    else await expect(button(page, 'Paste after')).toBeHidden()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('unchanged')
  }
  await page.getByRole('switch', { name: 'Show cuts' }).click()
  await expect(word(page, 1)).toHaveCount(0)
  await page.keyboard.press('Meta+a')
  await clipboard(page, clean, 'Meta')
  const from = await word(page, 5).boundingBox(),
    to = await word(page, 0).boundingBox()
  await page.mouse.move(from!.x + 5, from!.y + 6)
  await page.mouse.down()
  await page.mouse.move(to!.x + 8, to!.y + 6, { steps: 8 })
  await page.mouse.up()
  await clipboard(page, clean)
  await button(page, 'Undo').click()
  await page.keyboard.press('Control+a')
  await clipboard(page, clean.replace('谢谢。', '内部备注。谢谢。'))
})
for (const zh of [false, true])
  test(
    'quota failure keeps edits and current backup through cancel and retry in ' +
      (zh ? 'Chinese' : 'English'),
    async ({ page, context }, info) => {
      if (zh) await page.addInitScript(() => localStorage.setItem('wordcut:language', 'zh'))
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await open(page, zh)
      await cut(page)
      await saved(page)
      await page.keyboard.press('Control+a')
      await clipboard(
        page,
        zh ? '甲　公开介绍。谢谢。\n\nB　Good morning.' : '甲: 公开介绍。谢谢。\n\nB: Good morning.',
      )
      await quota(page)
      // The synthetic timings omit actual speech at 3–4 s in this WAV.
      // Exercise the same storage failure after explicitly reviewing the gap.
      await expect(button(page, zh ? '缩短 0 处停顿' : 'Shorten 0 gaps')).toBeDisabled()
      await button(page, zh ? '试听 1 处待确认停顿' : 'Review gaps with uncertain timing').click()
      const gap = dialog(page).getByRole('checkbox')
      await expect(gap).toHaveCount(1)
      await expect(gap).not.toBeChecked()
      await button(page, zh ? '试听此处 00:03.0' : 'Play here 00:03.0').click()
      await gap.check()
      await button(page, zh ? '全部应用' : 'Apply all').click()
      const warning = page.locator('.save-failed')
      await expect(warning).toBeVisible()
      await button(page, zh ? '草稿箱' : 'Drafts').click()
      await expect(dialog(page).getByRole('heading')).toHaveText(
        zh ? '当前修改尚未保存' : 'Unsaved changes',
      )
      await expect(page.locator('dialog[open]')).toHaveCount(1)
      const blocked = await page.locator('.guard-actions button').evaluateAll((controls) =>
        controls
          .filter((el) => {
            const rect = el.getBoundingClientRect()
            const bounds = el.closest('dialog')!.getBoundingClientRect()
            return (
              rect.left < bounds.left ||
              rect.right > bounds.right ||
              !el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
            )
          })
          .map((el) => el.textContent),
      )
      expect(blocked).toEqual([])
      await page.screenshot({ path: info.outputPath(zh ? 'saving-zh.png' : 'saving-en.png') })
      await button(page, zh ? '取消切换' : 'Cancel switch').click()
      await expect(word(page, 1)).toHaveClass(/deleted/)
      await button(page, zh ? '导入' : 'Import').click()
      const backup = zh ? '导出 JSON 备份' : 'Back up JSON'
      await dialog(page).getByRole('button', { name: backup }).click()
      await expect(dialog(page).locator('.export-tile[aria-pressed=true]')).toContainText('JSON')
      await button(page, zh ? '取消' : 'Cancel').click()
      await expect(warning).toBeVisible()
      await expect(dialog(page).getByRole('heading')).toHaveText(
        zh ? '当前修改尚未保存' : 'Unsaved changes',
      )
      await dialog(page)
        .getByRole('button', { name: zh ? '取消切换' : 'Cancel switch', exact: true })
        .click()
      await expect(dialog(page)).toHaveCount(0)
      await warning.getByRole('button', { name: backup, exact: true }).click()
      const pending = page.waitForEvent('download')
      await button(page, zh ? '导出 JSON' : 'Export JSON').click()
      const data = await readFile(await (await pending).path())
      const snapshot = JSON.parse(data.toString())
      expect(snapshot.tokens[1].deleted).toBe(true)
      expect(snapshot.tokens[3].keep).toBe(0.3)
      expect(snapshot.tokens[3].audible).toBe(true)
      await expect(warning).toBeVisible()
      await page.evaluate(() => (window as unknown as { releaseQuota: () => void }).releaseQuota())
      await button(page, zh ? '重试保存' : 'Retry save').click()
      await saved(page)
      await page.reload()
      await expect(word(page, 1)).toHaveClass(/deleted/)
      await expect(word(page, 3)).toHaveClass(/trimmed/)
      await open(page, zh, data)
      await expect(word(page, 1)).toHaveClass(/deleted/)
      await expect(word(page, 3)).toHaveClass(/trimmed/)
      await button(page, zh ? '导出' : 'Export').click()
      const wave = page.waitForEvent('download')
      await button(page, zh ? '导出 WAV' : 'Export WAV').click()
      expect((await wave).suggestedFilename()).toBe('before-edited.wav')
    },
  )
test('a stale tab can back up its own changes without overwriting the winning revision', async ({
  page,
  context,
}) => {
  await open(page)
  const second = await context.newPage()
  await second.goto('./')
  await saved(second)
  await page.bringToFront()
  await cut(page, 1)
  await saved(page)
  await second.bringToFront()
  await cut(second, 2)
  await expect(second.locator('.save-failed')).toContainText('Another tab')
  await en(second).click()
  await dialog(second).getByRole('button', { name: 'Back up JSON' }).click()
  const pending = second.waitForEvent('download')
  await button(second, 'Export JSON').click()
  const data = await readFile(await (await pending).path())
  const back = JSON.parse(data.toString())
  expect(back.tokens[2].deleted).toBe(true)
  expect(back.tokens[1].deleted).toBe(false)
  await page.bringToFront()
  await page.reload()
  await expect(word(page, 1)).toHaveClass(/deleted/)
  await expect(word(page, 2)).not.toHaveClass(/deleted/)
  await open(page, false, data)
  await expect(word(page, 2)).toHaveClass(/deleted/)
  await expect(word(page, 1)).not.toHaveClass(/deleted/)
})

test('cancelling a slow language sample prevents it from replacing a later edit', async ({ page }) => {
  await page.goto('./')
  let resume!: () => void
  const hold = new Promise<void>((resolve) => {
    resume = resolve
  })
  await page.route('**/demo.mp3', async (route) => {
    await hold
    await route.continue()
  })
  const request = page.waitForRequest('**/demo.mp3')
  await button(page, 'Switch to Chinese').click()
  await request
  await expect(dialog(page)).toContainText('正在载入示例')
  await button(page, '关闭').click()
  await page.locator('.token', { hasText: 'Well,' }).click()
  await page.keyboard.press('Backspace')
  resume()
  await saved(page)
  await page.reload()
  await expect(page.locator('.token.deleted', { hasText: 'Well,' })).toBeVisible()
})

test('unsupported video codecs are flagged before recognition and at export, XML remains available', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'VideoEncoder', { value: undefined })
  })
  await page.goto('./')
  await en(page).click()
  const files = dialog(page).locator('input[type=file]')
  await files.first().setInputFiles('public/examples/before.mp4')
  await expect(page.locator('.video-estimate')).toContainText('cannot decode')
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles('public/examples/words.json')
  await button(page, 'Open project').click()
  await saved(page)
  await button(page, 'Export').click()
  await expect(dialog(page)).toContainText('cannot decode')
  await expect(button(page, 'Export MP4')).toBeDisabled()
  await dialog(page)
    .getByRole('button', { name: /^FCPXML/ })
    .click()
  await expect(button(page, 'Export FCPXML')).toBeEnabled()
})

test('failing to load the optional Simplified Chinese dictionary keeps the recognized words', async ({
  page,
}) => {
  await page.route('**/t2cn-*.js', (route) => route.abort())
  await page.goto('./')
  await en(page).click()
  await dialog(page).locator('input[type=file]').first().setInputFiles('public/demo.mp3')
  await page.getByLabel('Local model').selectOption('tiny')
  await page.getByLabel('Speech').selectOption('zh')
  await dialog(page).getByRole('checkbox').uncheck()
  await button(page, 'Try 60 s').click()
  await expect(page.locator('.toast')).toContainText('original transcript was kept', { timeout: 120000 })
  await saved(page)
  await expect(page.locator('.words').first()).toContainText(/\p{Script=Han}/u)
  await page.reload()
  await expect(button(page, 'Continue transcription')).toBeVisible()
})

test('a denied system clipboard leaves the media available in the project and explains the difference', async ({
  page,
}) => {
  await open(page)
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await word(page, 0).click()
  await page.keyboard.press('Control+c')
  await expect(page.getByRole('status').filter({ hasText: /Clipboard permission denied/ })).toBeVisible({
    timeout: 1500,
  })
  await expect(button(page, 'Paste after')).toBeEnabled()
  await word(page, 2).click()
  await page.keyboard.press('Control+v')
  await expect(page.locator('.words .token:not(.silence)')).toHaveCount(6)
})

test('while a write is pending a backup stays available without marking it saved', async ({ page }) => {
  await page.clock.install()
  await open(page)
  await page.evaluate(() => {
    const proto = IDBTransaction.prototype
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'oncomplete')!
    const delayed: (() => void)[] = []
    Object.defineProperty(proto, 'oncomplete', {
      ...descriptor,
      set(this: IDBTransaction, listener: EventListener) {
        if (this.mode !== 'readwrite' || !this.objectStoreNames.contains('edits')) {
          descriptor.set!.call(this, listener)
          return
        }
        descriptor.set!.call(this, (e: Event) => delayed.push(() => listener.call(this, e)))
      },
    })
    Object.assign(window, {
      releaseSave: () => {
        Object.defineProperty(proto, 'oncomplete', descriptor)
        delayed.forEach((done) => done())
      },
      writeReached: () => delayed.length > 0,
    })
  })
  await cut(page)
  await page.waitForFunction(() => (window as unknown as { writeReached: () => boolean }).writeReached())
  await expect(page.locator('.draft-btn.saving')).toBeVisible()
  await expect(page.locator('.save-slow')).toHaveCount(0)
  await page.clock.fastForward(31000)
  const warning = page.locator('.save-slow')
  await expect(warning).toBeVisible()
  await expect(page.locator('.save-failed,.draft-btn.saved')).toHaveCount(0)
  await warning.getByRole('button', { name: 'Back up JSON' }).click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export JSON').click()
  const backup = JSON.parse(await readFile(await (await pending).path(), 'utf8'))
  expect(backup.tokens[1].deleted).toBe(true)
  await expect(warning).toBeVisible()
  await page.evaluate(() => (window as unknown as { releaseSave: () => void }).releaseSave())
  await saved(page)
  await expect(warning).toHaveCount(0)
  await page.reload()
  await expect(word(page, 1)).toHaveClass(/deleted/)
})
test('a first draft rejected by Chromium storage still has a restorable backup and retry', async ({
  page,
  context,
}) => {
  await page.goto('./')
  const client = await context.newCDPSession(page)
  const origin = new URL(page.url()).origin
  try {
    await client.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 })
    const details = await client.send('Storage.getUsageAndQuota', { origin })
    expect(details.overrideActive).toBe(true)
    await en(page).click()
    const inputs = dialog(page).locator('input[type=file]')
    await inputs.first().setInputFiles('public/voice/before.wav')
    await button(page, 'Project / JSON').click()
    await inputs.last().setInputFiles({
      name: 'clock.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(words)),
    })
    await button(page, 'Open project').click()
    await expect(page.locator('.draft-btn.error')).toBeVisible()
    await cut(page)
    await expect(page.locator('.save-failed')).toBeVisible()
    await button(page, 'Back up JSON').click()
    const download = page.waitForEvent('download')
    await button(page, 'Export JSON').click()
    const backup = JSON.parse(await readFile(await (await download).path(), 'utf8'))
    expect(backup.tokens[1].deleted).toBe(true)
    expect(backup.audio.sha256).toMatch(/^[0-9a-f]{64}$/)
    await client.send('Storage.overrideQuotaForOrigin', { origin })
    await button(page, 'Retry save').click()
    await saved(page)
    await page.reload()
    await expect(word(page, 1)).toHaveClass(/deleted/)
  } finally {
    await client.send('Storage.overrideQuotaForOrigin', { origin })
    await client.detach()
  }
})

test('a compact draft explicitly asks for the original, rejects a lookalike and preserves undo', async ({
  page,
}) => {
  await page.addInitScript(() => {
    for (const method of ['add', 'put'] as const) {
      const write = IDBObjectStore.prototype[method]
      IDBObjectStore.prototype[method] = function (...args: Parameters<typeof write>) {
        if (this.name === 'media') throw new DOMException('full', 'QuotaExceededError')
        return write.apply(this, args)
      }
    }
  })
  await open(page)
  await cut(page)
  await saved(page)
  await expect(page.locator('.draft-btn.saved')).toContainText('Edits saved')
  await expect(page.locator('.save-compact')).toContainText('original')
  await button(page, 'Back up JSON').click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export JSON').click()
  const backup = JSON.parse(await readFile(await (await pending).path(), 'utf8'))
  expect(backup.tokens[1].deleted).toBe(true)
  await page.reload()
  await expect(dialog(page)).toContainText('before.wav')
  const files = dialog(page).locator('input[type=file]')
  const copy = await readFile('public/voice/before.wav')
  copy[copy.length - 1] ^= 1
  await files.setInputFiles({ name: 'before.wav', mimeType: 'audio/wav', buffer: copy })
  await expect(dialog(page).getByRole('alert')).toContainText('does not match')
  await files.setInputFiles('public/voice/before.wav')
  await expect(dialog(page)).toHaveCount(0)
  await expect(word(page, 1)).toHaveClass(/deleted/)
  await expect(page.locator('.save-compact')).toBeVisible()
  await button(page, 'Undo').click()
  await expect(word(page, 1)).not.toHaveClass(/deleted/)
  await saved(page)
  await expect(page.locator('.draft-btn.saved')).toContainText('Edits saved')
})

test('an embedded project accepts a File handed off by the containing page', async ({ page }) => {
  await page.goto('./')
  await en(page).click()
  const fields = dialog(page).locator('input[type=file]')
  const sameWindow = await fields.first().evaluate(async (field: HTMLInputElement) => {
    const source = await (await fetch('voice/before.wav')).blob()
    const frame = document.body.appendChild(document.createElement('iframe'))
    const other = frame.contentWindow as Window & typeof globalThis
    const f = new other.File([source], 'handed-off.wav', { type: 'audio/wav' })
    const transfer = new DataTransfer()
    transfer.items.add(f)
    field.files = transfer.files
    const same = field.files[0] instanceof Blob
    field.dispatchEvent(new Event('change', { bubbles: true }))
    return same
  })
  expect(sameWindow).toBe(false)
  await button(page, 'Project / JSON').click()
  await fields.last().setInputFiles({
    name: 'embedded.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(words)),
  })
  await button(page, 'Open project').click()
  await expect(dialog(page)).toHaveCount(0, { timeout: 5000 })
  await saved(page)
  await expect(word(page, 0)).toContainText('公开介绍')
})

test('a running export guards navigation independently of an already saved draft', async ({ page }) => {
  await open(page)
  const leaving = () =>
    page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  expect(await leaving()).toBe(true)
  let resume!: () => void
  const blocked = new Promise<void>((resolve) => {
    resume = resolve
  })
  let waitingForEncoder = false
  await page.route('**/mp3-*.js', async (route) => {
    waitingForEncoder = true
    await blocked
    await route.continue()
  })
  const downloads: string[] = []
  page.on('download', (item) => downloads.push(item.suggestedFilename()))
  try {
    await button(page, 'Export').click()
    await dialog(page).getByRole('button', { name: /^MP3/ }).click()
    await button(page, 'Export MP3').click()
    await expect.poll(() => waitingForEncoder).toBe(true)
    await expect(dialog(page).getByRole('progressbar')).toBeVisible()
    expect(await leaving()).toBe(false)
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    await expect(dialog(page).getByRole('progressbar')).toBeVisible()
    await dialog(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(await leaving()).toBe(true)
  } finally {
    resume()
  }
  const wave = page.waitForEvent('download')
  await button(page, 'Export').click()
  await button(page, 'Export WAV').click()
  expect((await wave).suggestedFilename()).toBe('before-edited.wav')
  expect(downloads).toEqual(['before-edited.wav'])
  expect(await leaving()).toBe(true)
})

test('a returning tab detects a newer saved edit and can reopen that revision after confirmation', async ({
  page,
  context,
}) => {
  await open(page)
  const other = await context.newPage()
  await other.goto('./')
  await saved(other)
  await cut(other, 1)
  await saved(other)
  await page.bringToFront()
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await expect(page.locator('.save-failed')).toContainText('Another tab')
  await expect(word(page, 1)).not.toHaveClass(/deleted/)
  await cut(page, 2)
  await expect(page.locator('.save-failed')).toContainText('Another tab')
  await button(page, 'Drafts').click()
  await button(page, 'Switch without saving…').click()
  await button(page, 'Discard changes').click()
  await expect(dialog(page).locator('.draft-current')).toContainText('Newer version')
  await expect(dialog(page).getByRole('button', { name: /Delete draft/ })).toHaveCount(0)
  await dialog(page).locator('.draft-open').click()
  await expect(dialog(page)).toHaveCount(0)
  await saved(page)
  await expect(word(page, 1)).toHaveClass(/deleted/)
  await expect(word(page, 2)).not.toHaveClass(/deleted/)
  await expect(page.locator('.save-failed')).toHaveCount(0)
})

test('an open draft list can relink a newer edit saved by another tab', async ({ page, context }) => {
  await open(page)
  const other = await context.newPage()
  await open(other)
  await button(other, 'Drafts').click()
  const entries = dialog(other).locator('.draft-entry')
  await expect(entries).toHaveCount(2)
  const row = entries.filter({ hasNot: other.locator('.draft-current') })
  await expect(row).toHaveCount(1)
  const choose = row.locator('input[type=file]')
  await expect(choose).toHaveCount(0)
  await page.bringToFront()
  await cut(page, 1)
  await saved(page)
  await other.bringToFront()
  // Simulate a cache entry which still advertises its full size, but returns
  // one byte when the reader asks for its last 16 bytes.
  await other.evaluate(() => {
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = function () {
      return this.size === 16 ? Promise.resolve(Uint8Array.of(46).buffer) : read.call(this)
    }
  })
  await row.locator('.draft-open').click()
  await expect(row.locator('.draft-relink')).toContainText('before.wav')
  await expect(entries.locator('input[type=file]')).toHaveCount(1)
  await choose.setInputFiles('public/voice/before.wav')
  await expect(dialog(other)).toHaveCount(0)
  await expect(word(other, 1)).toHaveClass(/deleted/)
  await button(other, 'Undo').click()
  await expect(word(other, 1)).not.toHaveClass(/deleted/)
  await saved(other)
})

test('refocusing after a draft was deleted does not recreate it or claim the old tab is saved', async ({
  page,
  context,
}) => {
  await open(page)
  await cut(page, 1)
  await saved(page)
  const other = await context.newPage()
  await open(other)
  await button(other, 'Drafts').click()
  await expect(dialog(other).locator('.draft-entry')).toHaveCount(2)
  await dialog(other)
    .getByRole('button', { name: /^Delete draft / })
    .click()
  await button(other, 'Delete draft').click()
  await expect(dialog(other).locator('.draft-entry')).toHaveCount(1)
  await page.bringToFront()
  await page.evaluate(() => dispatchEvent(new Event('focus')))
  await expect(page.locator('.save-failed')).toContainText('Another tab')
  await expect(page.locator('.draft-btn.saved')).toHaveCount(0)
  await expect(word(page, 1)).toHaveClass(/deleted/)
  await button(page, 'Retry save').click()
  await expect(page.locator('.save-failed')).toContainText('Another tab')
  const copy = page.waitForEvent('download')
  await button(page, 'Back up JSON').click()
  await button(page, 'Export JSON').click()
  const snapshot = JSON.parse(await readFile(await (await copy).path(), 'utf8'))
  expect(snapshot.tokens[1].deleted).toBe(true)
  await other.reload()
  await saved(other)
  await button(other, 'Drafts').click()
  await expect(dialog(other).locator('.draft-entry')).toHaveCount(1)
})

test('search does not reselect a cut until explicit navigation', async ({ page }) => {
  await open(page)
  await button(page, 'Find text').click()
  await page.getByPlaceholder('Search the transcript').fill('内部备注')
  await button(page, 'Next match').click()
  await page.keyboard.press('Delete')
  await expect(word(page, 1)).toHaveClass(/deleted/)
  await page.keyboard.press('Delete')
  await expect(word(page, 1)).toHaveClass(/deleted/, { timeout: 2000 })
  // Even a single result can be explicitly selected again to restore it.
  await button(page, 'Next match').click()
  await page.keyboard.press('Delete')
  await expect(word(page, 1)).not.toHaveClass(/deleted/)
})

test('first generated chapters survive closing and expire on edits', async ({ page }) => {
  await open(page)
  const local = new URL(page.url()).origin
  let calls = 0
  await page.route('**/*', async (route) => {
    const req = route.request()
    if (new URL(req.url()).origin === local) return route.continue()
    if (req.method() !== 'POST' || new URL(req.url()).hostname !== 'generativelanguage.googleapis.com')
      return route.abort()
    calls++
    const text = JSON.stringify({ chapters: [{ start: 0, title: 'Opening remarks' }] })
    await route.fulfill({
      json: {
        id: '1',
        model: 'gemini-3.5-flash-lite',
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
      },
    })
  })
  const showNotes = async () => {
    await button(page, 'Export').click()
    await dialog(page)
      .getByRole('button', { name: /^Show notes/ })
      .click()
    await button(page, 'Show notes').click()
  }
  await showNotes()
  await page.getByLabel('Google AI Studio API Key', { exact: true }).fill('test-placeholder-never-sent')
  await button(page, 'Generate chapters').click()
  const chapters = page.getByLabel('Timestamped chapters')
  await expect(chapters).toHaveValue(/Opening remarks/)
  await chapters.fill('00:00 Edited opening')
  await button(page, 'Close').click()
  await showNotes()
  await expect(chapters).toHaveValue('00:00 Edited opening', { timeout: 2000 })
  await button(page, 'Close').click()
  await cut(page)
  await showNotes()
  await expect(button(page, 'Generate chapters')).toBeVisible()
  expect(calls).toBe(1)
})

for (const [action, expected] of [
  ['1.5×', 0.07],
  ['Original', 0.07],
  ['Forward 5 seconds', 5.07],
] as const) {
  test('live playback clock on ' + action, async ({ page }) => {
    await open(page)
    // Schedule real Web Audio nodes in the future. Change the clock inside
    // the click so no animation frame can publish the new time first.
    await page.evaluate(() => {
      Object.defineProperty(AudioContext.prototype, 'currentTime', { configurable: true, get: () => 500 })
      const start = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (...args) {
        start.apply(this, args)
        document.body.dataset.scheduled = 'yes'
      }
    })
    await button(page, 'Play').click()
    await expect(page.locator('body')).toHaveAttribute('data-scheduled', 'yes')
    const timeline = page.getByRole('slider', { name: 'Source timeline' })
    const position = async () => Number(await timeline.getAttribute('aria-valuenow'))
    await page.evaluate(() => {
      Object.defineProperty(AudioContext.prototype, 'currentTime', {
        configurable: true,
        get: () => 500.05,
      })
    })
    await expect.poll(position).toBeCloseTo(0.04, 4)
    if (action === '1.5×') await button(page, 'Playback speed').click()
    await button(page, action).evaluate((element: HTMLButtonElement) => {
      Object.defineProperty(AudioContext.prototype, 'currentTime', {
        configurable: true,
        get: () => 500.08,
      })
      element.click()
    })
    await expect.poll(position, { timeout: 2000 }).toBeCloseTo(expected, 4)
    await button(page, 'Pause').click()
    await expect.poll(position).toBeCloseTo(expected, 4)
  })
}

for (const zh of [false, true]) {
  test(`large MP4 save failures are private and retryable (${zh ? 'zh' : 'en'})`, async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'chrome', 'Desktop Chrome direct file saving')
    const { execFileSync } = await import('node:child_process')
    const movie = info.outputPath('long.mp4')
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=size=64x64:rate=1:duration=1700',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=8000:cl=mono:d=1700',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      movie,
    ])
    await page.addInitScript((zh) => {
      localStorage.setItem('wordcut:language', zh ? 'zh' : 'en')
      Object.defineProperty(window, 'showSaveFilePicker', {
        value: async () => {
          const { stage, reason } = document.body.dataset
          const error = new DOMException('PRIVATE-FOLDER-DETAILS', reason)
          if (stage === 'open') throw error
          return {
            name: 'target.mp4',
            async createWritable() {
              if (stage === 'create') throw error
              return new WritableStream({
                write() {
                  if (stage === 'write') throw error
                },
                close() {
                  if (stage === 'close') throw error
                  document.body.dataset.committed = 'yes'
                },
              })
            },
          }
        },
      })
    }, zh)
    await page.goto('./')
    await button(page, zh ? '导入' : 'Import').click()
    const inputs = dialog(page).locator('input[type=file]')
    await inputs.first().setInputFiles(movie)
    await button(page, zh ? '项目 / JSON' : 'Project / JSON').click()
    const script = [
      { text: 'cut', start: 0, end: 1 },
      { text: 'keep', start: 1, end: 1700 },
    ]
    await inputs.last().setInputFiles({
      name: 'long.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(script)),
    })
    await button(page, zh ? '打开项目' : 'Open project').click()
    await expect(dialog(page)).toHaveCount(0)
    await cut(page, 0)
    await button(page, zh ? '导出' : 'Export').click()
    const posts: string[] = []
    page.on('request', (req) => {
      if (req.method() === 'POST') posts.push(req.url())
    })
    const retry = button(page, zh ? '导出 MP4' : 'Export MP4')
    const error = dialog(page).locator('.error')
    for (const stage of ['open', 'create']) {
      for (const reason of ['QuotaExceededError', 'NotAllowedError', 'UnknownError', 'AbortError']) {
        await page.evaluate((data) => Object.assign(document.body.dataset, data), { stage, reason })
        await retry.click()
        await expect(retry).toBeEnabled()
        if (reason === 'AbortError') await expect(error).toHaveCount(0)
        else {
          await expect(error).not.toContainText('PRIVATE-FOLDER-DETAILS')
          await expect(error).toContainText(
            stage === 'open' ? (zh ? /选择/ : /select/i) : zh ? /创建/ : /creat/i,
          )
          if (reason === 'QuotaExceededError') await expect(error).toContainText(zh ? /空间不足/ : /space/i)
          if (reason === 'NotAllowedError') await expect(error).toContainText(zh ? /权限/ : /permission/i)
        }
        await expect(page.locator('.token.deleted[data-idx="0"]')).toHaveCount(1)
      }
    }

    // Let the real encoder reach the destination, then fail a write or the final commit.
    const stage = zh ? 'close' : 'write'
    await page.evaluate(
      (stage) => Object.assign(document.body.dataset, { stage, reason: 'QuotaExceededError' }),
      stage,
    )
    await retry.click()
    await expect(error).toContainText(zh ? /提交.*空间不足/ : /write.*space/i, { timeout: 90000 })
    await expect(error).not.toContainText('PRIVATE-FOLDER-DETAILS')
    await expect(retry).toBeEnabled()
    await expect(page.locator('.token.deleted[data-idx="0"]')).toHaveCount(1)
    expect(await page.evaluate(() => document.body.dataset.committed)).toBeUndefined()
    const success = page.getByText(zh ? /已生成导出文件/ : /Export ready/)
    await expect(success).toHaveCount(0)
    await page.evaluate(() => {
      document.body.dataset.stage = 'retry'
    })
    const movement = await dialog(page).evaluateHandle((panel) => {
      const positions = new Map<string, number>()
      const observer = new MutationObserver(() => {
        const row = panel.querySelector('.dialog-footer progress + .actions')
        const cancel = row?.querySelector('button')
        const label = row?.querySelector('.primary')?.textContent
        if (cancel && label && cancel.isConnected) positions.set(label, cancel.getBoundingClientRect().x)
      })
      observer.observe(panel, { childList: true, characterData: true, subtree: true })
      return { positions, observer }
    })
    await retry.click()
    await expect(dialog(page)).toHaveCount(0, { timeout: 90000 })
    const left = await movement.evaluate(({ positions, observer }) => {
      observer.disconnect()
      return [...positions.values()]
    })
    expect(left.length).toBeGreaterThan(1)
    expect(Math.max(...left) - Math.min(...left)).toBeLessThan(1)
    expect(await page.evaluate(() => document.body.dataset.committed)).toBe('yes')
    await expect(page.locator('.token.deleted[data-idx="0"]')).toHaveCount(1)
    expect(posts).toEqual([])
  })
}

for (const action of ['discard', 'backup', 'cancel']) {
  for (const next of ['Drafts', 'Import']) {
    test(`unsaved edits still guard ${next} after ${action} and leaving import`, async ({ page }) => {
      await open(page)
      await quota(page)
      await cut(page)
      const warning = page.locator('.save-failed')
      await expect(warning).toBeVisible()
      const guard = page.getByRole('dialog', { name: 'Unsaved changes' })
      const downloads: string[] = []
      page.on('download', (download) => downloads.push(download.suggestedFilename()))
      await en(page).click()
      await expect(guard).toBeVisible()
      if (action === 'cancel') {
        await guard.getByRole('button', { name: 'Cancel switch' }).click()
      } else {
        if (action === 'discard') {
          await guard.getByRole('button', { name: 'Switch without saving…' }).click()
          await guard.getByRole('button', { name: 'Discard changes' }).click()
        } else {
          await guard.getByRole('button', { name: 'Back up JSON' }).click()
          const pending = page.waitForEvent('download')
          await button(page, 'Export JSON').click()
          const data = await readFile(await (await pending).path())
          expect(JSON.parse(data.toString()).tokens[1].deleted).toBe(true)
        }
        await expect(page.getByRole('dialog', { name: 'Import media' })).toBeVisible()
        await page.keyboard.press('Escape')
      }
      await expect(dialog(page)).toHaveCount(0)
      await expect(warning).toBeVisible()
      await expect(word(page, 1)).toHaveClass(/deleted/)
      await button(page, next).click()
      await expect(guard).toBeVisible()
      await guard.getByRole('button', { name: 'Cancel switch' }).click()
      await expect(dialog(page)).toHaveCount(0)
      await expect(word(page, 1)).toHaveClass(/deleted/)
      expect(downloads).toHaveLength(action === 'backup' ? 1 : 0)
    })
  }
}
