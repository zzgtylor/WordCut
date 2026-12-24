import { expect, test, type Page } from '@playwright/test'
import { build } from 'esbuild'

// Mount the real view with a frozen playback token. Advancing the audio
// clock would conceal a lost anchor when the next word starts playing.
async function mount(page: Page, row: number, width = 360) {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { Transcript } from './src/Transcript'
        import { initial } from './src/edl'
        const tokens = Array.from({ length: 160 }, (_, row) =>
          Array.from({ length: 24 }, (_, j) => ({
            text: j === 23 && row === 131 ? 'needle' : row % 2 ? 'hello' : 'x',
            speaker: row % 2 ? 'A' : 'B', kind: 'word', deleted: row % 10 === 0,
            start: row * 24 + j, end: row * 24 + j + 1,
          }))
        ).flat()
        const history = initial(tokens)
        function Fixture() {
          const [show, setShow] = useState(true)
          const [sel, setSel] = useState(null)
          const [current, setCurrent] = useState(${row} * 24 + 23)
          return <>
            <button onClick={() => setCurrent(131 * 24 + 23)}>Seek</button>
            <button onClick={() => setCurrent(41 * 24 + 23)}>Back</button>
            <Transcript locale="en" history={history} suggestions={[]} current={current}
              playing={${row !== 0}} show={show} setShow={setShow} sel={sel} setSel={setSel} />
          </>
        }
        createRoot(document.getElementById('root')).render(<Fixture />)
      `,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  await page.setContent('<!doctype html><div id="root"></div>')
  for (const sheet of ['style', 'v2', 'rough', 'onDevice', 'studio', 'document'])
    await page.addStyleTag({ path: `src/${sheet}.css` })
  await page.addStyleTag({
    content: `
    .document { width: ${width}px !important; height: auto !important }
    .page { flex: none !important; height: 240px !important; padding: 0 !important }
    .words { font: 20px/44px monospace !important }
  `,
  })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await expect(page.locator('.lines [data-index]').first()).toBeAttached()
}

// A single frame can look right before the virtualizer applies the
// height changes of preceding rows. Check through the next layout passes.
async function settledWord(page: Page, selector = '.token.current') {
  await expect
    .poll(
      () =>
        page.locator('.page').evaluate(async (sc, selector) => {
          for (let n = 0; n < 8; n++) {
            await new Promise(requestAnimationFrame)
            const viewport = sc.getBoundingClientRect()
            const r = sc.querySelector(selector)?.getBoundingClientRect()
            if (!r || r.top < viewport.top || r.bottom > viewport.bottom) return false
          }
          return true
        }, selector),
      { timeout: 5000 },
    )
    .toBe(true)
}
test('hiding whole paragraphs keeps the playing word visible as row indices shift', async ({ page }) => {
  await mount(page, 81, 900)
  await settledWord(page, '[data-index="81"] .current')
  await page.getByRole('switch').click()
  await settledWord(page, '[data-index="72"] .current')
  await page.getByRole('switch').click()
  await settledWord(page, '[data-index="81"] .current')
})

test('resizing re-follows a stationary word but not after manual scrolling', async ({ page }) => {
  await mount(page, 81, 900)
  await settledWord(page)
  const resize = (width: number) =>
    page
      .locator('.document')
      .evaluate((el, w) => el.style.setProperty('width', w + 'px', 'important'), width)
  await resize(360)
  await settledWord(page)
  await resize(900)
  await settledWord(page)
  await page.locator('.page').dispatchEvent('wheel', { deltaY: 100 })
  await expect(page.locator('.follow')).toBeVisible()
  await page.locator('.page').evaluate((sc) => {
    sc.scrollTop = 0
  })
  await expect(page.locator('.current')).toHaveCount(0)
  await resize(360)
  await settledWord(page, '[data-idx="0"]')
  await expect(page.locator('.current')).toHaveCount(0)
  await page.locator('.follow').click()
  await settledWord(page)
})

for (const how of ['keyboard', 'timestamp button', 'scrollbar']) {
  test(`${how} scrolling stops following until the user asks for it again`, async ({ page }) => {
    await mount(page, 81)
    await settledWord(page)
    const view = page.locator('.page')
    if (how === 'keyboard') {
      await view.focus()
      await page.keyboard.press('End')
    } else if (how === 'timestamp button') {
      await view.locator('[data-jump]').first().focus()
      await page.keyboard.press('End')
    } else {
      // Overlay scrollbars take no layout width, so press at the edge.
      const box = (await view.boundingBox())!
      await view.dispatchEvent('pointerdown', {
        isPrimary: true,
        button: 0,
        clientX: box.x + box.width - 3,
        clientY: box.y + 40,
      })
      await view.evaluate((sc) => {
        sc.scrollTop = sc.scrollHeight
      })
    }
    await expect(page.locator('.follow')).toBeVisible()
    await expect(page.locator('.current')).toHaveCount(0)
    // The next spoken word must not pull the reader back.
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await page.waitForTimeout(600)
    await expect(page.locator('.current')).toHaveCount(0)
    await page.locator('.follow').click()
    await settledWord(page, '[data-index="41"] .current')
  })
}

test('a second seek wins while the previous paragraph is being mounted', async ({ page }) => {
  await mount(page, 0)
  await page.getByRole('button', { name: 'Seek', exact: true }).evaluate((el) => {
    el.click()
    requestAnimationFrame(() => (el.nextElementSibling as HTMLButtonElement).click())
  })
  await settledWord(page, '[data-index="41"] .current')
})

for (const action of ['seek', 'search']) {
  test(`${action} reaches the word, not just its unmounted paragraph`, async ({ page }) => {
    await mount(page, 0)
    await expect(page.getByText('needle', { exact: false })).toHaveCount(0)
    if (action === 'seek') await page.getByRole('button', { name: 'Seek', exact: true }).click()
    else {
      await page.getByRole('button', { name: 'Find text' }).click()
      await page.locator('.search-bar input').fill('needle')
    }
    const target = action === 'seek' ? '.token.current' : '.token.hit'
    await expect(page.locator(target)).toContainText('needle', { timeout: 2500 })
    await settledWord(page, target)
  })
}
