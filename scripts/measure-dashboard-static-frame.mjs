import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { credentialCookie } from './utils/e2e-auth.mjs'

const [host, workspace, arm, out, build, samples] = process.argv.slice(2)
const root = 'dashboard-static-frame'
const files = '/_expo/static/js/web/'
const metrics = ['fcp', 'lcp', 'commit', 'tabs', 'htmlBytes', 'contentCls', 'chromeCls']
const median = values => {
  const sorted = values.toSorted((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2
}
const output = join(out ?? workspace, 'timings.md')

if (host === '--report') {
  const dir = workspace
  const rows = ['| Build | CPU | HTML end → FCP ms | → LCP ms | → Today commit ms | → Interactive tabs ms | HTML decoded bytes | Content CLS p50 | Chrome CLS max |', '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |']
  for (const name of ['baseline', 'candidate']) {
    const results = readFileSync(join(dir, name + '.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    for (const cpu of [1, 4]) {
      const cell = results.filter(row => row.cpu === cpu)
      assert.equal(cell.length, 10)
      rows.push(`| ${name} | ${cpu}× | ${metrics.map(key => (key === 'chromeCls' ? Math.max(...cell.map(row => row[key])) : median(cell.map(row => row[key]))).toFixed(key.endsWith('Cls') ? 4 : 1)).join(' | ')} |`)
    }
    const proof = JSON.parse(readFileSync(join(dir, name + '-proof.json'), 'utf8'))
    rows.push(`\n${name} 4× handoff check ${JSON.stringify(proof)}\n`)
  }
  for (const profile of ['phone', 'wide']) {
    const images = ['baseline', 'candidate'].flatMap(name => ['before-commit', 'after-commit'].map(stage => join(dir, `${name}-${profile}-${stage}.png`)))
    const width = profile === 'phone' ? 390 : 1280
    const height = profile === 'phone' ? 250 : 145
    await sharp({ create: { width: width * 2, height: height * 2, channels: 3, background: '#fff' } })
      .composite(images.map((input, index) => ({ input, left: index % 2 * width, top: Math.floor(index / 2) * height })))
      .png().toFile(join(dir, `${profile}-4x-filmstrip.png`))
  }
  const report = rows.join('\n') + '\n'
  console.log(report)
  writeFileSync(output, report)
  process.exit(0)
}

assert.equal(new URL(host).origin, host)
assert.match(workspace, /^[a-z0-9-]+$/)
assert(['baseline', 'candidate'].includes(arm))
assert([2, 3].includes(Number(samples)))
mkdirSync(out, { recursive: true })
const path = '/dashboard/' + workspace
const entry = readdirSync(join(build, files)).filter(name => /^entry-[a-f0-9]+\.js$/.test(name))
assert.equal(entry.length, 1)
const expected = files + entry[0]
delete process.env.CANARY_ORG_ID
const cookie = await credentialCookie(host)
const signed = { headers: { cookie } }
for (let attempt = 0, stable = 0; stable < 12; attempt++) {
  assert(attempt < 120, 'The expected staging2 build did not converge')
  const response = await fetch(host + path, signed)
  assert.equal(response.status, 200)
  stable = (await response.text()).includes(`src="${expected}"`) ? stable + 1 : 0
  if (stable < 12) await new Promise(done => setTimeout(done, 1000))
}

const cookies = cookie.split('; ').map(pair => ({ name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1), url: host }))
const session = await fetch(host + '/api/auth/get-session', signed).then(response => response.json())
assert(session?.user?.id)
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1'
const browser = await chromium.launch({ channel: 'chromium' })
const probes = await Promise.all([
  fetch(host + path, { redirect: 'manual' }),
  fetch(host + '/api/auth/get-session', signed),
  fetch(host + '/'),
  fetch(host + path + '/invalid-dashboard-route-for-measurement', { ...signed, redirect: 'manual' }),
])
assert.deepEqual(probes.map(response => response.status), [302, 200, 200, 404])
for (const response of probes) assert(!(await response.text()).includes(`id="${root}"`))

async function cold(cpu, wide, measure) {
  const context = await browser.newContext({
    viewport: { width: wide ? 1280 : 390, height: 844 }, isMobile: !wide, hasTouch: !wide, deviceScaleFactor: 1,
    locale: 'en-US', serviceWorkers: 'block', storageState: { cookies: [], origins: [{ origin: host,
      localStorage: [{ name: `blawby.notification-offer.${session.user.id}`, value: 'true' }] }] },
  })
  await context.addCookies(cookies)
  try {
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu })
    await page.addInitScript(() => {
      window.frameTrace = { shifts: [], lcp: 0 }
      new PerformanceObserver(list => { window.frameTrace.lcp = list.getEntries().at(-1).startTime }).observe({ type: 'largest-contentful-paint', buffered: true })
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.frameTrace.shifts.push({
          time: entry.startTime, value: entry.value, chrome: entry.sources.some(source => source.node?.closest?.('[data-shell="nav"]')),
        })
      }).observe({ type: 'layout-shift', buffered: true })
      const view = new MutationObserver(() => {
        if (!window.frameTrace.tabs && document.querySelector('#root [data-shell="nav"] a[href]')) window.frameTrace.tabs = performance.now()
        if (!window.frameTrace.commit && document.querySelector('#root [data-testid="today-title"]')) window.frameTrace.commit = performance.now()
        if (window.frameTrace.tabs && window.frameTrace.commit) view.disconnect()
      })
      view.observe(document, { subtree: true, childList: true })
    })
    return await measure(page)
  } finally { await context.close() }
}

function screenshot(page, wide, name) {
  return page.screenshot({ clip: { x: 0, y: 0, width: wide ? 1280 : 390, height: wide ? 145 : 190 } }).then(async top => {
    if (wide) return writeFileSync(name, top)
    const bottom = await page.screenshot({ clip: { x: 0, y: 784, width: 390, height: 60 } })
    await sharp({ create: { width: 390, height: 250, channels: 3, background: '#fff' } })
      .composite([{ input: top, top: 0, left: 0 }, { input: bottom, top: 190, left: 0 }]).png().toFile(name)
  })
}

function navGeometry(locator) {
  return locator.evaluate(nav => {
    const dimensions = element => {
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return [...[rect.x, rect.y, rect.width, rect.height].map(number => Math.round(number * 64) / 64), style.color, style.backgroundColor, style.fontSize]
    }
    return { nav: dimensions(nav), tabs: [...nav.querySelectorAll('.dn-tab')].map(link => [link.getAttribute('href'), link.getAttribute('aria-current'), ...dimensions(link), ...dimensions(link.querySelector('.dn-label'))]) }
  })
}

try {
  const result = join(out, arm + '.jsonl')
  const first = !readdirSync(out).includes(arm + '.jsonl')
  for (let index = -1; index < Number(samples); index++) {
    for (const cpu of [1, 4]) await cold(cpu, false, async page => {
      const response = await page.goto(host + path, { waitUntil: 'commit' })
      assert.equal(response.status(), 200)
      await page.waitForFunction(() => window.frameTrace.commit && window.frameTrace.tabs && performance.getEntriesByName('first-contentful-paint').length)
      if (index < 0) return
      await page.waitForTimeout(1500)
      const timing = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0]
        const { commit, tabs, shifts, lcp } = window.frameTrace
        const duringHandoff = shifts.filter(shift => shift.time >= commit - 16 && shift.time <= commit + 500)
        return {
          fcp: performance.getEntriesByName('first-contentful-paint')[0].startTime - nav.responseEnd, lcp: lcp - nav.responseEnd,
          commit: commit - nav.responseEnd, tabs: tabs - nav.responseEnd, htmlBytes: nav.decodedBodySize,
          contentCls: duringHandoff.filter(shift => !shift.chrome).reduce((total, shift) => total + shift.value, 0),
          chromeCls: duringHandoff.filter(shift => shift.chrome).reduce((total, shift) => total + shift.value, 0),
        }
      })
      assert((await response.text()).includes(expected))
      assert(timing.htmlBytes > 0)
      if (arm === 'candidate') assert(timing.chromeCls === 0, JSON.stringify(timing))
      appendFileSync(result, JSON.stringify({ cpu, ...timing }) + '\n')
    })
  }
  if (first) {
    const proof = {}
    for (const wide of [false, true]) await cold(4, wide, async page => {
      const profile = wide ? 'wide' : 'phone'
      const target = path + (wide ? '/calendar' : '')
      let release
      const scripts = new Promise(done => { release = done })
      await page.route(url => url.pathname === expected, async route => { await scripts; await route.continue() })
      const response = await page.goto(host + target, { waitUntil: 'commit' })
      assert.equal(response.status(), 200)
      await page.waitForFunction(() => document.readyState !== 'loading')
      const staticNav = page.locator(`#${root} [data-shell="nav"]`)
      let before
      if (arm === 'candidate') {
        await staticNav.waitFor()
        await page.evaluate(() => document.fonts.ready.then(() => true))
        before = await navGeometry(staticNav)
        assert.equal(before.tabs.length, 5)
        assert.equal(before.tabs.filter(tab => tab[1] === 'page').length, 1)
      } else assert.equal(await staticNav.count(), 0)
      await screenshot(page, wide, join(out, `${arm}-${profile}-before-commit.png`))
      release()
      const live = page.locator('#root [data-shell="nav"]')
      await live.waitFor()
      if (!wide) await page.getByTestId('today-title').waitFor()
      await page.locator(`#${root}`).waitFor({ state: 'detached' })
      if (before) {
        const after = await navGeometry(live)
        assert.deepEqual(after, before, `${profile} chrome changed during handoff`)
      }
      await screenshot(page, wide, join(out, `${arm}-${profile}-after-commit.png`))
      const link = live.getByRole('link', { name: wide ? 'Today' : 'Calendar' })
      const destination = new URL(await link.getAttribute('href'), host)
      assert.equal(destination.pathname, wide ? path : path + '/calendar')
      await link.click()
      await page.waitForURL(destination.href, { waitUntil: 'commit' })
      proof[profile] = { metricsMatch: Boolean(before), tabNavigated: true }
    })
    if (arm === 'candidate') await cold(4, false, async page => {
      await page.route(url => url.pathname === expected, route => route.abort())
      await page.goto(host + path, { waitUntil: 'commit' })
      const link = page.locator(`#${root}`).getByRole('link', { name: 'Calendar' })
      const destination = new URL(await link.getAttribute('href'), host)
      assert.equal(destination.pathname, path + '/calendar')
      await link.click({ noWaitAfter: true })
      await page.waitForURL(destination.href, { waitUntil: 'commit' })
      proof.beforeBootTabNavigated = true
    })
    writeFileSync(join(out, arm + '-proof.json'), JSON.stringify(proof))
  }
} finally { await browser.close() }
