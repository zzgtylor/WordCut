import { get } from 'node:http'
import { createServer } from 'node:https'
import { execFileSync } from 'node:child_process'
import { readDraft } from '../src/cloudDraft'
import { unpackProject } from '../src/projectPackage'
import { test, expect, type Page } from '@playwright/test'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listen } from './plainHost'
import { button, silence } from './studioHelpers'
import { cloudGateway, type Bindings } from '../cloud/worker'

test.skip(process.env.WORDCUT_CLOUD !== '1', 'Isolated cloud build only')

test('a local launcher submits a private form once with no access code in navigation URLs', async ({
  browser,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'wordcut-test-'))
  const launcher = join(dir, 'launcher.html')
  const code = 'example-only-'.repeat(3)
  const key = join(dir, 'test.key'),
    cert = join(dir, 'test.crt')
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  let server: ReturnType<typeof createServer> | undefined
  const received: { mode?: string; origin?: string; status: number }[] = []
  const navigations: string[] = []
  try {
    // Playwright request interception happens before the browser attaches
    // Fetch Metadata. Inspect only an actual loopback HTTPS request.
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-sha256',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-pkeyopt',
        'ec_param_enc:named_curve',
        '-nodes',
        '-subj',
        '/CN=localhost',
        '-keyout',
        key,
        '-out',
        cert,
        '-days',
        '1',
      ],
      { stdio: 'ignore' },
    )
    let origin = ''
    server = createServer({ key: await readFile(key), cert: await readFile(cert) }, async (req, res) => {
      try {
        navigations.push(req.url!)
        if (req.url === '/') {
          res.writeHead(200, { 'Content-Type': 'text/html' })
          res.end('<main>Connected</main>')
          return
        }
        if (!['/api/cloud/connect', '/api/cloud/session'].includes(req.url!)) {
          res.writeHead(404).end()
          return
        }
        const chunks: Buffer[] = []
        for await (const bytes of req) chunks.push(bytes)
        const headers = new Headers()
        for (let i = 0; i < req.rawHeaders.length; i += 2)
          headers.append(req.rawHeaders[i], req.rawHeaders[i + 1])
        const response = await cloudGateway(
          new Request(origin + req.url!, {
            method: req.method,
            headers,
            body: chunks.length ? Buffer.concat(chunks) : undefined,
          }),
          { WORDCUT_ACCESS: code },
        )
        received.push({
          mode: headers.get('sec-fetch-mode') ?? undefined,
          origin: headers.get('origin') ?? undefined,
          status: response.status,
        })
        res.writeHead(response.status, Object.fromEntries(response.headers))
        res.end(await response.text())
      } catch {
        res.writeHead(500).end()
      }
    })
    await new Promise<void>((ok, fail) => server!.once('error', fail).listen(0, '127.0.0.1', ok))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('no test port')
    origin = 'https://127.0.0.1:' + address.port
    await writeFile(
      launcher,
      '<!doctype html><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; form-action ' +
        origin +
        '"><form method="post" action="' +
        origin +
        '/api/cloud/connect"><input type="hidden" name="code" value="' +
        code +
        '"><button>Connect</button></form>',
    )
    await page.goto(pathToFileURL(launcher).href)
    await button(page, 'Connect').click()
    await expect.poll(() => received.length).toBe(1)
    expect(received[0]).toEqual({ origin: 'null', mode: 'navigate', status: 303 })
    await expect(page.locator('main')).toHaveText('Connected')
    expect(page.url()).toBe(origin + '/')
    const cookie = (await page.context().cookies(origin)).find((x) => x.name === '__Host-wc_session')
    expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Strict' })
    expect(cookie?.value).not.toContain(code)
    expect(await page.evaluate(async () => (await fetch('/api/cloud/session')).status)).toBe(200)
    expect(navigations.join(' ')).not.toContain(code)
    expect(navigations.filter((x) => x === '/api/cloud/connect')).toHaveLength(1)
  } finally {
    await page.close()
    server?.closeAllConnections()
    server?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

async function memoryDrafts(baseURL: string) {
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
  const connect = async (tab: Page, owner: boolean) => {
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
      const bytes = q.postDataBuffer()
      const response = await cloudGateway(
        new Request(q.url(), { method: q.method(), headers, body: bytes ? new Uint8Array(bytes) : null }),
        env,
      )
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      })
    })
  }
  return { connect, requests, store }
}

async function expectConnection(page: Page, phone: boolean) {
  const active = page.locator('.rail-cloud.active')
  if (phone) {
    await expect(active).toBeAttached()
    await expect(active).toBeHidden()
    await expect(page.locator('button[aria-label=Commands]:visible')).toHaveCount(1)
  } else await expect(active).toBeVisible()
}

async function openAction(page: Page, name: string, phone: boolean) {
  if (phone) await button(page, 'Commands').click()
  await button(page, name).click()
}

for (const include of [false, true]) {
  test('cloud draft named versions opt-in ' + include, async ({ page, browser, baseURL }, info) => {
    const phone = info.project.name === 'phone'
    const { connect, store, requests } = await memoryDrafts(baseURL!)
    await connect(page, true)
    await page.goto('./')
    await expectConnection(page, phone)
    await openAction(page, 'Saved versions', phone)
    await page.getByLabel('Version name').fill('NamedPrivate')
    await button(page, 'Save version').click()
    const word = '.token[data-idx="1"]'
    await page.locator(word).click()
    await page.keyboard.press('Backspace')
    await expect(page.locator(word + '.deleted')).toBeVisible()
    await openAction(page, 'Encrypted drafts', phone)
    const checkbox = page.getByRole('checkbox', { name: 'Also include portable named versions' })
    await expect(checkbox).not.toBeChecked()
    if (include) await checkbox.check()
    await button(page, 'Encrypt & save to cloud').click()
    const code = await page.getByLabel('Recovery code', { exact: true }).inputValue()
    const zip = await readDraft(
      code,
      new AbortController().signal,
      () => {},
      async () => new Response([...store.values()][0]),
    )
    const files = await unpackProject(zip)
    expect(files.length).toBe(2)
    const doc = JSON.parse(await files.find((f) => f.name.endsWith('.json'))!.text())
    expect(doc.versions?.map((v: { name: string }) => v.name) ?? []).toEqual(
      include ? ['NamedPrivate'] : [],
    )
    expect(doc.tokens[1].deleted).toBe(true)
    expect(doc.history).toBeUndefined()
    const other = await browser.newPage({ locale: 'en-US', baseURL, viewport: { width: 1366, height: 768 } })
    try {
      await connect(other, false)
      await other.goto('./')
      await other.evaluate(() => {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
          if (this.name === 'edits') throw new DOMException('No space', 'QuotaExceededError')
          return put.apply(this, args)
        }
      })
      await other.locator('.token[data-idx="2"]').click()
      await other.keyboard.press('Backspace')
      await button(other, 'Encrypted drafts').click()
      await other.getByLabel('Recovery code', { exact: true }).fill(code)
      await button(other, 'Decrypt project').click()
      await button(other, 'Cancel switch').click()
      expect(requests).toEqual(['POST', 'PUT'])
      await button(other, 'Encrypted drafts').click()
      await button(other, 'Decrypt project').click()
      await button(other, 'Switch without saving…').click()
      expect(requests).toEqual(['POST', 'PUT'])
      await button(other, 'Discard changes').click()
      await button(other, 'Open project').click()
      await expect(other.locator(word + '.deleted')).toBeVisible()
      await expect(other.locator('.import-dialog')).toBeHidden()
      // WebKit can decode extra samples at the end of the demo MP3.
      const tail = other.getByRole('dialog', { name: 'Transcription may be incomplete' })
      if (await tail.isVisible()) {
        await expect(tail).toContainText('locked against cuts')
        await expect(tail.getByRole('button', { name: 'Go to tail' })).toBeVisible()
        await tail.getByRole('button', { name: 'Got it' }).click()
      }
      await expect(other.getByRole('dialog')).toHaveCount(0)
      await expect(other.locator(word + '.deleted')).toBeVisible()
      await button(other, 'Saved versions').click()
      await expect(other.getByLabel('Version name')).toBeVisible()
      const restore = button(other, 'Restore NamedPrivate')
      await expect(restore).toHaveCount(include ? 1 : 0)
      if (include) {
        await restore.click()
        await expect(other.locator(word)).not.toHaveClass(/deleted/)
      }
      expect(requests).toEqual(['POST', 'PUT', 'GET'])
    } finally {
      await other.close()
    }
  })
}

test('explicit cloud transcription, encrypted handoff and deletion preserve the active edit', async ({
  page,
  browser,
  baseURL,
}, info) => {
  const { connect, requests, store } = await memoryDrafts(baseURL!)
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
              overview: Buffer.from(new Float32Array(1980).fill(0.25).buffer).toString('base64'),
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
  const phone = info.project.name === 'phone'
  await expect(page.locator('.rail-cloud.active')).toBeAttached()
  await button(page, 'Import').click()
  await page.locator('.cloud-job input[type=file]').setInputFiles('public/voice/before.wav')
  expect(tasks).toEqual([])
  await button(page, 'Upload & transcribe').click()
  await expect(page.locator('.words').first()).toContainText('Opening')
  if (phone) {
    await button(page, 'Commands').click()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Chapters/ })
      .click()
  } else await page.keyboard.press('m')
  await page.getByLabel('Chapter name').fill('Keep this introduction')
  await button(page, 'Save chapter').click()
  if (phone) await button(page, 'Commands').click()
  await button(page, 'Encrypted drafts').click()
  expect(requests).toEqual([])
  await expect(button(page, 'Encrypt & save to cloud')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('encrypted-save.png'), animations: 'disabled' })
  await button(page, 'Encrypt & save to cloud').click()
  const codeField = page.getByLabel('Recovery code', { exact: true })
  await expect(codeField).toBeVisible()
  const code = await codeField.inputValue()
  expect(code.startsWith('WC1.')).toBe(true)
  if (phone) await button(page, 'Close').click()
  else await page.keyboard.press('Escape')
  await expect(button(page, 'I have saved the code')).toBeVisible()
  await expect(codeField).toHaveValue(code)
  await button(page, 'Keep open').click()
  await expect(button(page, 'I have saved the code')).toHaveCount(0)
  const codeDownload = page.waitForEvent('download')
  await button(page, 'Save code').click()
  const savedCode = await readFile(await (await codeDownload).path())
  expect(savedCode.toString('utf8').trim()).toBe(code)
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
    const recoveredCode = other.getByLabel('Recovery code', { exact: true })
    const input = other.locator('input[type=file][accept*=".txt"]')
    await input.setInputFiles({ name: 'wrong.txt', mimeType: 'text/plain', buffer: Buffer.from('oops') })
    await expect(other.getByRole('alert')).toContainText('recovery file')
    await expect(recoveredCode).toHaveValue('')
    await input.setInputFiles({ name: 'WordCut-recovery.txt', mimeType: 'text/plain', buffer: savedCode })
    await expect(recoveredCode).toHaveValue(code)
    expect(requests).toEqual(['POST', 'PUT'])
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
  // A repeated activation must never authorize deleting the only cloud copy.
  const remove = button(page, 'Delete cloud copy')
  const cancel = button(page, 'Cancel')
  await remove.focus()
  await page.keyboard.press('Enter')
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(remove).toBeVisible()
  await remove.dblclick()
  if (await cancel.isVisible()) await cancel.click()
  await expect(remove).toBeVisible()
  await expect(codeField).toHaveValue(code)
  expect(requests).toEqual(['POST', 'PUT', 'GET'])
  expect(store.size).toBe(1)
  await remove.click()
  await expect(cancel).toBeFocused()
  const erase = button(page, 'Confirm deletion')
  await expect(erase).toBeVisible()
  const cancelBounds = await cancel.boundingBox()
  const eraseBounds = await erase.boundingBox()
  expect(cancelBounds!.x + cancelBounds!.width).toBeLessThan(eraseBounds!.x)
  await erase.click()
  await expect(page.getByRole('dialog')).toContainText('Deletion accepted')
  expect(requests).toEqual(['POST', 'PUT', 'GET', 'DELETE'])
  expect(store.size).toBe(0)
  if (phone) await button(page, 'Close').click()
  else await page.keyboard.press('Escape')
  await button(page, 'Export').click()
  expect(tasks).toEqual(['transcribe'])
  const pending = page.waitForEvent('download')
  await button(page, 'Upload & render').click()
  const output = await readFile(await (await pending).path())
  expect(output.equals(publicAudio)).toBe(true)
  expect(tasks).toEqual(['transcribe', 'render'])
})

test('a known long source offers audio-only windows before consent and switches back on replacement', async ({
  page,
}) => {
  const jobs: string[] = []
  await page.route('**/api/cloud/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/session')) return route.fulfill({ json: { ok: true, ready: true, drafts: true } })
    if (path.endsWith('/quota'))
      return route.fulfill({ json: { state: 'available', remaining: 300, reserve: 125 } })
    jobs.push(path)
    return route.abort()
  })
  await page.routeWebSocket('**/api/cloud/run', (socket) => {
    jobs.push('render')
    void socket.close()
  })
  await page.goto('./')
  await expect(page.locator('.rail-cloud.active')).toBeAttached()
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const picker = dialog.locator('input[type=file]')
  const upload = button(page, 'Upload & transcribe')
  await picker.setInputFiles({ name: 'speech.wav', mimeType: 'audio/wav', buffer: silence(301) })
  await expect(dialog).toContainText('audio only')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(dialog).toContainText('05:01')
  await expect(upload).toBeEnabled()
  await picker.setInputFiles({ name: 'speech.wav', mimeType: 'audio/wav', buffer: silence(300) })
  await expect(dialog).not.toContainText('audio only')
  await expect(upload).toBeEnabled()
  await expect(dialog).toContainText('05:00')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await picker.setInputFiles('public/voice/before.wav')
  await expect(upload).toBeEnabled()
  await expect(dialog).toContainText('00:09')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  expect(jobs).toEqual([])
})

test('cloud workspaces start focused, remember the edits panel and keep mobile tools available', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone'
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  let calls = 0
  await page.route('**/api/cloud/**', (route) => {
    calls++
    expect(route.request().url()).toMatch(/\/session$/)
    return route.fulfill({ json: { ok: true, ready: true, drafts: true } })
  })
  await page.goto('./')
  await expectConnection(page, phone)
  await expect(page.locator('aside')).toBeHidden()
  const tools = button(page, 'Quick edits')
  await expect(tools).toHaveAttribute('aria-expanded', 'false')
  if (phone) await button(page, 'Commands').click()
  await expect(button(page, 'Edit in Word')).toBeVisible()
  if (phone) await button(page, 'Close').click()
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: info.outputPath('focused.png'), animations: 'disabled' })
  await tools.click()
  await expect(tools).toHaveAttribute('aria-expanded', 'true')
  await expect(button(page, 'AI Rough Cut')).toBeVisible()
  await page.reload()
  await expectConnection(page, phone)
  if (phone) {
    // A fresh mobile session starts with the drawer closed.
    await expect(tools).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('aside')).toBeHidden()
  } else {
    await expect(button(page, 'AI Rough Cut')).toBeVisible()
    await tools.click()
    await expect(page.locator('aside')).toBeHidden()
    await page.setViewportSize({ width: 390, height: 844 })
  }
  await expect(tools).toHaveAttribute('aria-expanded', 'false')
  await expect(tools).toHaveAttribute('aria-controls', 'quick-edits')
  await tools.click()
  await expect(tools).toHaveAttribute('aria-expanded', 'true')
  await expect(button(page, 'AI Rough Cut')).toBeVisible()
  await button(page, 'Close tools').click({ position: { x: 4, y: 40 } })
  await expect(tools).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('aside')).toBeHidden()
  await button(page, 'Commands').click()
  await expect(button(page, 'Encrypted drafts')).toBeVisible()
  await button(page, 'Encrypted drafts').click()
  await expect(button(page, 'Encrypt & save to cloud')).toBeVisible()
  await page.screenshot({ path: info.outputPath('vault-phone.png'), animations: 'disabled' })
  expect(calls).toBe(2)
  expect(errors).toEqual([])
})

test('a delayed anonymous session cannot replace a new connection or grant missing storage', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone'
  let connected = false
  let release!: () => void
  const old = new Promise<void>((ok) => {
    release = ok
  })
  let stale = 0
  await page.route('**/api/cloud/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/session') && !connected) {
      stale++
      await old
      return route.fulfill({ status: 401, json: {} })
    }
    if (path.endsWith('/unlock')) connected = true
    if (path.endsWith('/quota'))
      return route.fulfill({ json: { remaining: 456, state: 'available', reserve: 125 } })
    return route.fulfill({ json: { ok: true, ready: true, drafts: false } })
  })
  await page.goto('./')
  await expect.poll(() => stale).toBeGreaterThan(0)
  await expect(page.locator('aside#quick-edits')).toBeHidden()
  await openAction(page, 'Cloud processing', phone)
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Access code').fill('test-'.repeat(9))
  await button(page, 'Connect').click()
  await expect(dialog).toContainText('456')
  const response = page.waitForResponse((r) => r.status() === 401 && r.url().endsWith('/session'))
  release()
  await (await response).finished()
  if (phone) await button(page, 'Close').click()
  else await page.keyboard.press('Escape')
  await openAction(page, 'Encrypted drafts', phone)
  await expect(button(page, 'Encrypt & save to cloud')).toHaveCount(0)
  await expect(button(page, 'Decrypt project')).toBeVisible()
  await expectConnection(page, phone)
})

test('the workspace offers an explicit anonymous feedback link without sending a report or a referral', async ({
  page,
}) => {
  const external: string[] = []
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.hostname === 'wordcut-studio-an7.pages.dev' || url.pathname.startsWith('/api/'))
      external.push(url.hostname + url.pathname)
  })
  await page.goto('feedback.html?demo=filename.wav#chapter')
  const link = page.locator('#alternate')
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('href', 'https://wordcut-studio-an7.pages.dev/feedback')
  await expect(link).toHaveAttribute('rel', /noreferrer/)
  await expect(page.locator('#submit')).toBeHidden()
  expect(external).toEqual([])
})

for (const useDevice of [true, false])
  test(
    'an immediate import respects the pending session and ' +
      (useDevice ? 'a device override' : 'a late cloud connection'),
    async ({ page }, info) => {
      const phone = info.project.name === 'phone'
      let release!: () => void
      const connected = new Promise<void>((ok) => {
        release = ok
      })
      const traffic: string[] = []
      await page.route('**/api/cloud/**', async (route) => {
        const path = new URL(route.request().url()).pathname
        traffic.push(path)
        if (path.endsWith('/session')) {
          await connected
          return route.fulfill({ json: { ok: true, ready: true, drafts: true } })
        }
        return route.fulfill({ json: { remaining: 440, reserve: 125, state: 'available' } })
      })
      await page.goto('./')
      if (phone) await openAction(page, 'Import media or a project', true)
      else await button(page, 'Import').click()
      const check = page.getByRole('dialog')
      await expect(check).toContainText('Checking your cloud connection')
      await expect(check.locator('input[type=file]')).toHaveCount(0)
      if (useDevice) {
        await button(page, 'Use this device').click()
        await expect(page.locator('.import-dialog')).toBeVisible()
      }
      release()
      await expectConnection(page, phone)
      if (useDevice) await expect(page.locator('.import-dialog')).toBeVisible()
      else {
        await expect(button(page, 'Upload & transcribe')).toBeDisabled()
        await expect(check).toContainText('440')
      }
      expect(traffic.every((p) => p.endsWith('/session') || p.endsWith('/quota'))).toBe(true)
    },
  )

for (const action of ['discard', 'backup']) {
  test('failed decrypt cannot approve a staged draft after ' + action, async ({ page, browser, baseURL }, info) => {
    const { connect, requests } = await memoryDrafts(baseURL!)
    await connect(page, true)
    await page.goto('./')
    await expectConnection(page, info.project.name === 'phone')
    await openAction(page, 'Encrypted drafts', info.project.name === 'phone')
    await button(page, 'Encrypt & save to cloud').click()
    const code = await page.getByLabel('Recovery code', { exact: true }).inputValue()
    const other = await browser.newPage({ locale: 'en-US', baseURL, viewport: { width: 1366, height: 768 } })
    try {
      await connect(other, false)
      await other.goto('./')
      await other.evaluate(() => {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
          if (this.name === 'edits') throw new DOMException('No space', 'QuotaExceededError')
          return put.apply(this, args)
        }
      })
      const word = other.locator('.token[data-idx="2"]')
      await word.click()
      await other.keyboard.press('Backspace')
      await expect(other.locator('.save-failed')).toBeVisible()
      const guard = other.getByRole('dialog', { name: 'Unsaved changes' })
      async function discard() {
        await guard.getByRole('button', { name: 'Switch without saving…' }).click()
        await guard.getByRole('button', { name: 'Discard changes' }).click()
      }
      async function decrypt(value: string) {
        await button(other, 'Encrypted drafts').click()
        await other.getByLabel('Recovery code', { exact: true }).fill(value)
        await button(other, 'Decrypt project').click()
        await expect(guard).toBeVisible()
      }
      await decrypt(code)
      await discard()
      await expect(button(other, 'Open project')).toBeVisible()
      await other.keyboard.press('Escape')
      await expect(other.getByRole('dialog')).toHaveCount(0)
      await expect(other.locator('.save-failed')).toBeVisible()
      await expect(word).toHaveClass(/deleted/)
      await decrypt('THIS-IS-INVALID-FOR-TEST')
      if (action === 'discard') await discard()
      else {
        await guard.getByRole('button', { name: 'Back up JSON' }).click()
        const download = other.waitForEvent('download')
        await button(other, 'Export JSON').click()
        expect(JSON.parse(await readFile(await (await download).path(), 'utf8')).tokens[2].deleted).toBe(true)
      }
      await expect(other.locator('.wc-error[role=alert]')).toContainText('Wrong code')
      await button(other, 'Continue with decrypted draft').click()
      await expect(guard).toBeVisible()
      await expect(word).toHaveClass(/deleted/)
      await discard()
      await expect(button(other, 'Open project')).toBeVisible()
      expect(requests).toEqual(['POST', 'PUT', 'GET'])
    } finally {
      await other.close()
    }
  })
}

test('a long import retries only the failed speech window and reaches the final minute', async ({
  page,
  baseURL,
}) => {
  // WebKit's route.request().postDataBuffer() is null for Blob uploads.
  // Receive the native request over loopback, including the retried window.
  const jobs: string[] = []
  const waves: Buffer[] = []
  const preview = new URL(baseURL!)
  const host = await listen(async (req, res) => {
    const path = req.url!
    if (!path.startsWith('/api/cloud/')) {
      const asset = new URL(preview)
      asset.pathname = path.split('?')[0]
      get(asset, (upstream) => {
        res.writeHead(upstream.statusCode!, upstream.headers)
        upstream.pipe(res)
      }).on('error', () => res.writeHead(502).end())
      return
    }
    const reply = (value: object, status = 200) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    if (path === '/api/cloud/session')
      return reply({ ok: true, ready: true, drafts: true, longRender: true })
    if (path === '/api/cloud/quota') return reply({ state: 'budget', remaining: 0, reserve: 125 })
    jobs.push(path)
    if (
      path !== '/api/cloud/speech' ||
      req.method !== 'POST' ||
      req.headers['content-type'] !== 'audio/wav' ||
      req.headers['x-wordcut-language'] !== 'en'
    )
      return reply({}, 400)
    const parts: Buffer[] = []
    for await (const chunk of req) parts.push(chunk)
    waves.push(Buffer.concat(parts))
    if (waves.length === 2) return reply({}, 429)
    return reply({ segments: [{ words: [{ start: 4, end: 5, word: 'passage' + waves.length }] }] })
  })
  try {
    await page.routeWebSocket('**/api/cloud/run', (s) => {
      jobs.push('browser')
      void s.close()
    })
    await page.goto(new URL(preview.pathname, host.url).href)
    await expect(page.locator('.rail-cloud.active')).toBeAttached()
    await button(page, 'Import').click()
    const dialog = page.getByRole('dialog')
    await dialog
      .locator('input[type=file]')
      .setInputFiles({ name: 'voice.wav', mimeType: 'audio/wav', buffer: silence(301) })
    await expect(dialog).toContainText('audio only')
    await dialog.getByLabel('Spoken language').selectOption('en')
    expect(jobs).toEqual([])
    await button(page, 'Upload & transcribe').click()
    await expect(dialog.getByRole('alert')).toContainText('allowance')
    await button(page, 'Upload & transcribe').click()
    await expect(page.locator('.words').first()).toContainText('passage1', { timeout: 60000 })
    await expect(page.locator('.words').last()).toContainText('passage16')
    expect(jobs).toEqual(Array(16).fill('/api/cloud/speech'))
    expect(waves.map((w) => w.length)).toEqual([704044, ...Array(14).fill(768044), 736044])
    for (const data of waves) {
      expect(data.subarray(0, 4).toString()).toBe('RIFF')
      expect(data.readUInt16LE(22)).toBe(1)
      expect(data.readUInt32LE(24)).toBe(16000)
      expect(data.readUInt16LE(34)).toBe(16)
      expect(data.readUInt32LE(40)).toBe(data.length - 44)
      expect(data.length).toBeLessThanOrEqual(960044)
    }
  } finally {
    await host.close()
  }
})

test('a video over 64 MiB uses native browser requests only after explicit Railway consent', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chrome', 'Chrome covers the disk-backed long-video download')
  const dir = await mkdtemp(join(tmpdir(), 'wc-long-'))
  const path = join(dir, 'restricted-name.mp4')
  const fixture = await readFile('public/examples/before.mp4')
  const padding = 64 * 1024 ** 2
  const box = Buffer.alloc(8)
  box.writeUInt32BE(padding)
  box.write('free', 4)
  const bytes = fixture.length + padding
  const actions: string[] = []
  let speech = 0,
    offset = 0
  try {
    await writeFile(path, Buffer.concat([fixture, box]))
    await (await import('node:fs/promises')).truncate(path, bytes)
    await page.addInitScript(() =>
      Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }),
    )
    await page.route('**/api/cloud/**', async (r) => {
      const q = r.request()
      const name = new URL(q.url()).pathname.split('/').at(-1)
      if (name === 'session') return r.fulfill({ json: { ok: true, ready: true, longRender: true } })
      if (name === 'quota') return r.fulfill({ json: { state: 'budget', remaining: 0, reserve: 125 } })
      if (name === 'speech') {
        speech++
        return r.fulfill({
          json: {
            segments: [
              {
                words: [
                  { word: 'Confidential', start: 0.5, end: 1.4 },
                  { word: 'testing', start: 1.45, end: 1.8 },
                ],
              },
            ],
          },
        })
      }
      expect(name).toBe('movie')
      const action = q.headers()['x-wordcut-action']
      actions.push(action)
      if (action === 'create') {
        const raw = q.postDataBuffer()!.toString()
        expect(raw).not.toContain('Confidential')
        expect(raw).not.toContain('restricted-name')
        expect(JSON.parse(raw).bytes).toBe(bytes)
      } else if (action === 'push') {
        expect(Number(q.headers()['x-wordcut-offset'])).toBe(offset)
        offset = Math.min(bytes, offset + 4 * 1024 ** 2)
      } else if (action === 'finish') {
        expect(offset).toBe(bytes)
        return r.fulfill({
          json: {
            phase: 'ready',
            offset,
            size: fixture.length,
            sha256: createHash('sha256').update(fixture).digest('hex'),
          },
        })
      } else if (action === 'read')
        return r.fulfill({ contentType: 'application/octet-stream', body: fixture })
      else if (action === 'cancel') return r.fulfill({ json: { ok: true } })
      return r.fulfill({ json: { phase: 'uploading', offset } })
    })
    await page.goto('./')
    await expect(page.locator('.rail-cloud.active')).toBeAttached()
    await button(page, 'Import').click()
    await page.locator('.cloud-job input[type=file]').setInputFiles(path)
    await expect(page.getByRole('dialog')).toContainText('audio only')
    expect(speech).toBe(0)
    await button(page, 'Upload & transcribe').click()
    await expect(page.locator('.words').first()).toContainText('Confidential', { timeout: 60000 })
    expect(speech).toBe(1)
    await button(page, 'Export').click()
    await expect(page.getByText(/via Cloudflare to Railway/)).toBeVisible()
    const start = button(page, 'Upload to Railway & export')
    await expect(start).toBeEnabled()
    expect(actions).toEqual([])
    await start.click()
    await expect.poll(() => actions[0], { timeout: 10000 }).toBe('create')
    await expect.poll(() => actions.at(-1), { timeout: 60000 }).toBe('cancel')
    await expect(page.locator('.cloud-job')).toHaveCount(0)
    expect(actions.filter((a) => a === 'push')).toHaveLength(17)
    expect(actions.slice(-3)).toEqual(['finish', 'read', 'cancel'])
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
})

test('short screens keep the upload scope with the action before any job starts', async ({ page }) => {
  const sent: string[] = []
  await page.route('**/api/cloud/**', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET') sent.push(path)
    return route.fulfill({
      json: path.endsWith('/session')
        ? { ok: true, ready: true, drafts: true, longRender: true }
        : { state: 'available', reserve: 100, remaining: 500 },
    })
  })
  await page.setViewportSize({ width: 390, height: 568 })
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/cloud/session')),
    page.goto('./'),
  ])
  for (const [action, label, scope] of [
    ['Import', 'Upload & transcribe', /original.*Cloudflare/i],
    ['Export', 'Upload & render', /including cut material.*Cloudflare/i],
  ] as const) {
    await page.getByRole('button', { name: action, exact: true }).click()
    const primary = page.getByRole('button', { name: label, exact: true })
    await expect(primary).toHaveAccessibleDescription(scope, { timeout: 3500 })
    await expect(primary).toBeInViewport({ ratio: 0.98 })
    await expect(page.locator('.dialog-footer .transfer-scope')).toBeInViewport({ ratio: 0.98 })
    await page.keyboard.press('Escape')
  }
  expect(sent).toEqual([])
})
