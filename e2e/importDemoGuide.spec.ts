import { expect, test } from '@playwright/test'

for (const locale of ['zh-CN', 'en-US']) {
  test.describe(locale, () => {
    test.use({ locale })
    test('Import offers built-in demo practice without a model download', async ({ page }) => {
      const modelRequests: string[] = []
      page.context().on('request', (r) => {
        if (/\/(models|ort)\//.test(r.url())) modelRequests.push(r.url())
      })
      const zh = locale === 'zh-CN'
      await page.goto('./')
      await page.getByRole('button', { name: zh ? '导入' : 'Import', exact: true }).click()
      const dialog = page.getByRole('dialog')
      for (const name of zh ? ['中文示例', '英文示例'] : ['中文', 'EN demo']) {
        await expect(dialog.getByRole('button', { name, exact: true })).toBeVisible()
      }
      const guide = dialog.getByText(
        zh ? /内置示例.*练习.*无需.*下载模型/ : /practice.*built-in demo.*no model download/i,
      )
      await expect(guide).toBeVisible()
      await dialog.getByRole('button', { name: zh ? '英文示例' : 'EN demo', exact: true }).click()
      await expect(page.locator('.words .token').first()).toBeVisible()
      expect(modelRequests).toEqual([])
    })
  })
}
