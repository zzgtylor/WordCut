import { defineConfig } from '@playwright/test'
const baseURL = 'http://127.0.0.1:4298/'
export default defineConfig({
  testDir: './checks',
  testMatch: 'edge.spec.ts',
  workers: 1,
  timeout: 360000,
  expect: { timeout: 20000 },
  use: { baseURL, locale: 'en-US', channel: 'chrome', screenshot: 'only-on-failure' },
  webServer: {
    command: 'npm run preview -- --outDir build/edge --host 127.0.0.1 --port 4298 --strictPort',
    url: baseURL,
  },
})
