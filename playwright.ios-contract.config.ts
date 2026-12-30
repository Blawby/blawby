import { defineConfig } from '@playwright/test'
import local from './playwright.config'

// The iOS contract check runs on the E2E suite's own local Worker and seed, so
// the released app builds read exactly what this commit's server answers. With
// PLAYWRIGHT_PREVIEW_URL it reads a deployed server as it is, unseeded.
export default defineConfig({
  ...local,
  ...process.env.PLAYWRIGHT_PREVIEW_URL ? { globalSetup: undefined } : {},
  testDir: './tests/ios-contract',
  fullyParallel: false,
  workers: 1,
  // One Simulator build and run per released app build.
  timeout: 45 * 60_000,
  projects: [{ name: 'ios-contract' }],
})
