import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

import { silence } from './studioHelpers'

async function openRecording(page: Page, times: number[]) {
  const words = times.map((start, i) => ({ start, end: start + 1, speaker: 'Host', text: 'Word' + i }))
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const inputs = dialog.locator('input[type=file]')
  await inputs.first().setInputFiles({
    name: 'gaps.wav',
    mimeType: 'audio/wav',
    buffer: silence(words.at(-1)!.end),
  })
  await button(page, 'Project / JSON').click()
  await inputs.last().setInputFiles({
    name: 'words.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(words)),
  })
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0)
}

test('both quick tools and Rough Cut preserve an unlabelled 180 s until individual review', async ({
  page,
}, info) => {
  await openRecording(page, [0, 181])
  const duration = page.locator('.stats strong')
  await expect(duration).toHaveText('03:02.0')
  await expect(button(page, 'Shorten 0 gaps')).toBeDisabled()

  await button(page, 'AI Rough Cut').click()
  const dialog = page.getByRole('dialog')
  const checkbox = dialog.getByRole('checkbox', { name: 'Shorten gap at 00:01.0' })
  await button(page, 'Check gaps').click()
  await expect(checkbox).not.toBeChecked()
  await expect(button(page, 'Apply selected')).toBeDisabled()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()

  await button(page, 'Review 1 long gap').click()
  await expect(checkbox).not.toBeChecked()
  await button(page, 'Play here 00:01.0').click()
  await expect(button(page, 'Before')).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('slider')).toHaveAttribute('max', '182')
  await page.screenshot({ path: info.outputPath('long-gap-review.png') })
  await checkbox.check()
  await expect(button(page, 'After')).toHaveAttribute('aria-pressed', 'true')
  const preview = Number(await dialog.getByRole('slider').getAttribute('max'))
  expect(preview).toBeCloseTo(2.3, 5)
  await button(page, 'Apply all').click()
  await expect(duration).toHaveText('00:02.3')

  await button(page, 'Export').click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export WAV').click()
  const wav = await readFile(await (await pending).path())
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
  expect((wav.length - 44) / wav.readUInt32LE(28)).toBeCloseTo(preview, 5)
  await button(page, 'Undo').click()
  await expect(duration).toHaveText('03:02.0')
  await expect(button(page, 'Shorten 0 gaps')).toBeDisabled()
})

test('global and category toggles only enable ordinary gaps and side-panel review is isolated', async ({
  page,
}) => {
  await openRecording(page, [0, 2, 10])
  await button(page, 'AI Rough Cut').click()
  const dialog = page.getByRole('dialog')
  await button(page, 'Review edits').click()
  const special = dialog.getByRole('checkbox', { name: 'Shorten gap at 00:03.0' })
  await button(page, 'Deselect all').click()
  await button(page, 'Select all').click()
  await expect(special).not.toBeChecked()
  const group = dialog.getByRole('button', { name: /^Long gaps/ })
  await group.click()
  await group.click()
  await expect(special).not.toBeChecked()
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await button(page, 'Review 1 long gap').click()
  await expect(dialog.getByRole('checkbox')).toHaveCount(1)
  await special.check()
  await button(page, 'Apply all').click()
  await expect(page.locator('.stats strong')).toHaveText('00:04.3')
  await button(page, 'Undo').click()
  await button(page, 'Shorten 1 gap').click()
  await expect(page.locator('.stats strong')).toHaveText('00:10.3')
  await expect(button(page, 'Review 1 long gap')).toBeVisible()
})

test('an overlapping reply is readable, locked against cutting and correctable after reload', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const inputs = dialog.locator('input[type=file]')
  await inputs.first().setInputFiles({ name: 'shared.wav', mimeType: 'audio/wav', buffer: silence(3) })
  await button(page, 'Project / JSON').click()
  const words = [
    { speaker: 'A', text: 'Really?', start: 0, end: 2 },
    { speaker: 'B', text: 'Yeas!', start: 0.5, end: 0.9 },
    { speaker: 'A', text: 'Go on.', start: 2.4, end: 3 },
  ]
  await inputs.last().setInputFiles({
    name: 'words.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(words)),
  })
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0)
  const reply = page.locator('.words .token').nth(1)
  await expect(reply).toHaveText('Yeas!')
  await reply.click()
  await page.keyboard.press('Backspace')
  await expect(reply).not.toHaveClass(/deleted/)
  await button(page, 'Correct word').click()
  await dialog.getByLabel('Corrected text').fill('Yes!')
  await button(page, 'Save').click()
  await expect(reply).toHaveText('Yes!')
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(reply).toHaveText('Yes!')
  await button(page, 'Undo').click()
  await expect(reply).toHaveText('Yeas!')
  await button(page, 'Redo').click()
  await expect(reply).toHaveText('Yes!')
  await expect(page.locator('.stats strong')).toHaveText('00:03.0')
})

test('a paraphrased Chinese retake stays separate from the pause and needs individual confirmation', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const files = dialog.locator('input[type=file]')
  await files.first().setInputFiles({ name: 'speech.wav', mimeType: 'audio/wav', buffer: silence(30) })
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles({
    name: 'spoken.json',
    mimeType: 'application/json',
    buffer: await readFile('src/eval.json'),
  })
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0)
  await button(page, 'Review 1 long gap').click()
  await expect(dialog.getByRole('checkbox')).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await button(page, 'AI Rough Cut').click()
  await button(page, 'Check suggestions').click()
  const reviews = dialog.getByRole('checkbox', { name: /Review retake at/ })
  await expect(reviews).toHaveCount(2)
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await expect(button(page, 'Apply selected')).toBeDisabled()
  await button(page, 'Play here 00:07.9').click()
  await expect(button(page, 'Before')).toHaveAttribute('aria-pressed', 'true')
  await reviews.first().check()
  await expect(button(page, 'After')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Apply selected').click()
  const deleted = page.locator('.words .token.deleted')
  await expect(deleted).toHaveCount(5)
  await expect(deleted).toHaveText(['等等，', '让', '我', '重新', '说一遍。'])
  await expect(page.locator('.words .token').filter({ hasText: '星期五' })).not.toHaveClass(/deleted/)
  await button(page, 'Undo').click()
  await expect(deleted).toHaveCount(0)
})

test('switching between identical Mandarin takes resets the checkbox, edits the chosen copy and undoes it', async ({
  page,
}) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const files = dialog.locator('input[type=file]')
  await files.first().setInputFiles({ name: 'speech.wav', mimeType: 'audio/wav', buffer: silence(30) })
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles({
    name: 'spoken.json',
    mimeType: 'application/json',
    buffer: await readFile('src/eval.json'),
  })
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0)
  await button(page, 'AI Rough Cut').click()
  await button(page, 'Check suggestions').click()
  const choose = dialog.getByRole('combobox', { name: /Which take to cut/ })
  await expect(choose).toHaveCount(1)
  await expect(choose).toHaveValue('second')
  const checks = dialog.getByRole('checkbox', { name: /Review retake at/ })
  await checks.last().check()
  await expect(button(page, 'Apply selected')).toBeEnabled()
  await choose.selectOption('first')
  await expect(choose).toHaveValue('first')
  await expect(checks.last()).toHaveAccessibleName(/00:17\.9/)
  await expect(checks.last()).not.toBeChecked()
  await expect(button(page, 'Apply selected')).toBeDisabled()
  await page.setViewportSize({ width: 360, height: 760 })
  await choose.scrollIntoViewIfNeeded()
  await expect(choose).toBeInViewport()
  expect(
    await page.locator('.rough-list').evaluate((e) => e.scrollWidth - e.clientWidth),
  ).toBeLessThanOrEqual(1)
  await button(page, 'Play here 00:17.9').click()
  await checks.last().check()
  await expect(button(page, 'After')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Apply selected').click()
  await expect(page.locator('.words .token.deleted')).toHaveCount(1)
  await expect(page.locator('.words .token[data-idx="29"]')).toHaveClass(/deleted/)
  await expect(page.locator('.words .token[data-idx="30"]')).not.toHaveClass(/deleted/)
  await page.setViewportSize({ width: 1366, height: 768 })
  await button(page, 'Undo').click()
  await expect(page.locator('.words .token.deleted')).toHaveCount(0)
})

test('Quick edits leaves a restart, its internal pause and both takes intact when removing a separate filler', async ({
  page,
}) => {
  const words = [
    '昨天，',
    '呃',
    '等一下，',
    '我重新说一遍。',
    '其实是今天。',
    '然后',
    '然后',
    '我们继续。',
    '嗯，',
    '好的。',
  ].map((text, i) => {
    const start = i / 4 + (i >= 3 ? 0.5 : 0)
    return { text, speaker: 'A', start, end: start + 0.25 }
  })
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const files = dialog.locator('input[type=file]')
  await files.first().setInputFiles({ name: 'speech.wav', mimeType: 'audio/wav', buffer: silence(3) })
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles({
    name: 'words.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(words)),
  })
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0)
  await page.getByText('Pause settings', { exact: false }).click()
  await page.locator('#threshold').press('Home')
  await expect(page.locator('#threshold')).toHaveValue('0.4')
  await expect(button(page, 'No matching gaps')).toBeDisabled()
  await expect(page.locator('.filler-card button').filter({ hasText: /然后|呃/ })).toHaveCount(0)
  await button(page, 'Remove 1 filler').click()
  await expect(page.locator('.words .token.deleted')).toHaveText(['嗯，'])
  await button(page, 'Undo').click()
  await expect(page.locator('.words .token.deleted')).toHaveCount(0)
})

test('Quick edits always leaves at least one spoken word', async ({ page }) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const files = dialog.locator('input[type=file]')
  await files.first().setInputFiles({ name: 'speech.wav', mimeType: 'audio/wav', buffer: silence(1) })
  await button(page, 'Project / JSON').click()
  const words = [
    { text: '呃', start: 0, end: 0.5 },
    { text: '呃', start: 0.5, end: 1 },
  ]
  await files.last().setInputFiles({
    name: 'words.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(words)),
  })
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0)
  await button(page, 'Remove 1 filler').click()
  await expect(page.locator('.words .token.deleted')).toHaveCount(1)
  await expect(page.locator('.words .token:not(.deleted)')).toHaveText(['呃'])
  await expect(page.locator('.filler-card .batch')).toBeDisabled()
})

async function shortTakes(page: Page, parts: string[]) {
  const words = parts.map((text, i) => ({ text, speaker: 'A', start: i * 0.35, end: i * 0.35 + 0.3 }))
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const files = dialog.locator('input[type=file]')
  await files
    .first()
    .setInputFiles({ name: 'short.wav', mimeType: 'audio/wav', buffer: silence((parts.length * 35) / 100) })
  await button(page, 'Project / JSON').click()
  await files.last().setInputFiles({
    name: 'spoken.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(words)),
  })
  await button(page, 'Open project').click()
  await expect(dialog).toHaveCount(0)
  if (await button(page, 'Quick edits').isVisible()) await button(page, 'Quick edits').click()
  await button(page, 'AI Rough Cut').click()
  return dialog
}

test('discarding an earlier Mandarin take needs fresh consent and keeps the new take', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 800 })
  const words = ['先看这里。', '价格是', '三百元。', '这段', '剪掉，', '重来。', '价格是三十元。']
  const dialog = await shortTakes(page, words)
  await button(page, 'Check suggestions').click()
  const scope = dialog.getByRole('combobox', { name: /Restart cut scope/ })
  const checkbox = dialog.getByRole('checkbox', { name: /Review retake at/ })
  await expect(scope).toHaveValue('cue', { timeout: 2800 })
  await expect(checkbox).not.toBeChecked()
  await expect(dialog.locator('.rough-mark')).toHaveText('这段剪掉，重来。')
  await checkbox.check()
  await scope.selectOption('take')
  await expect(checkbox).not.toBeChecked()
  await expect(button(page, 'Apply selected')).toBeDisabled()
  await expect(dialog.locator('.rough-mark')).toHaveText('价格是三百元。这段剪掉，重来。')
  await expect(scope).toBeInViewport()
  await dialog.screenshot({ path: info.outputPath('discard-scope.png') })
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(
    await dialog
      .locator('.rough-list, .rough-list > div, .rough-list-controls')
      .evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth)),
  ).toBe(true)
  await dialog.getByRole('button', { name: /Play here/ }).click()
  await expect(button(page, 'Before')).toHaveAttribute('aria-pressed', 'true')
  const slider = dialog.getByRole('slider')
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(0)
  expect(Number(await slider.getAttribute('max'))).toBeCloseTo(2.45, 3)
  await checkbox.check()
  await expect(button(page, 'After')).toHaveAttribute('aria-pressed', 'true')
  expect(Number(await slider.getAttribute('max'))).toBeCloseTo(0.73, 3)
  await button(page, 'Apply all').click()
  await expect(page.locator('.words .token.deleted')).toHaveText(words.slice(1, -1))
  await expect(page.locator('.words .token:not(.deleted)')).toHaveText([words[0], words.at(-1)!])
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(page.locator('.words .token.deleted')).toHaveCount(5)
  await button(page, 'Undo').click()
  await expect(page.locator('.words .token:not(.deleted)')).toHaveText(words)
  await button(page, 'Redo').click()
  await expect(page.locator('.words .token.deleted')).toHaveText(words.slice(1, -1))
})
test('short repeat review is isolated from selected fillers, supports switching takes and undo', async ({
  page,
}) => {
  const dialog = await shortTakes(page, [
    '今天',
    '呃',
    '原来',
    '原来',
    '是这里。',
    '本来',
    '打算',
    '本来打算',
    '明天去。',
  ])
  const more = button(page, 'Check 2 more short repeats')
  await expect(more).toBeVisible()
  await button(page, 'Review edits').click()
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(1)
  await more.click()
  const checks = dialog.getByRole('checkbox')
  const apply = button(page, 'Cut selected takes')
  await expect(checks).toHaveCount(2)
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await expect(button(page, 'Select all')).toHaveCount(0)
  await expect(apply).toBeDisabled()
  await checks.first().check()
  await button(page, 'Back to rough cut').click()
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(1)
  await more.click()
  await expect(apply).toBeDisabled()
  await checks.last().check()
  await page.setViewportSize({ width: 360, height: 760 })
  const chooser = dialog.getByRole('combobox', { name: /Which take to cut/ }).last()
  await chooser.selectOption('second')
  await expect(checks.last()).not.toBeChecked()
  await expect(apply).toBeDisabled()
  await expect(chooser).toHaveValue('second')
  await expect(dialog.getByRole('button', { name: /Play here/ })).toHaveCount(2)
  await dialog
    .getByRole('button', { name: /Play here/ })
    .last()
    .click()
  await expect(button(page, 'Before')).toHaveAttribute('aria-pressed', 'true')
  await checks.last().check()
  await expect(button(page, 'After')).toHaveAttribute('aria-pressed', 'true')
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await apply.click()
  await expect(page.locator('.words .token.deleted')).toHaveText(['本来打算'])
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.locator('.draft-btn.saved').waitFor()
  await page.reload()
  await expect(page.locator('.words .token.deleted')).toHaveText(['本来打算'])
  await button(page, 'Undo').click()
  await expect(page.locator('.words .token.deleted')).toHaveCount(0)
})

test('short repeat review works when ordinary rough cut has no matches', async ({ page }) => {
  const dialog = await shortTakes(page, ['我想去', '我想去', '西安。'])
  await button(page, 'Check 1 more short repeat').click()
  await expect(dialog.getByRole('checkbox')).toHaveCount(1)
  await expect(dialog.getByRole('checkbox')).not.toBeChecked()
  await dialog.getByRole('checkbox').check()
  await button(page, 'Cut selected takes').click()
  await expect(page.locator('.words .token.deleted')).toHaveCount(1)
  await expect(page.locator('.words .token[data-idx="0"]')).toHaveClass(/deleted/)
})

test('model conflicts stay out of the side panel and never preselect either take', async ({ page }) => {
  const dialog = await shortTakes(page, ['原来', '原来', '是你。', '算了，', '明天出发。'])
  await page.keyboard.press('Escape')
  await button(page, 'API key').click()
  await page.getByLabel('Google AI Studio API Key', { exact: true }).fill('test-placeholder-never-sent')
  await button(page, 'Save key').click()
  // Intercept all cross-origin traffic. Only in-memory fixtures reach this branch.
  let calls = 0
  const local = new URL(page.url()).origin
  await page.route('**/*', async (route) => {
    const req = route.request()
    if (new URL(req.url()).origin === local) return route.continue()
    if (req.method() !== 'POST' || new URL(req.url()).hostname !== 'generativelanguage.googleapis.com')
      return route.abort()
    calls++
    const suggestions =
      calls === 1
        ? [
            { start: 0, end: 1, reason: 'both copies' },
            { start: 3, end: 3, reason: 'single separate edit' },
          ]
        : [
            { start: 0, end: 0, reason: 'first' },
            { start: 1, end: 1, reason: 'second' },
          ]
    await route.fulfill({
      json: {
        id: '1',
        model: 'gemini-3.5-flash-lite',
        status: 'completed',
        steps: [
          { type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ suggestions }) }] },
        ],
      },
    })
  })
  await button(page, 'Find retakes').click()
  await dialog.getByRole('button', { name: 'Find retakes', exact: true }).click()
  await expect(page.locator('.suggestions .reason')).toHaveText([/single separate edit/])
  await button(page, 'AI Rough Cut').click()
  await button(page, 'Check with Gemini').click()
  await expect.poll(() => calls).toBe(2)
  await expect(button(page, 'Check 1 more short repeat')).toBeEnabled()
  await button(page, 'Check 1 more short repeat').click()
  await expect(dialog.getByRole('checkbox')).not.toBeChecked()
  await expect(button(page, 'Cut selected takes')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(page.locator('.words .token.deleted')).toHaveCount(0)
})

test('Select all keeps spoken amounts and an English price correction pending individual approval', async ({
  page,
}) => {
  const dialog = await shortTakes(page, [
    'Welcome.',
    'um',
    'We will pay 500 dollars.',
    'Let me start over.',
    'We will pay 600 dollars.',
    '价格是五块钱。',
    '价格是五块钱。',
    '我们有三张票。',
    '我们有三张票。',
    'Thanks.',
  ])
  await button(page, 'Review edits').click()
  const checks = dialog.getByRole('checkbox', { name: /Review retake at/ })
  await expect(checks).toHaveCount(3)
  await button(page, 'Deselect all').click()
  await button(page, 'Select all').click()
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(1)
  await button(page, 'Apply selected').click()
  await expect(page.locator('.words .token.deleted')).toHaveText(['um'])
  await button(page, 'Undo').click()
  await expect(page.locator('.words .token.deleted')).toHaveCount(0)
})

test('an interrupted word stays in manual Mandarin review while deliberate doubling survives', async ({
  page,
}) => {
  const parts = [
    '关于，',
    '经',
    '经',
    '济方面。',
    '好',
    '好',
    '吃饭。',
    '有空，',
    '读',
    '读',
    '书也不错。',
    '李',
    '强',
    '强',
    '调安全。',
  ]
  const dialog = await shortTakes(page, parts)
  await button(page, 'Check 1 more short repeat').click()
  const check = dialog.getByRole('checkbox')
  await expect(check).toHaveCount(1)
  await expect(check).not.toBeChecked()
  await expect(button(page, 'Cut selected takes')).toBeDisabled()
  await check.check()
  await button(page, 'Cut selected takes').click()
  const removed = page.locator('.words .token.deleted')
  await expect(removed).toHaveText(['经'])
  await expect(page.locator('.words .token:not(.deleted)')).toHaveText([parts[0], ...parts.slice(2)])
  await button(page, 'Undo').click()
  await expect(removed).toHaveCount(0)
})

test('batch transcription keeps the selected device and warns once on dictionary failure', async ({
  page,
}) => {
  const requested: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (/\/(ort|models)\//.test(path)) requested.push(path)
  })
  await page.addInitScript(() => {
    // The recognizer is stubbed below. Use the real data-saver path to avoid
    // downloading a full model before that worker even starts.
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'wordcut:engine') throw new DOMException('blocked', 'SecurityError')
      set.call(this, key, value)
    }
  })
  await page.route('**/t2cn-*.js', (route) => route.abort())
  await page.context().route('**/localAsr.worker-*.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `let gpu = false
      self.onmessage = ({ data }) => {
        if (data.type === 'load') gpu = data.tryGpu
        const chunks = data.type === 'run' ? [{text: gpu ? '語音' : '文字', timestamp:[0,1]}] : []
        self.postMessage({type:'result', chunks})
      }`,
    }),
  )
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const media = [2, 3].map((s) => ({ name: s + '.wav', mimeType: 'audio/wav', buffer: silence(s) }))
  await dialog.locator('input[type=file]').first().setInputFiles(media)
  await page.getByLabel('Processing mode').selectOption('auto')
  await dialog.getByRole('combobox', { name: 'Speech' }).selectOption('zh')
  await dialog.getByRole('checkbox', { name: 'Preview rough cut after transcription' }).uncheck()
  await button(page, 'Transcribe locally').click()
  await expect(dialog).toHaveCount(0)
  const warning = 'Simplified Chinese conversion unavailable. The original transcript was kept.'
  await expect.soft(page.locator('.toast')).toHaveText(warning, { timeout: 2000 })
  await expect(page.locator('.words .token:not(.silence)')).toHaveText(['語音', '語音'], { timeout: 2000 })
  await button(page, 'Add media').click()
  await dialog.locator('input[type=file]').first().setInputFiles(media[0])
  await dialog.locator('select').selectOption('zh')
  await button(page, 'Append clips').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.toast')).toContainText(warning)
  expect(requested).toEqual([])
})

test('protected tail explains why paragraph reordering is unavailable before a move', async ({ page }) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const dialog = page.getByRole('dialog')
  const inputs = dialog.locator('input[type=file]')
  await inputs.first().setInputFiles({ name: 'tail.wav', mimeType: 'audio/wav', buffer: silence(140) })
  await button(page, 'Project / JSON').click()
  const words = ['Alice', 'Bob', 'Claire'].map((speaker, i) => ({
    text: speaker,
    speaker,
    start: i,
    end: i + 1,
  }))
  await inputs.last().setInputFiles({
    name: 'tail.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(words)),
  })
  await button(page, 'Open project').click()
  await button(page, 'Got it').click()
  await button(page, 'Arrange paragraphs').click()
  await expect(button(page, 'Move paragraph 1 down')).toBeDisabled({ timeout: 2000 })
  await expect(button(page, 'Reorder paragraph 2')).toBeDisabled()
  await expect(dialog).toContainText('protected tail')
  await expect(button(page, 'Apply order')).toBeDisabled()
})
