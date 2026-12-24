import { test, expect } from '@playwright/test'
import { button, openMovie } from './studioHelpers'

test('doubtful words are underlined and checked one by one, a correction clears the mark', async ({
  page,
}) => {
  await openMovie(page, [
    { text: 'We', start: 0, end: 1, speaker: 'A' },
    { text: 'shipt', start: 1, end: 2, speaker: 'A', unsure: true },
    { text: 'the', start: 2, end: 3, speaker: 'A' },
    { text: 'bild', start: 3, end: 4, speaker: 'A', unsure: true },
    { text: 'today.', start: 4, end: 5, speaker: 'A' },
  ])
  const marked = page.locator('.words .token.unsure')
  await expect(marked).toHaveText(['shipt', 'bild'])
  await expect(marked.first()).toHaveAttribute('title', /Possibly misheard/)
  await expect(marked.first()).toHaveCSS('text-decoration-line', 'underline')

  await button(page, 'Check 2 doubtful words').click()
  const selected = page.locator('.words .token.selected')
  await expect(selected).toHaveText('shipt')
  await button(page, 'Check 2 doubtful words').click()
  await expect(selected).toHaveText('bild')
  await button(page, 'Check 2 doubtful words').click()
  await expect(selected).toHaveText('shipt')

  // Listening clears the selection, but not the place in the list.
  await page.keyboard.press('Space')
  await expect(selected).toHaveCount(0)
  await page.keyboard.press('Space')
  await button(page, 'Check 2 doubtful words').click()
  await expect(selected).toHaveText('bild')
  await button(page, 'Check 2 doubtful words').click()
  await expect(selected).toHaveText('shipt')

  await page.keyboard.press('Enter')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('shipped')
  await page.keyboard.press('Enter')
  await expect(marked).toHaveText(['bild'])
  await button(page, 'Check 1 doubtful word').click()
  await expect(selected).toHaveText('bild')

  // Enter twice says that a word is right as it is. Holding it down does not.
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(page.locator('.inline-correction')).toContainText('Enter again if the word is right')
  await page.keyboard.press('Enter')
  await expect(marked).toHaveCount(0)
  await expect(page.locator('.check-words')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(marked).toHaveText(['bild'])

  // A phone has the button instead.
  await marked.click()
  await button(page, 'Correct word').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Save it unchanged if the word is right')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(marked).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(marked).toHaveText(['bild'])

  await expect(page.locator('.draft-btn.saved')).toBeVisible()
  await page.reload()
  await expect(marked).toHaveText(['bild'])
  // Not the shortcut, which starts to work a moment after the first paint.
  await button(page, 'Undo').click()
  await expect(marked).toHaveText(['shipt', 'bild'])
})
