// Opt-in desktop benchmark. Run after npm run build. Never reads user-supplied media.
import { strict as assert } from 'node:assert'
import { execFile as callback } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, open, readFile, rm, stat, statfs } from 'node:fs/promises'
import { tmpdir, totalmem, freemem, platform, release } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { chromium } from '@playwright/test'
import { preview } from 'vite'
const exec = promisify(callback)
const mib = (n) => Math.round(n / 1048576)
const now = () => Math.round(performance.now())
const demo = JSON.parse(await readFile('src/demo-en.json', 'utf8'))
const args = process.argv.slice(2)
const ephemeral = args.includes('--ephemeral')
const draftsOnly = args.includes('--drafts-only')
const dense = args.includes('--dense')
const cases = args.filter((arg) => !['--ephemeral', '--drafts-only', '--dense'].includes(arg))
if (!cases.length) cases.push('1:wav', '1:mp3', '3:wav', '3:mp3', '8:wav', '8:mp3')
for (const id of cases) assert.match(id, /^(1|3|8):(wav|mp3)$/)
const executablePath = process.env.WORDCUT_CHROME

async function fixture(path, seconds, codec) {
  // Last 30 seconds contain the bundled speech, including the final word "cat."
  await exec('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-filter_complex_threads',
    '1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=220:sample_rate=24000:duration=' + (seconds - 30),
    '-i',
    'public/demo-en.mp3',
    '-filter_complex',
    '[1:a]aresample=24000,aformat=channel_layouts=mono,apad,atrim=duration=30[s];[0:a][s]concat=n=2:v=0:a=1',
    '-threads',
    '1',
    ...(codec === 'wav' ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-b:a', '48k']),
    path,
  ])
  const info = JSON.parse(
    (await exec('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path])).stdout,
  ).streams[0]
  assert.equal(+info.sample_rate, 24000)
  assert.equal(info.channels, 1)
  assert.ok(Math.abs(+info.duration - seconds) < 0.1)
  // A dense transcript stresses the virtualized editor and IndexedDB.
  // The labels over the tone are synthetic. Only the final 30 s contain speech.
  const labels = dense
    ? Array.from({ length: (seconds - 30) * 3 }, (_, i) => ({
        start: i / 3,
        end: i / 3 + 0.25,
        speaker: Math.floor(i / 30) % 2 ? 'A' : 'B',
        text: '标记' + i + (i % 15 === 14 ? '。' : ''),
      }))
    : [{ text: 'Tone.', speaker: 'Test', start: 0, end: 1 }]
  return [
    ...labels,
    ...demo.map(({ start, end, ...rest }) => ({
      ...rest,
      start: seconds - 30 + start,
      end: seconds - 30 + end,
    })),
  ]
}

function compareTail(samples, ref) {
  // Compare the final spoken word against the source. Search ±100 ms for encoder delay.
  const mono = samples,
    span = 24000
  let best = -1
  for (let offset = -2400; offset <= 2400; offset += 2) {
    let cross = 0,
      left = 0,
      right = 0
    for (let i = span - 9000; i < span - 2600; i += 6) {
      const a = ref.readInt16LE(i * 2),
        b = mono[i + offset]
      cross += a * b
      left += a * a
      right += b * b
    }
    if (left && right) best = Math.max(best, cross / Math.sqrt(left * right))
  }
  return +best.toFixed(4)
}

// A temporary context can reject a large OPFS commit even when its quota
// estimate looks generous. Check every ordinary download, in timeline order.
async function downloadSections(page, button) {
  const menu = page.locator('.wav-section select')
  const sections = (await menu.locator('option').count()) - 1
  assert.ok(sections > 0)
  const targetSize = () =>
    page.evaluate(async () => (await (await window.showSaveFilePicker()).getFile()).size)
  assert.equal(await targetSize(), 0, 'a failed commit left a partial file')
  const hash = createHash('sha256')
  let size = 0,
    frames = 0,
    tail
  for (let i = 1; i <= sections; i++) {
    if (i > 1) await button('Export').click()
    await menu.selectOption(String(i))
    const wait = page.waitForEvent('download')
    await button('Export WAV').click()
    const item = await wait
    assert.ok(
      item
        .suggestedFilename()
        .endsWith(
          '-part-' + String(i).padStart(String(sections).length, '0') + '-of-' + sections + '-edited.wav',
        ),
    )
    const file = await open(await item.path(), 'r')
    try {
      const bytes = (await file.stat()).size
      const h = Buffer.alloc(44)
      await file.read(h, 0, 44, 0)
      assert.equal(h.toString('ascii', 0, 4), 'RIFF')
      assert.equal(h.readUInt32LE(4), bytes - 8)
      assert.equal(h.readUInt32LE(40), bytes - 44)
      assert.equal(h.readUInt16LE(22), 1)
      assert.equal(h.readUInt32LE(24), 24000)
      assert.equal(h.readUInt16LE(34), 16)
      assert.ok(bytes > 44 && bytes <= 128e6 + 44)
      size += bytes
      frames += (bytes - 44) / 2
      if (i === sections) {
        const last = Buffer.alloc(48000)
        assert.equal((await file.read(last, 0, 48000, bytes - 48000)).bytesRead, 48000)
        tail = Array.from(new Int16Array(last.buffer, last.byteOffset, 24000))
      }
      for await (const chunk of file.createReadStream({ start: 44, autoClose: false })) hash.update(chunk)
    } finally {
      await file.close()
      await item.delete()
    }
    console.error('WAV section', i, 'of', sections, 'verified')
  }
  assert.equal(await targetSize(), 0)
  const originMiB = await page.evaluate(async () =>
    Math.round((await navigator.storage.estimate()).usage / 1048576),
  )
  return {
    size,
    rate: 24000,
    channels: 1,
    frames,
    tail,
    originMiB,
    sections,
    pcmSha256: hash.digest('hex'),
  }
}

async function verifyCancellation(page, render, button) {
  const save = await page.evaluateHandle(() => {
    const pick = window.showSaveFilePicker
    const gate = Promise.withResolvers()
    const state = { paused: false, resume: gate.resolve, outcome: '' }
    window.showSaveFilePicker = async () => {
      window.showSaveFilePicker = pick
      const file = await pick()
      return {
        name: file.name,
        async createWritable() {
          const disk = await file.createWritable()
          return new WritableStream({
            async write(bytes) {
              await disk.write(bytes)
              if (document.querySelector('.export-panel progress')?.value > 0) {
                state.paused = true
                await gate.promise
              }
            },
            async abort(reason) {
              state.outcome = await disk.abort(reason).then(
                () => reason?.name ?? 'unknown',
                () => 'abort failed',
              )
            },
            async close() {
              await disk.close()
              state.outcome = 'committed'
            },
          })
        },
      }
    }
    return state
  })
  try {
    await render()
    await page.waitForFunction((s) => s.paused || s.outcome, save)
    assert.equal(await save.evaluate((s) => s.paused), true, 'WAV finished before cancellation')
    await button('Cancel').click()
  } finally {
    await save.evaluate((s) => s.resume())
  }
  await page.waitForFunction((s) => s.outcome, save, { timeout: 30000 })
  assert.equal(await save.evaluate((s) => s.outcome), 'AbortError')
  await save.dispose()
  await page.locator('.export-panel').waitFor({ state: 'hidden' })
}

async function run(id, url, dir) {
  const [hours, codec] = id.split(':')
  const duration = Number(hours) * 3600
  const media = join(dir, 'tone.' + codec)
  const disk = await statfs(dir)
  const result = {
    id,
    session: ephemeral ? 'ephemeral' : 'persistent',
    os: platform() + ' ' + release(),
    ramMiB: mib(totalmem()),
    freeMiB: mib(freemem()),
    diskMiB: mib(disk.bavail * disk.bsize),
    rssMiB: 0,
    heapMiB: 0,
  }
  assert.ok(result.diskMiB > mib(duration * 48000) * 4 + 1024, 'Insufficient working space')
  const words = await fixture(media, duration, codec)
  result.timedWords = words.length
  result.sourceBytes = (await stat(media)).size
  const display = { locale: 'en-US', viewport: { width: 1366, height: 768 } }
  const options = {
    executablePath,
    channel: executablePath ? undefined : 'chrome',
    args: ['--disable-webgpu', '--enable-precise-memory-info'],
  }
  const opened = ephemeral ? await chromium.launch(options) : null
  const context = opened
    ? await opened.newContext(display)
    : await chromium.launchPersistentContext(join(dir, 'profile'), { ...display, ...options })
  const errors = []
  let interval, diagnosticPage
  try {
    const browser = context.browser()
    result.browser = browser.version()
    const page = context.pages()[0] ?? (await context.newPage())
    diagnosticPage = page
    page.setDefaultTimeout(180000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('crash', () => errors.push('renderer crash'))
    page.on('request', (r) => {
      if (/^https?:/.test(r.url()) && !r.url().startsWith(url)) errors.push('nonlocal request')
    })
    const cdp = await browser.newBrowserCDPSession(),
      main = await context.newCDPSession(page)
    let sampling = false
    async function sample() {
      if (sampling) return
      sampling = true
      try {
        const { usedSize } = await main.send('Runtime.getHeapUsage')
        result.heapMiB = Math.max(result.heapMiB, mib(usedSize))
        if (platform() !== 'win32') {
          const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
          const pids = processInfo.filter((p) => p.type === 'renderer').map((p) => p.id)
          if (pids.length) {
            const list = await exec('ps', ['-o', 'rss=', '-p', pids.join(',')])
            const rss = list.stdout
              .trim()
              .split(/\s+/)
              .reduce((n, v) => n + Number(v), 0)
            result.rssMiB = Math.max(result.rssMiB, mib(rss * 1024))
          }
        }
      } catch {
        /* renderer replacement on reload */
      } finally {
        sampling = false
      }
    }
    interval = setInterval(sample, 1000)
    const button = (name) => page.getByRole('button', { name, exact: true })
    // Keep the actual browser's file writer and abort/commit semantics. Only replace
    // the interactive native chooser, pointing it at a fresh private sandbox.
    await page.addInitScript(() => {
      window.showSaveFilePicker = async () =>
        (await navigator.storage.getDirectory()).getFileHandle('audio.wav', { create: true })
    })
    await page.goto(url)
    result.quotaMiB = await page.evaluate(async () =>
      Math.round((await navigator.storage.estimate()).quota / 1048576),
    )
    await button('Import').click()
    await button('Project / JSON').click()
    const inputs = page.locator('.import-dialog input[type=file]')
    await inputs.first().setInputFiles(media)
    await inputs.last().setInputFiles({
      name: 'speech.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(words)),
    })
    const mark = now()
    await button('Open project').click()
    await page.locator('.import-dialog').waitFor({ state: 'hidden', timeout: 600000 })
    const slider = page.getByRole('slider', { name: 'Source timeline' })
    await slider.waitFor()
    const max = Number(await slider.getAttribute('aria-valuemax'))
    result.duration = max
    assert.ok(Math.abs(max - duration) < 0.1)
    await page.waitForFunction(function waveformBarsVisible() {
      const minWaveformEdges = 4
      const canvas = document.querySelector('.wave canvas')
      if (!canvas || canvas.height < 30) return false
      const y = Math.round((canvas.height + 27) / 2) - 4
      const data = canvas.getContext('2d').getImageData(0, y, canvas.width, 1).data
      const pixels = new Uint32Array(data.buffer)
      let edges = 0
      for (let i = 1; i < pixels.length; i++)
        if (pixels[i] !== pixels[i - 1] && ++edges >= minWaveformEdges) return true
      return false
    })
    result.waveMs = now() - mark
    console.error(id, 'waveform', result.waveMs, 'ms')
    const bounds = await slider.boundingBox()
    result.seekMs = []
    for (const point of [0.1, 0.5, 0.99]) {
      const start = now()
      await slider.click({ position: { x: point * bounds.width, y: bounds.height / 2 } })
      const clock = Number(await slider.getAttribute('aria-valuenow'))
      assert.ok(
        Math.abs(clock / max - point) <= 2 / bounds.width,
        'seek at ' + point + ' landed at ' + clock,
      )
      await button('Play').click()
      await page.waitForFunction(
        (start) => Number(document.querySelector('.wave').getAttribute('aria-valuenow')) > start + 0.2,
        clock,
      )
      await button('Pause').click()
      result.seekMs.push(now() - start)
    }
    const showEnd = async () => {
      if (!dense) return
      await page.waitForFunction(() => {
        const scroller = document.querySelector('.page')
        if (!scroller) return false
        scroller.scrollTop = scroller.scrollHeight
        return Array.from(scroller.querySelectorAll('.words .token')).some(
          (token) => token.textContent.trim() === 'cat.',
        )
      })
    }
    await showEnd()
    const last = button('cat.')
    await last.click()
    await page.keyboard.press('Backspace')
    await page.locator('.token.deleted').filter({ hasText: 'cat.' }).waitFor()
    const saved = async () => {
      await page.locator('.draft-btn.saved,.draft-btn.error').waitFor({ timeout: 600000 })
      if (await page.locator('.draft-btn.error').isVisible())
        throw Error(await page.locator('.draft-btn').getAttribute('title'))
    }
    console.error(id, 'seek + cut', result.seekMs)
    await saved()
    result.savedMs = now() - mark
    result.relink = await page.locator('.save-compact').isVisible()
    if (result.relink) {
      await button('Back up JSON').click()
      const pending = page.waitForEvent('download')
      await button('Export JSON').click()
      const file = await (await pending).path()
      const project = JSON.parse(await readFile(file, 'utf8'))
      assert.ok(project.tokens.some((t) => t.text === 'cat.' && t.deleted))
      result.backupBytes = (await stat(file)).size
    }
    console.error(id, 'saved', result.relink ? 'edits only' : 'including original', result.savedMs)
    const reload = now()
    await page.reload()
    if (result.relink) {
      await page.locator('.draft-list input[type=file]').setInputFiles(media)
      await page.locator('.save-compact').waitFor()
    }
    await showEnd()
    await page.locator('.token.deleted').filter({ hasText: 'cat.' }).waitFor({ timeout: 600000 })
    result.reloadMs = now() - reload
    await button('Undo').click()
    await page.locator('.token:not(.deleted)').filter({ hasText: 'cat.' }).waitFor()
    await saved()
    result.draftMiB = await page.evaluate(async () =>
      Math.round((await navigator.storage.estimate()).usage / 1048576),
    )
    console.error(id, 'reload + undo OK', result.reloadMs)
    if (draftsOnly) {
      await sample()
      assert.deepEqual(errors, [])
      console.log(JSON.stringify(result))
      return
    }
    const render = async () => {
      await button('Export').click()
      await button('Export WAV').click()
    }
    await verifyCancellation(page, render, button)
    result.afterAbortBytes = await page.evaluate(
      async () => (await (await window.showSaveFilePicker()).getFile()).size,
    )
    assert.equal(result.afterAbortBytes, 0, 'cancel committed a partial WAV')
    const retry = now()
    await render()
    await page.waitForFunction(
      () =>
        !document.querySelector('.export-panel') ||
        document.querySelector('.export-panel [role=alert]')?.innerText,
      undefined,
      { timeout: 2700000 },
    )
    let output
    if (await page.locator('.export-panel').isVisible()) {
      const alert = await page.locator('.export-panel [role=alert]').innerText()
      if (!ephemeral || !alert.includes('Storage limit reached')) throw Error(alert)
      output = await downloadSections(page, button)
      result.sections = output.sections
      result.pcmSha256 = output.pcmSha256
      result.singleFile = 'quota exceeded'
    } else {
      result.singleFile = 'saved'
      output = await page.evaluate(async () => {
        const file = await (await window.showSaveFilePicker()).getFile()
        const h = new DataView(await file.slice(0, 44).arrayBuffer())
        if (
          h.getUint32(0) !== 0x52494646 ||
          h.getUint32(4, true) !== file.size - 8 ||
          h.getUint32(40, true) !== file.size - 44
        )
          throw Error('invalid RIFF size')
        const channels = h.getUint16(22, true),
          rate = h.getUint32(24, true)
        return {
          size: file.size,
          rate,
          channels,
          frames: (file.size - 44) / 2 / channels,
          tail: Array.from(new Int16Array(await file.slice(-48000).arrayBuffer())),
          originMiB: Math.round((await navigator.storage.estimate()).usage / 1048576),
        }
      })
    }
    result.renderMs = now() - retry
    const { size, rate, channels, frames, tail, originMiB } = output
    assert.equal(rate, 24000)
    assert.equal(channels, 1)
    assert.equal(frames, Math.round(max * rate))
    const { stdout } = await exec(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        'public/demo-en.mp3',
        '-ss',
        '29',
        '-ar',
        '24000',
        '-ac',
        '1',
        '-f',
        's16le',
        'pipe:1',
      ],
      { encoding: 'buffer' },
    )
    Object.assign(result, {
      outputBytes: size,
      originMiB,
      outputSeconds: frames / rate,
      finalWordCorrelation: compareTail(tail, stdout),
    })
    assert.ok(result.finalWordCorrelation > 0.8, 'final cue missing')
    assert.deepEqual(errors, [])
    await sample()
    assert.ok(result.heapMiB > 0)
    console.log(JSON.stringify(result))
  } catch (error) {
    const status = await diagnosticPage
      ?.evaluate(async () => {
        const { usage, quota } = await navigator.storage.estimate()
        const draft = document.querySelector('.draft-btn')
        return {
          usage,
          quota,
          label: draft?.textContent,
          state: draft?.className,
          title: draft?.title,
          progress: document.querySelector('.export-panel progress')?.value,
        }
      })
      .catch(() => undefined)
    console.error({ result, errors, status })
    throw error
  } finally {
    clearInterval(interval)
    await context.close()
    await opened?.close()
  }
}

const server = await preview({
  base: '/WordCut/',
  preview: { host: '127.0.0.1', port: 4297, strictPort: true },
  logLevel: 'error',
})
try {
  for (const id of cases) {
    const dir = await mkdtemp(join(tmpdir(), 'wordcut-long-'))
    try {
      await run(id, 'http://127.0.0.1:4297/WordCut/', dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
} finally {
  await server.close()
}
