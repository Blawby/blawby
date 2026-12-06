import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

// SHA-256 of hostname + newline + its independently verified GA4 Admin stream ID.
// The preview configuration being tested must never supply its own expected result.
const sites = {
  'blawby.com': '3526ff3e6c5f1ca55dae06fb518dea6e9053d12fa47e2e1fb1b3baa1384766c1',
  'cedar-legal.blawby.com': '3f7d1fe3338475c64bfedf7a2f48e7dc91a7635d8caf573fc20d8270005407eb',
  'www.northcarolinalegalservices.org': '45ba6738fe327287749d1f102f1167cadec5532967901f008aa8c124d2508a62',
  'www.paulchrisluke.com': '21c54b48fa6fd47e2d247d12d4335fa429768c6970756a530401654d36bd3d38',
}
const wait = 30_000

class CheckFailure extends Error {}

function check(ok, message) {
  if (!ok) throw new CheckFailure(message)
}

async function readDebugKey() {
  const configFile = await readFile(new URL('../wrangler.toml', import.meta.url), 'utf8')
  const zone = configFile.match(/^CF_PLATFORM_ZONE_ID\s*=\s*"([0-9a-f]{32})"/m)?.[1]
  const token = process.env.BLAWBY_ZARAZ_RUNTIME_API_TOKEN
  delete process.env.BLAWBY_ZARAZ_RUNTIME_API_TOKEN
  check(zone && token, 'Zaraz production configuration unavailable')
  const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${zone}/settings/zaraz/config`, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(wait),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.success) {
    const codes = Array.isArray(payload?.errors)
      ? payload.errors.map(entry => entry?.code).filter(Number.isSafeInteger).join(',') : ''
    throw new CheckFailure(`Zaraz config read returned HTTP ${response.status}${codes ? ` (codes ${codes})` : ''}`)
  }
  const key = payload.result?.debugKey
  check(typeof key === 'string' && key.length > 0, `Zaraz config has no debug key (HTTP ${response.status})`)
  return key
}

// The debugger includes URLs and visitor/session identifiers. Keep the original
// DOM, collector URLs and errors in memory. Only fixed error messages and counts are emitted.
function networkRows(snapshot) {
  const rows = []
  let networkRow
  let sawText = false
  for (const line of snapshot.split('\n')) {
    if (/^\s*- '?generic "/.test(line)) {
      networkRow = undefined
      sawText = false
      if (line.includes('generic "Server-side network request:')) {
        networkRow = { url: null }
        rows.push(networkRow)
      }
    }
    // Some accessibility-tree serializations omit the named generic wrapper.
    if (/^\s*- text: ['"]?Server-side network request:/i.test(line)) {
      if (!networkRow || sawText) {
        networkRow = { url: null }
        rows.push(networkRow)
      }
      sawText = true
    }
    if (!networkRow || networkRow.url || !line.includes('definition:')) continue
    const raw = line.match(/https?:\/\/[^\s"'<>]+/i)?.[0]
    if (raw) networkRow.url = new URL(raw.replaceAll('&amp;', '&').replace(/\\$/, ''))
  }
  return rows
}

// Per-row DOM association also works when the accessibility snapshot elides
// anonymous wrappers. Stop before entering an ancestor that contains two rows.
async function domPackets(labels) {
  const values = await labels.evaluateAll(elements => {
    const memberships = new Map()
    for (const element of elements) {
      for (let node = element; node; node = node.parentElement) {
        memberships.set(node, (memberships.get(node) || 0) + 1)
      }
    }
    return elements.map(element => {
      for (let node = element; node && memberships.get(node) === 1; node = node.parentElement) {
        if (node.matches('body,html,main')) break
        for (const field of node.querySelectorAll('dd,[role="definition"]')) {
          const value = field.textContent?.trim()
          if (value && /^https?:\/\//.test(value)) return value
        }
      }
      return null
    })
  })
  return values.map(value => ({ url: value ? new URL(value) : null }))
}

async function readPackets(frame) {
  const body = frame.locator('body')
  const labels = frame.getByText(/^Server-side network request:/)
  for (let pass = 0; pass < 6; pass++) {
    const count = await labels.count()
    let rows = networkRows(await body.ariaSnapshot())
    if (rows.length !== count || rows.some(row => !row.url)) {
      const elements = await domPackets(labels)
      if (elements.length !== count) continue
      rows = elements.map((dom, index) => dom.url || rows.length !== count ? dom : rows[index])
    }
    if (count && rows.length === count && rows.every(row => row.url)
      && await labels.count() === count) return rows.map(row => row.url)
    if (rows.length === count) {
      for (let i = 0; i < count; i++) {
        if (!rows[i].url) await labels.nth(i).click({ timeout: 3000 })
      }
    }
    await delay(400)
  }
  throw new CheckFailure('could not inspect every server-side debugger request')
}

async function timeout(operation) {
  let timer
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('operation timeout')), wait)
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function locateDebugger(page) {
  const deadline = Date.now() + wait
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (await frame.getByRole('heading', { name: 'Zaraz Debugger', exact: true }).count()) return frame
    }
    await delay(250)
  }
  throw new CheckFailure('Cloudflare preview debugger did not open')
}

function inspect(requests, host, fingerprint, qaLocation) {
  let pageViews = 0
  let engagements = 0
  let collectors = 0
  for (const url of requests) {
    if (url.pathname !== '/g/collect') continue
    check(url.protocol === 'https:' && /(^|\.)google-analytics\.com$/.test(url.hostname), 'unexpected collection endpoint')
    const params = url.searchParams
    const source = params.get('dl')
    const tid = params.get('tid')
    check(source && new URL(source).origin === qaLocation.origin, 'collector source does not match the site')
    check(tid && createHash('sha256').update(`${host}\n${tid}`).digest('hex') === fingerprint,
      'collector used a different GA4 property')
    collectors++
    if (source === qaLocation.href) {
      if (params.get('en') === 'page_view') pageViews++
      if (params.get('en') === 'user_engagement') engagements++
    }
  }
  check(pageViews <= 1 && engagements <= 1, 'duplicate collector requests for a QA event')
  return { pageViews, engagements, collectors }
}

async function openVersion(context, host, key, method) {
  const origin = `https://${host}`
  const qaLocation = new URL(origin)
  qaLocation.searchParams.set('blawby_zaraz_qa', randomUUID())
  const page = await context.newPage()
  page.setDefaultTimeout(wait)
  const response = await page.goto(qaLocation.href, { waitUntil: 'domcontentloaded' })
  check(response && response.headers()['cf-mitigated'] !== 'challenge', 'site returned a Cloudflare challenge')
  check(response.ok(), `site returned HTTP ${response.status()}`)
  check(new URL(page.url()).origin === origin, 'site redirected off the verified origin')
  await page.waitForFunction(method => typeof window.zaraz?.[method] === 'function', method)
  await page.waitForFunction(() => typeof window.zaraz?.consent?.set === 'function')
  await timeout(page.evaluate(() => window.zaraz.consent.set({ kc_analytics: true })))
  const readiness = method === 'preview' ? page.waitForEvent('domcontentloaded', { timeout: wait }) : Promise.resolve()
  await Promise.all([readiness, page.evaluate(({ origin, key, method }) => {
    if (location.origin !== origin) throw new Error('origin changed')
    window.zaraz[method](key)
  }, { origin, key, method }).catch(error => {
    if (!/execution context was destroyed/i.test(error.message)) throw error
  })])
  const frame = await locateDebugger(page)
  check(new URL(page.url()).origin === origin, 'debugger left the verified origin')
  const shared = frame.getByRole('option', { name: 'Blawby GA4', exact: true })
  const legacy = frame.getByRole('option', { name: /^Tenant GA4 \(/ })
  const deadline = Date.now() + wait
  do {
    const [one, previous] = await Promise.all([shared.count(), legacy.count()])
    if ((one === 1 && previous === 0) || (one === 0 && previous === Object.keys(sites).length)) {
      return { page, frame, qaLocation, shared: one === 1 }
    }
    await delay(150)
  } while (Date.now() < deadline)
  throw new CheckFailure('debugger showed an unexpected GA4 sender configuration')
}

async function audit(browser, host, fingerprint, key) {
  let context = await browser.newContext()
  let stage = 'reading the published debugger'
  try {
    // Each origin reports its currently published sender names. If still on the
    // old configuration, isolate the subsequent preview from any published logs.
    let version = await openVersion(context, host, key, 'debug')
    let mode = 'published'
    if (!version.shared) {
      await context.close()
      context = await browser.newContext()
      mode = 'preview'
      stage = 'opening the unpublished debugger'
      version = await openVersion(context, host, key, 'preview')
      check(version.shared, 'the preview still contains legacy GA4 senders')
    }
    const { page, frame, qaLocation } = version
    // Production intentionally suppresses ordinary automated visits. Exercise the
    // configured Zaraz triggers explicitly, with a unique QA location, in preview.
    check(new URL(page.url()).searchParams.get('blawby_zaraz_qa') === qaLocation.searchParams.get('blawby_zaraz_qa'),
      'preview did not retain the QA location')
    const location = new URL(page.url())
    const labels = frame.getByText(/^Server-side network request:/)
    await delay(2000)
    const existing = await labels.count() ? await readPackets(frame) : []
    const baseline = inspect(existing, host, fingerprint, location)
    stage = 'sending the labeled preview events'
    await timeout(page.evaluate(async ({ location, pageView, engagement }) => {
      const fields = { page_location: location, debug_mode: true, blawby_qa: 'zaraz_routing' }
      if (pageView) await window.zaraz.track('blawby_native_pageview', fields)
      if (engagement) await window.zaraz.track('user_engagement', { ...fields, engagement_time_msec: 1 })
    }, { location: location.href, pageView: !baseline.pageViews, engagement: !baseline.engagements }))
    stage = 'reading the outgoing collector requests'
    await frame.getByText(/^Server-side network request:/).first().waitFor()
    const deadline = Date.now() + wait
    let stableSince = Date.now()
    let previousCount = -1
    let pageViews = 0
    let engagements = 0
    let collectors = 0
    do {
      const requests = await readPackets(frame)
      const observed = inspect(requests, host, fingerprint, location)
      pageViews = observed.pageViews
      engagements = observed.engagements
      collectors = observed.collectors
      if (requests.length !== previousCount) {
        stableSince = Date.now()
        previousCount = requests.length
      }
      if (pageViews === 1 && engagements === 1 && Date.now() - stableSince >= 2500) {
        return { mode, page_views: pageViews, engagements, collector_requests_checked: collectors, explicit_preview_events: 2 - baseline.pageViews - baseline.engagements }
      }
      await delay(400)
    } while (Date.now() < deadline)
    throw new CheckFailure(`expected one labeled page view and engagement, saw ${pageViews} and ${engagements}`)
  } catch (error) {
    throw new CheckFailure(error instanceof CheckFailure ? error.message : `failed while ${stage}`)
  } finally {
    await context.close()
  }
}

async function main() {
  const key = await readDebugKey()
  const browserEnv = Object.fromEntries(['HOME', 'PATH', 'LANG', 'TMPDIR', 'LD_LIBRARY_PATH']
    .filter(name => process.env[name]).map(name => [name, process.env[name]]))
  const browser = await chromium.launch({ env: browserEnv })
  try {
    for (const [host, fingerprint] of Object.entries(sites)) {
      try {
        const counts = await audit(browser, host, fingerprint, key)
        console.log(JSON.stringify({ host, result: 'passed', ...counts }))
      } catch (error) {
        console.error(JSON.stringify({ host, result: 'failed', reason: error instanceof CheckFailure ? error.message : 'browser operation failed' }))
        process.exitCode = 1
      }
    }
  } finally {
    await browser.close()
  }
}

main().catch(error => {
  console.error(error instanceof CheckFailure ? error.message : 'Preview verifier could not complete')
  process.exitCode = 1
})
