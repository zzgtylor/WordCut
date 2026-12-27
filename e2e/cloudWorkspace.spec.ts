import { test, expect } from '@playwright/test'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { button } from './studioHelpers'
import { cloudGateway, type Bindings } from '../cloud/worker'

test.skip(process.env.WORDCUT_CLOUD !== '1', 'Isolated cloud build only')

test('a local launcher submits a private form once with no access code in navigation URLs', async ({
  page,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'wordcut-test-'))
  const launcher = join(dir, 'launcher.html')
  const origin = 'https://workspace.invalid'
  const code = 'example-only-'.repeat(3)
  let submissions = 0
  try {
    await writeFile(
      launcher,
      '<!doctype html><meta name="referrer" content="no-referrer"><form method="post" action="' +
        origin +
        '/api/cloud/connect"><input type="hidden" name="code" value="' +
        code +
        '"><button>Connect</button></form>',
    )
    await page.route(origin + '/**', async (route) => {
      const q = route.request()
      const headers = await q.allHeaders()
      expect(q.url()).not.toContain(code)
      if (q.url() === origin + '/') {
        await route.fulfill({ body: '<main>Connected</main>', contentType: 'text/html' })
        return
      }
      if (q.url() !== origin + '/api/cloud/connect') return route.abort()
      submissions++
      const response = await cloudGateway(
        new Request(q.url(), { method: q.method(), headers, body: q.postData() }),
        { WORDCUT_ACCESS: code },
      )
      expect(response.status).toBe(303)
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: '',
      })
    })
    await page.goto(pathToFileURL(launcher).href)
    await button(page, 'Connect').click()
    await expect(page.locator('main')).toHaveText('Connected')
    expect(page.url()).toBe(origin + '/')
    const cookie = (await page.context().cookies(origin)).find((x) => x.name === '__Host-wc_session')
    expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Strict' })
    expect(cookie?.value).not.toContain(code)
    expect(submissions).toBe(1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('explicit cloud transcription, encrypted handoff and deletion preserve the active edit', async ({
  page,
  browser,
  baseURL,
}, info) => {
  const store = new Map<string, ArrayBuffer>()
  const requests: string[] = []
  const env: Bindings = {
    WORDCUT_ACCESS: 'only-used-for-this-ui-test-'.repeat(2),
    DRAFTS: {
      async put(key, value, opts) {
        expect(Math.abs(opts.expiration - Date.now() / 1000 - 86400)).toBeLessThan(60)
        store.set(key, value)
      },
      async get(key) {
        return store.get(key) ?? null
      },
      async delete(key) {
        store.delete(key)
      },
    },
  }
  const origin = new URL(baseURL!).origin
  const unlock = await cloudGateway(
    new Request(origin + '/api/cloud/unlock', {
      method: 'POST',
      headers: { Origin: origin, Authorization: 'Bearer ' + env.WORDCUT_ACCESS },
    }),
    env,
  )
  const cookie = unlock.headers.get('set-cookie')!.split(';')[0]
  const connect = async (tab: typeof page, owner: boolean) => {
    await tab.route('**/api/cloud/**', async (route) => {
      const q = route.request()
      if (q.url().endsWith('/quota'))
        return route.fulfill({ json: { state: 'available', remaining: 420, reserve: 125 } })
      if (q.url().endsWith('/session'))
        return route.fulfill({ status: owner ? 200 : 401, json: { ok: owner, ready: owner, drafts: true } })
      expect(q.url()).toBe(origin + '/api/cloud/drafts')
      const headers = new Headers(q.headers())
      if (owner) headers.set('cookie', cookie)
      requests.push(q.method())
      const response = await cloudGateway(
        new Request(q.url(), { method: q.method(), headers, body: q.postDataBuffer() }),
        env,
      )
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      })
    })
  }
  const publicAudio = await readFile('public/voice/before.wav')
  const tasks: string[] = []
  await connect(page, true)
  await page.routeWebSocket('**/api/cloud/run', (socket) => {
    const chunks: Buffer[] = []
    let file = Buffer.alloc(0)
    let task = ''
    let offset = 0
    const emit = (x: object) => socket.send(JSON.stringify(x))
    socket.onMessage((msg) => {
      if (typeof msg !== 'string') {
        chunks.push(msg)
        emit({ kind: 'ack' })
      } else if (msg.startsWith('{')) {
        const req = JSON.parse(msg)
        task = req.task
        tasks.push(task)
        expect(msg).not.toContain('before.wav')
        emit({ kind: 'ready' })
      } else if (msg === 'finish') {
        emit({ kind: 'processing' })
        const bytes = Buffer.concat(chunks)
        if (task === 'transcribe') {
          expect(bytes.equals(publicAudio)).toBe(true)
          emit({
            kind: 'transcript',
            transcript: {
              hash: createHash('sha256').update(bytes).digest('hex'),
              duration: 9.9,
              words: [
                { text: 'Opening', speaker: 'Reader', start: 0.5, end: 1.2 },
                { text: 'chapter', speaker: 'Reader', start: 1.2, end: 2 },
              ],
            },
          })
        } else {
          const text = bytes.subarray(0, -publicAudio.length).toString()
          expect(JSON.parse(text).version).toBe(5)
          expect(text).not.toContain('Opening')
          expect(text).not.toContain('Reader')
          file = bytes.subarray(-publicAudio.length)
          expect(file.equals(publicAudio)).toBe(true)
          emit({ kind: 'output', size: file.length })
        }
      } else if (msg === 'read') {
        const part = file.subarray(offset, offset + 256 * 1024)
        socket.send(part)
        offset += part.length
        if (offset === file.length) emit({ kind: 'done' })
      }
    })
  })
  await page.goto('./')
  await expect(page.locator('.rail-cloud.active')).toBeVisible()
  await button(page, 'Import').click()
  await page.locator('.cloud-job input[type=file]').setInputFiles('public/voice/before.wav')
  expect(tasks).toEqual([])
  await button(page, 'Upload & transcribe').click()
  await expect(page.locator('.words').first()).toContainText('Opening')
  await page.keyboard.press('m')
  await page.getByLabel('Chapter name').fill('Keep this introduction')
  await button(page, 'Save chapter').click()
  await button(page, 'Encrypted drafts').click()
  expect(requests).toEqual([])
  await expect(button(page, 'Encrypt & save to cloud')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('encrypted-save.png'), animations: 'disabled' })
  await button(page, 'Encrypt & save to cloud').click()
  const codeField = page.getByLabel('Recovery code', { exact: true })
  await expect(codeField).toBeVisible()
  const code = await codeField.inputValue()
  expect(code.startsWith('WC1.')).toBe(true)
  expect(requests).toEqual(['POST', 'PUT'])
  expect(store.size).toBe(1)
  for (const body of store.values()) {
    const content = Buffer.from(body)
    expect(content.includes('Keep this introduction')).toBe(false)
    expect(content.includes(publicAudio.subarray(0, 200))).toBe(false)
  }
  const other = await browser.newPage({ locale: 'en-US', baseURL, viewport: { width: 1366, height: 768 } })
  try {
    await connect(other, false)
    await other.goto('./')
    await button(other, 'Encrypted drafts').click()
    await other.getByLabel('Recovery code', { exact: true }).fill(code)
    await button(other, 'Decrypt project').click()
    await button(other, 'Open project').click()
    await expect(other.locator('.words').first()).toContainText('Opening')
    await button(other, 'Chapters').click()
    await expect(other.getByRole('dialog')).toContainText('Keep this introduction')
    expect(requests).toEqual(['POST', 'PUT', 'GET'])
    expect(
      await other.evaluate(
        (c) => JSON.stringify([localStorage, sessionStorage, location.href]).includes(c),
        code,
      ),
    ).toBe(false)
  } finally {
    await other.close()
  }
  await button(page, 'Delete cloud copy').click()
  expect(store.size).toBe(1)
  await button(page, 'Confirm deletion').click()
  await expect(page.getByRole('dialog')).toContainText('Deletion accepted')
  expect(store.size).toBe(0)
  await page.keyboard.press('Escape')
  await button(page, 'Export').click()
  expect(tasks).toEqual(['transcribe'])
  const pending = page.waitForEvent('download')
  await button(page, 'Upload & render').click()
  const output = await readFile(await (await pending).path())
  expect(output.equals(publicAudio)).toBe(true)
  expect(tasks).toEqual(['transcribe', 'render'])
})
