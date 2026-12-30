import { defineConfig, devices } from '@playwright/test'
import { previewRoot } from './scripts/previewRoot'

const executablePath = process.env.WORDCUT_CHROME
const base = process.env.WORDCUT_ROOT === '1' ? '/' : '/WordCut/'
const url = 'http://127.0.0.1:4198' + base

// Safari's engine runs the core path and the rules for background tasks.
const safari = ['compat.spec.ts', 'backgroundRules.spec.ts', 'wordDoc.spec.ts']
if (process.env.WORDCUT_CLOUD === '1') safari.push('cloudWorkspace.spec.ts')

export default defineConfig({
  testDir: './e2e',
  timeout: 180000,
  workers: 1,
  reporter: 'list',
  expect: { timeout: 15000 },
  use: {
    baseURL: url,
    locale: 'en-US',
    actionTimeout: 15000,
    navigationTimeout: 20000,
    screenshot: 'only-on-failure',
    viewport: { width: 1366, height: 768 },
  },
  projects: [
    {
      name: 'chrome',
      testIgnore: 'compat.spec.ts',
      use: {
        channel: executablePath ? undefined : 'chrome',
        launchOptions: { executablePath, args: process.env.CI ? ['--disable-webgpu'] : [] },
      },
    },
    {
      name: 'edge',
      testMatch: safari,
      use: { channel: 'msedge', locale: 'en-US', actionTimeout: 45000, navigationTimeout: 45000 },
    },
    { name: 'firefox', testMatch: safari, use: { ...devices['Desktop Firefox'], locale: 'en-US' } },
    // Run `npx playwright install webkit firefox` once.
    { name: 'webkit', testMatch: safari, use: { ...devices['Desktop Safari'], locale: 'en-US' } },
    { name: 'phone', testMatch: safari, use: { ...devices['iPhone 15'], locale: 'en-US' } },
  ],
  webServer: {
    command: `npm run preview -- --outDir ${previewRoot} --base ${base} --host 127.0.0.1 --port 4198 --strictPort`,
    url,
    reuseExistingServer: false,
  },
})
