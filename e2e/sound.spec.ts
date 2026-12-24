import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { loudnessMeter } from '../src/soundCleanup'
import { button, jsonFile } from './studioHelpers'

const RATE = 16000
/** Two seconds of tone and one of pause, quiet and with a steady hiss. */
function recording(seconds: number) {
  const pcm = Buffer.alloc(44 + seconds * RATE * 2)
  pcm.write('RIFF')
  pcm.writeUInt32LE(pcm.length - 8, 4)
  pcm.write('WAVEfmt ', 8)
  pcm.writeUInt32LE(16, 16)
  pcm.writeUInt16LE(1, 20)
  pcm.writeUInt16LE(1, 22)
  pcm.writeUInt32LE(RATE, 24)
  pcm.writeUInt32LE(RATE * 2, 28)
  pcm.writeUInt16LE(2, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.write('data', 36)
  pcm.writeUInt32LE(pcm.length - 44, 40)
  let x = 9
  for (let i = 0; i < seconds * RATE; i++) {
    x = (x * 1103515245 + 12345) % 2147483648
    const hiss = 0.01 * ((2 * x) / 2147483648 - 1)
    const tone = (i / RATE) % 3 < 2 ? 0.05 * Math.sin((2 * Math.PI * 500 * i) / RATE) : 0
    pcm.writeInt16LE(Math.round((hiss + tone) * 32767), 44 + 2 * i)
  }
  return pcm
}
/** The export has its own sample rate, which is not always that of the recording. */
function samples(wav: Buffer) {
  const at = wav.indexOf('data') + 8
  expect(wav.readUInt16LE(22)).toBe(1)
  const sound = Float32Array.from(
    { length: (wav.length - at) / 2 },
    (_, i) => wav.readInt16LE(at + 2 * i) / 32768,
  )
  return { sound, rate: wav.readUInt32LE(24) }
}
type Sound = ReturnType<typeof samples>
const level = ({ sound, rate }: Sound, from: number, to: number) => {
  const part = sound.subarray(Math.round(from * rate), Math.round(to * rate))
  return 10 * Math.log10(part.reduce((s, v) => s + v * v, 0) / part.length)
}

test('an export can have less noise and an even loudness, with a comparison before', async ({ page }) => {
  await page.goto('./')
  await button(page, 'Import').click()
  const inputs = page.locator('.import-dialog input[type=file]')
  await inputs.first().setInputFiles({ name: 'room.wav', mimeType: 'audio/wav', buffer: recording(18) })
  await button(page, 'Project / JSON').click()
  const words = Array.from({ length: 6 }, (_, i) => ({ text: 'Word' + i, start: 3 * i, end: 3 * i + 2 }))
  await inputs.last().setInputFiles(jsonFile(words))
  await button(page, 'Open project').click()
  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  const save = async () => {
    await button(page, 'Export').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: /^WAV/ }).click()
    return dialog
  }
  const download = async () => {
    const pending = page.waitForEvent('download')
    await button(page, 'Export WAV').click()
    return samples(await readFile((await (await pending).path())!))
  }
  let dialog = await save()
  await expect(dialog.getByRole('button', { name: 'Hear after' })).toHaveCount(0)
  const plain = await download()
  dialog = await save()
  await dialog.getByLabel('Reduce steady background noise').check()
  await dialog.getByLabel('Even out the loudness at −16 LUFS').check()
  await dialog.getByRole('button', { name: 'Hear after' }).click()
  await expect(dialog.getByRole('status').filter({ hasText: 'Playing the sound after' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Hear before' }).click()
  await expect(dialog.getByRole('status').filter({ hasText: 'Playing the sound before' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(dialog.getByRole('status').filter({ hasText: 'It cannot remove echo' })).toBeVisible()
  const clean = await download()
  expect(clean.rate).toBe(plain.rate)
  expect(clean.sound.length).toBe(plain.sound.length)
  expect(clean.sound.length / clean.rate).toBeCloseTo(18, 2)
  const meter = loudnessMeter(clean.rate, 2)
  meter.add([clean.sound, clean.sound])
  expect(Math.abs(meter.result() + 16)).toBeLessThan(0.6)
  // The voice became louder. The background fell by more than that.
  const ratio = (p: Sound) => level(p, 3.2, 4.8) - level(p, 5.2, 5.8)
  expect(ratio(clean) - ratio(plain)).toBeGreaterThan(9)
  await expect(page.getByText('Export ready')).toBeVisible()
})
