import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { withLanguage } from '../src/i18n'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: 'export default {}' }
    return nextLoad(url, context)
  },
})

const REACT_MEMO_TYPE = Symbol.for('react.memo')

test('StudioRail is wrapped in React.memo and renders bilingual navigation controls', async () => {
  const { StudioRail } = await import('../src/StudioRail')
  assert.equal(
    (StudioRail as unknown as { $$typeof?: symbol }).$$typeof,
    REACT_MEMO_TYPE,
    'StudioRail should be wrapped in React.memo',
  )

  const zhHtml = withLanguage('zh', () =>
    renderToStaticMarkup(createElement(StudioRail, { open: () => {}, state: 'offline' })),
  )
  assert.match(zhHtml, /class="studio-rail"/)
  assert.match(zhHtml, /role="navigation"/)
  assert.match(zhHtml, /aria-label="工作台"/)
  for (const cls of ['rail-commands', 'rail-chapters', 'rail-versions', 'rail-install', 'rail-help']) {
    assert.ok(zhHtml.includes(cls), `missing ${cls}`)
  }
  for (const label of ['命令', '章节', '版本', '安装', '快捷键']) {
    assert.ok(zhHtml.includes(label), `missing Chinese label ${label}`)
  }

  const enHtml = withLanguage('en', () =>
    renderToStaticMarkup(createElement(StudioRail, { open: () => {}, state: 'connected' })),
  )
  assert.match(enHtml, /aria-label="Workspace"/)
  assert.match(enHtml, /aria-label="Saved versions"/)
  assert.match(enHtml, /aria-label="Keyboard shortcuts"/)
  for (const label of ['Commands', 'Chapters', 'Versions', 'Install', 'Shortcuts']) {
    assert.ok(enHtml.includes(label), `missing English label ${label}`)
  }
})

test('StudioHeader is wrapped in React.memo and renders exact bilingual studio header controls and states', async () => {
  const { StudioHeader } = await import('../src/StudioRail')
  assert.ok(StudioHeader, 'StudioHeader should be exported from src/StudioRail.tsx')
  assert.equal(
    (StudioHeader as unknown as { $$typeof?: symbol }).$$typeof,
    REACT_MEMO_TYPE,
    'StudioHeader should be wrapped in React.memo',
  )

  const zhHtml = withLanguage('zh', () =>
    renderToStaticMarkup(
      createElement(StudioHeader, {
        title: '城市漫游',
        demo: true,
        locale: 'zh',
        loadingDemo: false,
        draftStatus: 'saved',
        statusText: '已保存',
        hasKey: true,
        open: () => {},
        switchLanguage: () => {},
      }),
    ),
  )
  assert.ok(
    zhHtml.startsWith('<link rel="preload" as="image" href="./brand.svg"/><header><div class="identity">') &&
      zhHtml.endsWith('</header>'),
  )
  assert.ok(zhHtml.includes('class="logo"') && zhHtml.includes('WordCut'))
  assert.ok(zhHtml.includes('class="project-title"'))
  assert.ok(zhHtml.includes('aria-label="重命名项目"'))
  assert.ok(zhHtml.includes('<span>城市漫游</span>'))
  assert.ok(zhHtml.includes('class="example"') && zhHtml.includes('示例'))
  assert.ok(zhHtml.includes('<span class="chosen">中文</span>'))
  assert.ok(zhHtml.includes('class="text-btn draft-btn saved"'))
  assert.ok(zhHtml.includes('aria-label="草稿箱"'))
  assert.ok(zhHtml.includes('title="打开本机草稿箱"'))
  assert.ok(zhHtml.includes('<span>已保存</span>'))
  assert.ok(zhHtml.includes('class="text-btn key-btn configured"'))
  assert.ok(zhHtml.includes('class="text-btn repo-link"') && zhHtml.includes('GitHub'))
  assert.ok(zhHtml.includes('aria-label="导入"') && zhHtml.includes('导入'))
  assert.ok(zhHtml.includes('class="btn primary"') && zhHtml.includes('导出'))

  const enHtml = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(StudioHeader, {
        title: 'Podcast Ep 1',
        demo: false,
        locale: 'en',
        loadingDemo: true,
        draftStatus: 'error',
        draftError: 'Disk full',
        statusText: 'Save failed',
        hasKey: false,
        open: () => {},
        switchLanguage: () => {},
      }),
    ),
  )
  assert.ok(!enHtml.includes('class="example"'))
  assert.ok(enHtml.includes('aria-label="Rename project"'))
  assert.ok(enHtml.includes('<span>Podcast Ep 1</span>'))
  assert.match(enHtml, /class="lang"[^>]*disabled=""/)
  assert.ok(enHtml.includes('<span class="chosen">EN</span>'))
  assert.ok(enHtml.includes('class="text-btn draft-btn error"'))
  assert.ok(enHtml.includes('title="Disk full"'))
  assert.ok(enHtml.includes('<span>Save failed</span>'))
  assert.ok(enHtml.includes('class="text-btn key-btn"') && !enHtml.includes('key-btn configured'))
  assert.ok(enHtml.includes('API key'))
  assert.ok(enHtml.includes('Import') && enHtml.includes('Export'))
})

test('rough.css retains only first-screen sidebar styles while modal rules move to lazy roughDialog.css', () => {
  assert.equal(existsSync('src/rough.css'), true)
  assert.equal(existsSync('src/roughDialog.css'), true, 'src/roughDialog.css should exist')

  const roughCss = readFileSync('src/rough.css', 'utf8')
  for (const keep of ['.side-title', '.rough-start', '@container quick-edits', '.split-gaps']) {
    assert.ok(roughCss.includes(keep), `src/rough.css should retain ${keep}`)
  }
  for (const moved of ['dialog.rough-dialog', '.rough-summary', '.rough-categories', '.rough-list']) {
    assert.ok(!roughCss.includes(moved), `src/rough.css should not include modal rule ${moved}`)
  }

  const dialogCss = readFileSync('src/roughDialog.css', 'utf8')
  for (const rule of [
    'dialog.rough-dialog',
    '.rough-summary',
    '.rough-categories',
    '.rough-list',
    '.rough-actions',
    '.rough-caution',
  ]) {
    assert.ok(dialogCss.includes(rule), `src/roughDialog.css should contain ${rule}`)
  }

  const roughDialogTsx = readFileSync('src/RoughDialog.tsx', 'utf8')
  assert.match(roughDialogTsx, /import ['"]\.\/roughDialog\.css['"]/)
})

test('cloud job status exposes measured progress, without guessing during verification', async () => {
  const { JobStatus } = await import('../src/JobStatus')
  const render = (fraction?: number) =>
    renderToStaticMarkup(
      createElement(JobStatus, {
        label: 'Processing',
        fraction,
        cancel: () => {},
      }),
    )
  assert.match(render(), /role="status"/)
  assert.match(render(), /<progress aria-label="Processing" max="1"><\/progress>/)
  assert.doesNotMatch(render(), /%/)
  assert.match(render(0), />0%/)
  assert.match(render(0.451), />45%/)
  assert.match(render(0.451), /value="0.451"/)
  assert.match(render(1.1), />100%/)
  assert.doesNotMatch(render(NaN), /NaN|%/)
})
