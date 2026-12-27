import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { button } from './studioHelpers'

test('cloud engine renders the exact public human speech edit and rejects different source bytes', async ({
  page,
}) => {
  test.skip(process.env.WORDCUT_CLOUD !== '1', 'The isolated remote engine only ships with a cloud build.')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('./render.html')
  const body = await page.evaluate(async () => {
    const renderer = (window as any).wordcutRender
    if (!renderer) throw Error('Cloud engine not published')
    const input = await Promise.all(
      ['./voice/edit.json', './voice/before.wav'].map(
        async (path) => new Uint8Array(await (await fetch(path)).arrayBuffer()),
      ),
    )
    const send = async (b: Uint8Array) => {
      for (let i = 0; i < b.length; i += 256 * 1024) {
        const data = (b.subarray(i, i + 256 * 1024) as any).toBase64()
        const r = await renderer.write(data)
        if (r.error) throw Error(r.error)
      }
    }
    const request = {
      task: 'render',
      format: 'wav',
      resolution: 480,
      files: [
        { bytes: input[0].length, ext: 'json' },
        { bytes: input[1].length, ext: 'wav' },
      ],
    }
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
    return { parts, mismatch }
  })
  const got = Buffer.concat(body.parts.map((b: string) => Buffer.from(b, 'base64')))
  const reference = await readFile('public/voice/after.wav')
  expect(got.length).toBe(reference.length)
  const hash = (file: Buffer) => createHash('sha256').update(file).digest('hex')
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
      first: response.words[0],
      duration: response.duration,
    }
  })
  expect(result).toMatchObject({
    n: 1,
    channels: 1,
    rate: 16000,
    duration: 9.9,
    first: { text: 'He', start: 0.5, end: 0.68 },
  })
})
