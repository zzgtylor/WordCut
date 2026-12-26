import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

// Exercise the production React hook with a controllable PCM source. The
// first quarter second plays on a real audio device. The next read hangs.
test('a stalled second read pauses at the last audible frame and a late reply cannot restart the old queue', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
    import React from 'react'
    import {createRoot} from 'react-dom/client'
    import {usePlayer} from './src/player'
    import {buildPlan} from './src/edl'
    const rate=48000
    let reads=0
    const audio={
      sampleRate:rate,numberOfChannels:1,length:4*rate,duration:4,
      async read(from,to,signal) {
        const call=++reads
        if (call===2) {
          window.heldSignal=signal
          await new Promise(resolve=>window.finishRead=resolve)
        }
        if (call===3) window.retriedFrom=from
        return [new Float32Array(to-from)]
      }
    }
    const plan=buildPlan([],4)
    function Sample(){
      const [notice,notify]=React.useState('')
      const player=usePlayer(audio,plan,notify)
      return <><button onClick={player.toggle}>{player.playing?'Pause':'Play'}</button>
        <output>{player.source}</output><p>{notice}</p></>
    }
    createRoot(document.body).render(<Sample/>)
   `,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  await page.route('**/player-reader-test.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
  )
  await page.goto('./player-reader-test.html')
  await page.clock.install()
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const control = page.locator('button')
  const playhead = page.locator('output')
  await expect(control).toHaveText('Play')
  await control.click()
  await expect(playhead).toHaveText('0.25')
  await page.clock.runFor(8000)
  await expect(control).toHaveText('Pause')
  await expect(page.locator('p')).toBeEmpty()
  await page.clock.runFor(24000)
  await expect(control).toHaveText('Play', { timeout: 5000 })
  await expect(page.locator('p')).toContainText('Could not read the next audio block')
  await expect(playhead).toHaveText('0.25')
  expect(await page.evaluate(() => Reflect.get(window, 'heldSignal')?.reason?.name)).toBe('TimeoutError')
  await control.click()
  await expect.poll(async () => Number(await playhead.textContent())).toBeGreaterThan(0.25)
  expect(await page.evaluate(() => Reflect.get(window, 'retriedFrom'))).toBe(12000)
  await page.evaluate(() => Reflect.get(window, 'finishRead')())
  await expect.poll(async () => Number(await playhead.textContent())).toBeGreaterThan(0.5)
  await expect(control).toHaveText('Pause')
  await control.click()
})
