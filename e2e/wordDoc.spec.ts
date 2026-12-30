import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { button, jsonFile, openMovie, pixels, timed, silence, exportMovie, ensureQuickEdits } from './studioHelpers'
import { packWord, wordParts, docxType } from '../src/wordZip'
import { mainNS, makeSheet, writeWord } from '../src/wordFile'
import { tokenize } from '../src/edl'
import { fromTrack } from '../src/sequence'
import { recordUnexpectedRequests } from './browserRequests'

const words = (page: Page) => page.locator('.words .token:not(.silence):not(.deleted)')
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Edit in Word' })
const open = (page: Page) => button(page, 'Edit in Word').click()
async function download(page: Page, name: string) {
  const event = page.waitForEvent('download')
  await button(page, name).click()
  const d = await event
  if (name.includes('docx')) expect(d.suggestedFilename()).toMatch(/\.docx$/)
  return readFile(await d.path())
}
async function importEdited(page: Page, file: Buffer) {
  await dialog(page)
    .locator('input[type=file]')
    .setInputFiles({ name: 'review.docx', mimeType: docxType, buffer: file })
}
async function change(file: Buffer, transform: (xml: string) => string, comments?: string) {
  const parts = []
  for (let at = 0; file.readUInt32LE(at) === 0x04034b50;) {
    const size = file.readUInt32LE(at + 18)
    const length = file.readUInt16LE(at + 26)
    const path = file.subarray(at + 30, at + 30 + length).toString()
    const begin = at + 30 + length + file.readUInt16LE(at + 28)
    const xml = file.subarray(begin, begin + size).toString()
    parts.push({ path, content: path === 'word/document.xml' ? transform(xml) : xml })
    at = begin + size
  }
  if (comments) parts.push({ path: 'word/comments.xml', content: comments })
  return Buffer.from(await (await packWord(parts)).arrayBuffer())
}
async function moveAndCut(file: Buffer) {
  return change(file, (xml) => {
    const rows = Array.from(xml.matchAll(/<w:p>.*?<\/w:p>/gs), (m) => m[0]).filter((s) =>
      s.includes('[WC-'),
    )
    expect(rows).toHaveLength(3)
    return xml.replace(rows.join(''), rows[2] + rows[0].replace('Taipei', 'Tokyo'))
  })
}
async function start(page: Page) {
  await page.goto('./')
  await button(page, 'Import').click()
  const input = page.locator('.import-dialog input[type=file]')
  const wav = silence(6)
  for (let i = 0; i < 6 * 8000; i++) {
    const hz = [250, 500, 750][Math.floor(i / 16000)]
    wav.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * i * hz) / 8000)), 44 + 2 * i)
  }
  await input.first().setInputFiles({ name: 'three.wav', mimeType: 'audio/wav', buffer: wav })
  await button(page, 'Project / JSON').click()
  await input.last().setInputFiles(jsonFile(timed(2)))
  await button(page, 'Open project').click()
  await expect(words(page)).toHaveCount(3)
}
for (const [lang, stem, frames] of [
  ['en', 'demo-en', 720000],
  ['zh', 'demo', 1742966],
] as const) {
  test(
    'the ' + lang + ' demo accepts a Word document made with the original sample clock',
    async ({ page }) => {
      const duration = frames / 24000
      const tokens = tokenize(JSON.parse(await readFile('src/' + stem + '.json', 'utf8')), duration)
      const hash = createHash('sha256')
        .update(await readFile('public/' + stem + '.mp3'))
        .digest('hex')
      const sheet = await makeSheet(fromTrack(tokens, duration), [hash])
      const original = await writeWord(sheet, lang)
      await page.addInitScript((lang) => localStorage.setItem('wordcut:language', lang), lang)
      await page.goto('./')
      await button(page, lang === 'zh' ? '用 Word 剪辑' : 'Edit in Word').click()
      const file = await download(page, lang === 'zh' ? '下载 .docx' : 'Download .docx')
      const exported = await wordParts(new Blob([new Uint8Array(file)]))
      expect(exported.document.includes(sheet.key)).toBe(true)
      const dialog = page.locator('.word-dialog')
      await dialog.locator('input[type=file]').setInputFiles({
        name: 'original.docx',
        mimeType: docxType,
        buffer: Buffer.from(await original.arrayBuffer()),
      })
      await expect(dialog).toContainText(
        lang === 'zh' ? '音视频和字幕没有变化' : 'No media or caption changes',
      )
    },
  )
}

test('Word document moves and cuts real audio, checks stale versions and survives undo, redo and draft recovery', async ({
  page,
}, info) => {
  const outside: string[] = []
  page.on('request', recordUnexpectedRequests(info.project.use.baseURL, outside))
  await start(page)
  await open(page)
  const file = await download(page, 'Download .docx')
  const read = await wordParts(new Blob([new Uint8Array(file)]))
  expect(read.document).toContain('Hello from Taipei!')
  expect(read.document).not.toContain('three.wav')
  await importEdited(page, file)
  await expect(dialog(page)).toContainText('No media or caption changes')
  await expect(button(page, 'Apply edits')).toBeDisabled()
  const edited = await moveAndCut(file)
  await importEdited(page, edited)
  await expect(button(page, 'Apply edits')).toBeEnabled()
  await expect(dialog(page)).toContainText('00:06.0')
  await expect(dialog(page)).toContainText('00:04.0')
  await expect(words(page).first()).toHaveText('Hello from Taipei!')
  await expect(dialog(page)).toContainText('Tokyo')
  await page.screenshot({ path: info.outputPath('word-review.png') })
  expect(await dialog(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2)
  await button(page, 'Play edit').click()
  await expect(button(page, 'Stop preview')).toBeVisible()
  await button(page, 'Stop preview').click()
  await button(page, 'Apply edits').click()
  await expect(words(page)).toHaveText(['A better opening.', 'Hello from Tokyo!'])
  await open(page)
  await importEdited(page, edited)
  await expect(dialog(page).getByRole('alert')).toContainText('does not match')
  await expect(button(page, 'Apply edits')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click()
  await button(page, 'Undo').click()
  await expect(words(page)).toHaveText(timed().map((t) => t.text))
  await button(page, 'Redo').click()
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(words(page)).toHaveText(['A better opening.', 'Hello from Tokyo!'])
  await button(page, 'Export').click()
  const wav = await download(page, 'Export WAV')
  const rate = wav.readUInt32LE(24)
  const step = wav.readUInt16LE(32)
  expect(wav.length - 44).toBe(4 * rate * step)
  const count = (time: number) => {
    let n = 0
    for (let i = time * rate; i < (time + 0.5) * rate; i++) {
      const j = 44 + i * step
      if (wav.readInt16LE(j) < 0 && wav.readInt16LE(j + step) >= 0) n++
    }
    return n
  }
  expect(Math.abs(count(1) - 375)).toBeLessThan(3)
  expect(Math.abs(count(3) - 125)).toBeLessThan(3)
  expect(outside).toEqual([])
})
test('Word document tracks deletions, timed notes and offline highlight export without touching the main edit', async ({
  page,
  context,
}) => {
  await start(page)
  await button(page, 'Export').click()
  await button(page, 'Word (.docx)').click()
  const file = await download(page, 'Download .docx')
  // The reviewer may return the document while the editor has no connection.
  // This is the first WAV export in this browser context.
  await context.setOffline(true)
  const edited = await change(
    file,
    (xml) =>
      xml
        .replace(
          '<w:t xml:space="preserve">Listen to this part.</w:t>',
          '<w:t/></w:r><w:del w:id="13"><w:r><w:delText>Listen to this part.</w:delText></w:r></w:del><w:r><w:t/>',
        )
        .replace(
          '<w:t xml:space="preserve">A better opening.</w:t>',
          '<w:t/></w:r><w:commentRangeStart w:id="1"/><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>A better opening.</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:t/>',
        ),
    '<w:comments xmlns:w="' +
      mainNS +
      '"><w:comment w:id="1"><w:p><w:r><w:t>Use for teaser</w:t></w:r></w:p></w:comment></w:comments>',
  )
  await importEdited(page, edited)
  await expect(dialog(page)).toContainText('Use for teaser')
  const notes = (await download(page, 'Save notes')).toString()
  expect(notes).toContain('00:02.0')
  expect(notes).toContain('Use for teaser')
  await button(page, 'Export highlights').click()
  const wav = await download(page, 'Export WAV')
  expect((wav.length - 44) / wav.readUInt32LE(28)).toBeCloseTo(2, 2)
  await expect(words(page)).toHaveCount(3)
})
test('Word document rejects foreign and damaged uploads and supports cancelling review', async ({
  page,
}) => {
  await start(page)
  await button(page, 'Import').click()
  await button(page, 'Edited Word document').click()
  const file = await download(page, 'Download .docx')
  await importEdited(page, await moveAndCut(file))
  await expect(button(page, 'Apply edits')).toBeEnabled()
  await importEdited(page, Buffer.from('damaged'))
  await expect(dialog(page).getByRole('alert')).toBeVisible()
  await expect(button(page, 'Apply edits')).toHaveCount(0)
  await importEdited(page, await change(file, (xml) => xml.replace('WC-003', 'WC-001')))
  await expect(dialog(page).getByRole('alert')).toContainText('does not match')
  await importEdited(page, await moveAndCut(file))
  await expect(button(page, 'Apply edits')).toBeEnabled()
  await button(page, 'Cancel').click()
  await expect(words(page)).toHaveText(timed().map((t) => t.text))
})
test('Word document edits the actual MP4 picture and timeline', async ({ page }, info) => {
  test.skip(info.project.name !== 'chrome', 'H.264 on Chrome')
  await openMovie(page)
  await open(page)
  const file = await download(page, 'Download .docx')
  await importEdited(page, await moveAndCut(file))
  await button(page, 'Apply edits').click()
  await expect(words(page)).toHaveText(['A better opening.', 'Hello from Tokyo!'])
  await words(page).first().click()
  await expect
    .poll(() => page.locator('.workspace video').evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeCloseTo(20, 1)
  await button(page, 'Export').click()
  const out = info.outputPath('from-word.mp4')
  await exportMovie(page, out)
  const a = await pixels(page, out, 3)
  expect(a.duration).toBeCloseTo(20, 1)
  // Compare the changing counter in the published sample independently of
  // the browser timeline. A 20 s file in the wrong order must also fail.
  const stamp = (file: string, seconds: number) =>
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-ss',
      String(seconds),
      '-i',
      file,
      '-vf',
      'scale=960:540,crop=100:30:354:448,format=gray',
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-',
    ])
  const first = stamp('public/examples/before.mp4', 23),
    last = stamp('public/examples/before.mp4', 5)
  const distance = (frame: Buffer, reference: Buffer) => {
    expect(frame).toHaveLength(3000)
    expect(reference).toHaveLength(3000)
    return frame.reduce((total, n, i) => total + Math.abs(n - reference[i]), 0)
  }
  for (const [at, wanted, wrong] of [
    [3, first, last],
    [15, last, first],
  ] as const) {
    const frame = stamp(out, at)
    expect(distance(frame, wanted)).toBeLessThan(distance(frame, wrong))
  }
})

test('Word document from a saved edit matches again after a reload and a trimmed phrase is shown verbatim', async ({
  page,
}) => {
  await start(page)
  await open(page)
  const base = await download(page, 'Download .docx')
  await importEdited(page, await moveAndCut(base))
  await button(page, 'Apply edits').click()
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await open(page)
  const current = await download(page, 'Download .docx')
  await page.reload()
  await expect(words(page)).toHaveText(['A better opening.', 'Hello from Tokyo!'])
  await open(page)
  await importEdited(page, current)
  await expect(dialog(page)).toContainText('No media or caption changes')
  await importEdited(page, await change(current, (xml) => xml.replace('A better opening.', '')))
  await expect(dialog(page).locator('del')).toHaveText('A better opening.')
  await expect(button(page, 'Apply edits')).toBeEnabled()
})

async function pauseRecording(page: Page) {
  await page.goto('./')
  await button(page, 'Import').click()
  const input = page.locator('.import-dialog input[type=file]')
  const wav = silence(5)
  for (let i = 0; i < 40000; i++) {
    if (i >= 8000 && i < 16000) continue
    wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * i * 300) / 8000)), 44 + 2 * i)
  }
  await input.first().setInputFiles({ name: 'pause.wav', mimeType: 'audio/wav', buffer: wav })
  await button(page, 'Project / JSON').click()
  const data = [
    ['Today', 0, 1],
    ['um', 2, 2.5],
    ['we begin.', 2.5, 5],
  ].map(([text, start, end]) => ({ text, start, end, speaker: 'A' }))
  await input.last().setInputFiles(jsonFile(data))
  await button(page, 'Open project').click()
  await expect(words(page)).toHaveText(['Today', 'um', 'we begin.'])
}

test('auto pause deletion is local, one undoable step and optional on a narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await pauseRecording(page)
  const bar = page.locator('.edit-bar')
  const auto = bar.getByRole('checkbox', { name: 'Auto-tighten pauses' })
  await expect(auto).toBeChecked({ timeout: 2200 })
  await expect(button(page, 'Copy clip')).toBeHidden()
  await expect(button(page, 'Fine trim')).toBeHidden()
  const gap = page.locator('.token.silence')
  await words(page).nth(1).click()
  await expect(button(page, 'Copy clip')).toBeVisible()
  await page.keyboard.press('Delete')
  await expect(gap).toContainText('0.3')
  await expect(words(page)).toHaveText(['Today', 'we begin.'])
  await expect(button(page, 'Fine trim')).toBeVisible()
  await expect(page.locator('.draft-btn.saved')).toBeAttached()
  await page.reload()
  await expect(gap).toContainText('0.3')
  await button(page, 'Undo').click()
  await expect(gap).not.toHaveClass(/trimmed/)
  await expect(words(page)).toHaveCount(3)
  await button(page, 'Redo').click()
  await expect(gap).toHaveClass(/trimmed/)
  await button(page, 'Undo').click()
  await auto.uncheck()
  await words(page).nth(1).click()
  await page.keyboard.press('Delete')
  await expect(words(page)).toHaveCount(2)
  await expect(gap).not.toHaveClass(/trimmed/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('auto pause Word preview can keep the original pause before applying and exporting', async ({
  page,
}) => {
  await pauseRecording(page)
  await button(page, 'Edit in Word').click()
  const file = await download(page, 'Download .docx')
  await importEdited(
    page,
    await change(file, (xml) =>
      xml.replace(
        'um we begin.',
        '</w:t></w:r><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>we begin.',
      ),
    ),
  )
  const auto = dialog(page).getByRole('checkbox', { name: 'Auto-tighten pauses' })
  await expect(auto).toBeChecked({ timeout: 3500 })
  const after = dialog(page).locator('.word-times time').last()
  await expect(after).toHaveText('00:03.8')
  await button(page, 'Play edit').click()
  await auto.uncheck()
  await expect(button(page, 'Play edit')).toBeVisible()
  await expect(after).toHaveText('00:04.5')
  await button(page, 'Export highlights').click({ timeout: 3500 })
  await expect(button(page, 'Export WAV')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(auto).not.toBeChecked({ timeout: 2200 })
  await expect(after).toHaveText('00:04.5')
  await auto.check()
  await button(page, 'Apply edits').click()
  await expect(page.locator('.token.trimmed')).toHaveCount(1)
  await expect(words(page)).toHaveCount(2)
  await button(page, 'Export').click()
  const result = await download(page, 'Export WAV')
  expect((result.length - 44) / result.readUInt32LE(28)).toBeCloseTo(3.8, 4)
  const overlay = page.getByRole('dialog')
  if (await overlay.count()) await overlay.getByRole('button', { name: 'Close', exact: true }).click()
  await button(page, 'Undo').click()
  await expect(page.locator('.token.trimmed')).toHaveCount(0)
  await expect(words(page)).toHaveCount(3)
})

test('auto pause uses the same settings as global cleanup and reset keeps the cut', async ({ page }) => {
  await pauseRecording(page)
  await ensureQuickEdits(page)
  await expect(page.locator('#threshold')).toBeHidden()
  await page.getByText('Pause settings', { exact: false }).click()
  await button(page, '0.2 s').click()
  await button(page, 'Remove 1 filler').click()
  await expect(page.locator('.token.trimmed')).toContainText('0.2')
  await expect(words(page)).toHaveCount(2)
  await page.locator('.token.trimmed').click()
  await button(page, 'Reset gap').click()
  await expect(page.locator('.token.trimmed')).toHaveCount(0)
  await expect(words(page)).toHaveCount(2)
  await button(page, 'Undo').click()
  await expect(page.locator('.token.trimmed')).toContainText('0.2')
  await button(page, 'Undo').click()
  await expect(page.locator('.token.trimmed')).toHaveCount(0)
  await expect(words(page)).toHaveCount(3)
})

test('auto pause and all narrow toolbar actions retain visible labels or icons', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 650 })
  await pauseRecording(page)
  const icons = async () => {
    const bar = page.locator('.edit-bar')
    await expect(bar.locator('.pause-switch')).toContainText('Tighten gaps')
    expect(
      await bar.evaluate((el) =>
        [...el.querySelectorAll('button')]
          .filter((b) => !b.innerText.trim() && !b.querySelector('svg')?.getBoundingClientRect().width)
          .map((b) => b.ariaLabel),
      ),
    ).toEqual([])
    expect(
      await bar
        .locator('.pause-switch span')
        .evaluateAll((spans) => spans.some((s) => s.getBoundingClientRect().width > 0)),
    ).toBeTruthy()
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  await icons()
  await words(page).nth(1).click()
  await page.keyboard.press('Delete')
  await expect(page.locator('.token.trimmed')).toHaveCount(1)
  await icons()
  await words(page).first().click()
  await button(page, 'Copy clip').click()
  await expect(button(page, 'Paste before')).toBeEnabled()
  await icons()
})

test('cross-token Chinese name merge plus later cut preserves intervening words and unrelated pauses in browser Word import', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const input = page.locator('.import-dialog input[type=file]')
  const wav = silence(4)
  const wordsData = [
    ['林', 0, 0.5],
    ['夏', 0.5, 1.0],
    ['前', 2.19, 2.69],
    ['删', 2.69, 3.19],
    ['后', 3.19, 3.69],
  ] as const
  for (const [, a, b] of wordsData) {
    for (let i = Math.round(a * 8000); i < Math.round(b * 8000); i++) {
      wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * i * 320) / 8000)), 44 + 2 * i)
    }
  }
  await input.first().setInputFiles({ name: 'merge-pause.wav', mimeType: 'audio/wav', buffer: wav })
  await button(page, 'Project / JSON').click()
  await input
    .last()
    .setInputFiles(
      jsonFile(wordsData.map(([text, start, end]) => ({ text, start, end, speaker: 'A' }))),
    )
  await button(page, 'Open project').click()
  await expect(words(page)).toHaveText(['林', '夏', '前', '删', '后'])
  await open(page)
  const file = await download(page, 'Download .docx')
  const edited = await change(file, (xml) =>
    xml.replace(
      '<w:t xml:space="preserve">林夏前删后</w:t>',
      '<w:t/></w:r>' +
        '<w:del w:id="1"><w:r><w:delText>林夏</w:delText></w:r></w:del>' +
        '<w:ins w:id="2"><w:r><w:t>欧阳夏</w:t></w:r></w:ins>' +
        '<w:r><w:t>前</w:t></w:r>' +
        '<w:del w:id="3"><w:r><w:delText>删</w:delText></w:r></w:del>' +
        '<w:r><w:t>后</w:t></w:r><w:r><w:t/>',
    ),
  )
  await importEdited(page, edited)
  await expect(button(page, 'Apply edits')).toBeEnabled()
  await button(page, 'Apply edits').click()
  await expect(words(page)).toHaveText(['欧阳夏', '前', '后'])
  await expect(page.locator('.token.trimmed')).toHaveCount(0)
})

for (const [a, b, value, between, seconds = 1, gap = 0, tail = '继续', prefix = '', suffix = ''] of [
  ['吹唢', '呐，', '喇叭', true, 1, 0, '吹得好。', '吹', '，'],
  ['吹唢', '呐，', '喇叭', false, 1, 0, '吹得好。', '吹', '，'],
  ['吹唢', '呐，', '喇叭，', true, 1, 0, '吹得好。', '吹'],
  ['吹唢', '呐，', '喇叭，', false, 1, 0, '吹得好。', '吹'],
  ['somebody', 'um,', 'one else', true, 1, 0, 'next.', 'some', ','],
  ['somebody', 'um,', 'one else', false, 1, 0, 'next.', 'some', ','],
  ['唢', '呐，', '喇叭，', true, 1, 0, '吹得好。'],
  ['唢', '呐，', '喇叭，', false, 1, 0, '吹得好。'],
  ['唢', '呐，', '喇叭，', true, 1, 0.25, '吹得好。'],
  ['唢', '呐，', '喇叭，', false, 1, 0.25, '吹得好。'],
  ['唢', '呐，', '喇叭，', true, 0.26, 0, '吹得好。'],
  ['唢', '呐，', '喇叭，', false, 0.26, 0, '吹得好。'],
  ['唢', '呐，', '喇叭，', true, 0.26, 0.25, '吹得好。'],
  ['唢', '呐，', '喇叭，', false, 0.26, 0.25, '吹得好。'],
  ['天', '啊，', '天哪，', true, 1, 0, '真棒。'],
  ['天', '啊，', '天哪，', false, 1, 0, '真棒。'],
  ['天', '啊，', '天哪，', true, 1, 0.25, '真棒。'],
  ['天', '啊，', '天哪，', false, 1, 0.25, '真棒。'],
  ['天', '啊，', '天哪，', true, 0.26, 0, '真棒。'],
  ['天', '啊，', '天哪，', false, 0.26, 0, '真棒。'],
  ['天', '啊，', '天哪，', true, 0.26, 0.25, '真棒。'],
  ['天', '啊，', '天哪，', false, 0.26, 0.25, '真棒。'],
  ['金', '额，', '经费，', true, 1, 0.21],
  ['金', '额，', '经费，', false, 1, 0.21],
  ['金', '额，', '经费，', true, 1, 0.4],
  ['金', '额，', '经费，', false, 1, 0.4],
  ['金', '额，', '经费，', true, 1, 0.25],
  ['金', '额，', '经费，', false, 1, 0.25],
  ['金', '额，', '经费，', true, 0.26, 0.24],
  ['金', '额，', '经费，', false, 0.26, 0.24],
  ['金', '额，', '经费，', true, 0.26],
  ['名', '额，', '人数，', true, 0.26],
  ['金', '额，', '经费，', false, 0.26],
  ['名', '额，', '人数，', false, 0.26],
  ['嗯，', '这是', '那是', false],
  ['林', '夏', '林霞', true],
  ['金', '额，', '经费，', true],
  ['名', '额，', '人数，', true],
  ['金', '额，', '经费，', false],
  ['名', '额，', '人数，', false],
  ['嗯，', '这是', '嗯，是', false],
  ['啊', '明', '阿明哥', false],
] as const) {
  test(
    'adjacent Chinese XML revisions keep audio or warn ' +
      prefix +
      value +
      (between ? ' D/I/D ' : ' D/D/I ') +
      seconds +
      (gap ? ' gap ' + gap : ''),
    async ({ page }) => {
      await page.goto('./')
      await button(page, 'Import').click()
      const input = page.locator('.import-dialog input[type=file]')
      await input
        .first()
        .setInputFiles({ name: 'names.wav', mimeType: 'audio/wav', buffer: silence(seconds * 3 + gap) })
      await button(page, 'Project / JSON').click()
      await input.last().setInputFiles(
        jsonFile(
          [a, b, tail].map((text, start) => ({
            text,
            start: start * seconds + (start ? gap : 0),
            end: (start + 1) * seconds + (start ? gap : 0),
            speaker: 'A',
          })),
        ),
      )
      await button(page, 'Open project').click()
      await expect(words(page)).toHaveText([a, b, tail])
      await open(page)
      const file = await download(page, 'Download .docx')
      const del = (text: string, id: number) =>
        '<w:del w:id="' + id + '"><w:r><w:delText>' + text + '</w:delText></w:r></w:del>'
      const ins = '<w:ins w:id="2"><w:r><w:t>' + value + '</w:t></w:r></w:ins>'
      const space = /[a-z]$/i.test(a) ? ' ' : ''
      const first = del(a.slice(prefix.length) + space, 1)
      const second = del(b.slice(0, b.length - suffix.length), 3)
      const xml = first + (between ? ins + second : second + ins)
      await importEdited(
        page,
        await change(file, (s) =>
          s.replace(
            '<w:t xml:space="preserve">' + a + space + b + space + tail + '</w:t>',
            '<w:t>' + prefix + '</w:t></w:r>' + xml + '<w:r><w:t>' + suffix + space + tail + '</w:t>',
          ),
        ),
      )
      const apply = button(page, 'Apply edits')
      const warning = dialog(page).getByRole('alert')
      await expect(apply.or(warning).first()).toBeVisible()
      if (tail === '继续' && b !== '额，' && value !== '那是' && (await warning.isVisible()))
        await expect(warning).toContainText(/paragraph 1/i)
      else {
        const times = dialog(page).locator('.word-times time')
        const cut = value === '那是'
        await expect(times.last()).toHaveText(
          cut ? '00:02.0' : seconds === 1 && !gap ? '00:03.0' : await times.first().innerText(),
        )
        await apply.click()
        await expect
          .poll(async () => (await words(page).allTextContents()).join(''))
          .toBe(prefix + value + suffix + space + tail)
        if (cut) await expect(page.locator('.words .token.deleted')).toHaveText(['嗯，'])
        else await expect(page.locator('.words .token.deleted')).toHaveCount(0)
      }
    },
  )
}

for (const [mode, xmlBody] of [
  [
    'DID',
    '<w:del w:id="1"><w:r><w:delText>吹唢</w:delText></w:r></w:del><w:ins w:id="3"><w:r><w:t>吹笛，</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>呐，</w:delText></w:r></w:del>',
  ],
  [
    'DDI',
    '<w:del w:id="1"><w:r><w:delText>吹唢</w:delText></w:r></w:del><w:del w:id="2"><w:r><w:delText>呐，</w:delText></w:r></w:del><w:ins w:id="3"><w:r><w:t>吹笛，</w:t></w:r></w:ins>',
  ],
  [
    'IDD',
    '<w:ins w:id="3"><w:r><w:t>吹笛，</w:t></w:r></w:ins><w:del w:id="1"><w:r><w:delText>吹唢</w:delText></w:r></w:del><w:del w:id="2"><w:r><w:delText>呐，</w:delText></w:r></w:del>',
  ],
] as const) {
  test('multi-step compound suffix DOCX revision refuses ambiguity instead of cutting audio ' + mode, async ({
    page,
  }) => {
    await page.goto('./')
    await button(page, 'Import').click()
    const input = page.locator('.import-dialog input[type=file]')
    await input.first().setInputFiles({ name: 'suona.wav', mimeType: 'audio/wav', buffer: silence(3) })
    await button(page, 'Project / JSON').click()
    await input.last().setInputFiles(
      jsonFile(
        ['吹唢', '呐，', '吹得好。'].map((text, start) => ({
          text,
          start,
          end: start + 1,
          speaker: 'A',
        })),
      ),
    )
    await button(page, 'Open project').click()
    await expect(words(page)).toHaveText(['吹唢', '呐，', '吹得好。'])
    await open(page)
    const file = await download(page, 'Download .docx')
    await importEdited(
      page,
      await change(file, (s) =>
        s.replace(
          '<w:t xml:space="preserve">吹唢呐，吹得好。</w:t>',
          '<w:t></w:t></w:r>' + xmlBody + '<w:r><w:t>吹得好。</w:t>',
        ),
      ),
    )
    await expect(dialog(page).getByRole('alert')).toBeVisible()
    await expect(button(page, 'Apply edits')).toHaveCount(0)
  })
}

test('Word preview notices retained review gaps between newly deleted words and lets user listen before applying', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const input = page.locator('.import-dialog input[type=file]')
  const wav = silence(5)
  for (let i = 0; i < 5 * 8000; i++) {
    wav.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * i * 360) / 8000)), 44 + 2 * i)
  }
  await input.first().setInputFiles({ name: 'gaps.wav', mimeType: 'audio/wav', buffer: wav })
  await button(page, 'Project / JSON').click()
  await input.last().setInputFiles(
    jsonFile([
      { text: 'First', start: 0, end: 0.8, speaker: 'A' },
      { text: 'dropOne', start: 0.8, end: 1.5, speaker: 'A' },
      { text: 'dropTwo', start: 2.2, end: 3.0, speaker: 'A', reviewBefore: true },
      { text: 'Kept.', start: 3.0, end: 4.5, speaker: 'A' },
    ]),
  )
  await button(page, 'Open project').click()
  await expect(words(page)).toHaveText(['First', 'dropOne', 'dropTwo', 'Kept.'])
  await open(page)
  const file = await download(page, 'Download .docx')
  const edited = await change(file, (xml) =>
    xml.replace(
      '<w:t xml:space="preserve">First dropOne dropTwo Kept.</w:t>',
      '<w:t xml:space="preserve">First Kept.</w:t>',
    ),
  )
  await importEdited(page, edited)
  const gapButtons = dialog(page).getByRole('button', { name: /Listen to gap/i })
  await expect(gapButtons).toHaveCount(1)
  await expect(gapButtons.first()).toBeVisible()
  await expect(gapButtons.first()).toHaveAccessibleName(/Listen to gap\s+00:00\.8\s+0\.70s/i)
  await gapButtons.first().click()
  await expect(button(page, 'Stop preview')).toBeVisible()
  await button(page, 'Stop preview').click()
  await expect(button(page, 'Play edit')).toBeVisible()
  await button(page, 'Apply edits').click()
  await expect(words(page)).toHaveText(['First', 'Kept.'])
  await expect(page.locator('.words .token.deleted')).toHaveText(['dropOne', 'dropTwo'])
  await expect(page.locator('.words .token:not(.deleted)')).toHaveText([
    'First',
    'Check audio 0.7s',
    'Kept.',
    'Check audio 0.5s',
  ])
  const gaps = page.locator('.token.silence:not(.deleted)')
  await expect(gaps).toHaveCount(2)
  await expect(gaps.nth(0)).toHaveAccessibleName('Possible speech, review 0.7 second gap')
  await expect(gaps.nth(1)).toHaveAccessibleName('Possible speech, review 0.5 second gap')
})
