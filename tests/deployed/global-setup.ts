import { rm } from 'node:fs/promises'
import { request } from '@playwright/test'

// The canary signs in here, in the runner before any test starts. Playwright
// records traces only inside tests, so the password never enters one. Specs
// that need the session start from it with test.use({ storageState: canarySession }).
// The file sits outside test-results/ and playwright-report/, which CI uploads.
export const canarySession = 'playwright/.auth/canary.json'

function baseURL() {
  const url = process.env.PLAYWRIGHT_PREVIEW_URL
  if (!url) throw new Error('PLAYWRIGHT_PREVIEW_URL must name the deployed environment to check')
  return url
}

export default async function globalSetup() {
  const email = process.env.CANARY_LOGIN_EMAIL
  const password = process.env.CANARY_LOGIN_PASSWORD
  if (!email || !password) throw new Error('Deployed checks sign in with CANARY_LOGIN_EMAIL and CANARY_LOGIN_PASSWORD.')
  const origin = new URL(baseURL()).origin
  const api = await request.newContext({ baseURL: origin, extraHTTPHeaders: { origin } })
  try {
    const response = await api.post('/api/auth/sign-in/email', { maxRetries: 0, data: { email, password, rememberMe: false } })
    if (response.status() !== 200) throw new Error(`Canary sign-in answered ${response.status()}: ${await response.text()}`)
    const session = await api.get('/api/auth/get-session')
    const user = session.status() === 200 ? (await session.json() as { user?: { email?: string } } | null)?.user : undefined
    if (user?.email !== email) throw new Error(`Canary session read answered ${session.status()} without the canary user`)
    await api.storageState({ path: canarySession })
  } finally {
    await api.dispose()
  }
  return signOut
}

// Traces of failed specs keep the session cookie, so the run ends the session.
async function signOut() {
  const origin = new URL(baseURL()).origin
  const api = await request.newContext({ baseURL: origin, extraHTTPHeaders: { origin }, storageState: canarySession })
  try {
    const response = await api.post('/api/auth/sign-out', { maxRetries: 0, data: {} })
    if (response.status() !== 200) throw new Error(`Canary sign-out answered ${response.status()}: ${await response.text()}`)
  } finally {
    await api.dispose()
    await rm(canarySession)
  }
}
