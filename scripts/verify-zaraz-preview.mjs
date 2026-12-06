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
const siteCodes = {
  'blawby.com': 'bl',
  'cedar-legal.blawby.com': 'cl',
  'www.northcarolinalegalservices.org': 'nc',
  'www.paulchrisluke.com': 'pc',
}
const wait = 30_000

class CheckFailure extends Error {}

function check(ok, message) {
  if (!ok) throw new CheckFailure(message)
}

// Never echo Playwright's raw errors: they can include URLs, arguments or DOM.
function browserFailure(error) {
  const message = String(error?.message || '')
  const name = ['Error', 'TypeError', 'TimeoutError', 'RangeError', 'SyntaxError', 'TargetClosedError']
    .includes(error?.name) ? error.name : 'Error'
  const networkCode = message.match(/net::(ERR_(?:CERT_[A-Z_]+|NAME_NOT_RESOLVED|CONNECTION_(?:CLOSED|RESET|REFUSED|TIMED_OUT)|HTTP2_PROTOCOL_ERROR|ABORTED|TIMED_OUT|FAILED))\b/)
  if (networkCode) return `${name}, ${networkCode[1]}`
  const categories = [
    [/content security policy|unsafe-eval|refused to evaluate/i, 'content security policy'],
    [/context was destroyed|navigation|navigating/i, 'navigation'],
    [/frame.*detach|detached.*frame/i, 'detached frame'],
    [/target.*closed|page.*closed|context.*closed/i, 'closed browser target'],
    [/timeout|timed out/i, 'timeout'],
    [/strict mode violation/i, 'ambiguous locator'],
    [/is not a function|cannot read properties/i, 'unavailable browser API'],
    [/cookie/i, 'cookie operation'],
  ]
  return `${name}, ${categories.find(([pattern]) => pattern.test(message))?.[1] || 'browser operation'}`
}

const transientNavigation = error => /execution context was destroyed|frame (?:was|has been|got) detached/i.test(error.message)

async function readRuntimeConfig() {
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
  const settings = payload.result.settings || {}
  const trackPath = typeof settings.trackPath === 'string' && settings.trackPath.startsWith('/')
    && !settings.trackPath.startsWith('//') ? settings.trackPath : null
  return { key, trackPath, botThreshold: Number.isInteger(settings.botScoreThreshold) ? settings.botScoreThreshold : null }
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

function sameSiteFrame(frame, origin) {
  const url = frame.url()
  if (url === 'about:blank' || url === 'about:srcdoc') {
    return !!frame.parentFrame() && sameSiteFrame(frame.parentFrame(), origin)
  }
  try { return new URL(url).origin === origin } catch { return false }
}

async function locateDebugger(context, origin, milliseconds = 6000) {
  const deadline = Date.now() + milliseconds
  while (Date.now() < deadline) {
    for (const frame of context.pages().flatMap(page => page.frames())) {
      try {
        if (frame.isDetached() || !sameSiteFrame(frame, origin)) continue
        if (await frame.getByRole('option', { name: 'Blawby GA4', exact: true }).count() === 1
          || await frame.getByText(/^Server-side network request:/).count()
          || await frame.getByRole('heading', { name: 'Zaraz Debugger', exact: true }).count()) return frame
      } catch (error) {
        if (!transientNavigation(error)) throw error
      }
    }
    await delay(250)
  }
  return null
}

// Inspect only the named debugger elements exposed to Chromium accessibility.
// This also checks a vendor popup or a debugger hosted in a closed shadow root.
async function debuggerAccessibility(context, origin) {
  const result = { queried: 0, headings: 0, shared_sender: 0, shared_network_labels: 0 }
  for (const page of context.pages().filter(page => page.url().startsWith(origin + '/'))) {
    let session
    try {
      session = await context.newCDPSession(page)
      const { root } = await session.send('DOM.getDocument', { depth: 0 })
      for (const [field, name] of [
        ['headings', 'Zaraz Debugger'], ['shared_sender', 'Blawby GA4'],
        ['shared_network_labels', 'Server-side network request: Blawby GA4'],
      ]) {
        const { nodes } = await session.send('Accessibility.queryAXTree', { nodeId: root.nodeId, accessibleName: name })
        result[field] += nodes.filter(node => !node.ignored).length
      }
      result.queried++
    } catch { /* The debugger can run outside the accessible page tree. */ }
    finally { if (session) await session.detach().catch(() => {}) }
  }
  return result
}

// Decode strings as data only. Cloudflare may serialize the same collector URL
// into a JSON field, a quoted debugger line or an embedded script string.
// URI decoding is limited to encoded collector URLs to preserve dl parameters.
function collectorUrls(value, urls = new Set()) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectorUrls(item, urls)
    return urls
  }
  if (typeof value !== 'string') return urls
  let normalized = value
  for (let i = 0; i < 3; i++) {
    const previous = normalized
    normalized = normalized.replace(/\\+(?:u00|x)(2f|3a|26|3d|3f|22|27)/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\+([/"'])/g, '$1').replace(/&(?:amp|#38|#x26);/gi, '&')
      .replace(/https?%(?:25)*3a%(?:25)*2f%(?:25)*2f(?:[a-z0-9-]+(?:\.|%2e))*google-analytics(?:\.|%2e)com%(?:25)*2fg%(?:25)*2fcollect[^\s"'<>\\]*/gi, encoded => {
        try { return decodeURIComponent(encoded) } catch { return encoded }
      })
    if (normalized === previous) break
  }
  for (const match of normalized.matchAll(/https?:\/\/(?:[a-z0-9-]+\.)*google-analytics\.com\/g\/collect(?:\?[^\s"'<>\\]*)?/gi)) {
    const raw = match[0].replace(/[)\]},;]+$/, '')
    if (URL.canParse(raw)) urls.add(new URL(raw).href)
  }
  return urls
}

function requestHasEvent(body, event) {
  let text = body
  for (let i = 0; i < 3; i++) {
    if ((text.match(/[A-Za-z0-9_]+/g) || []).includes(event)) return true
    try {
      const decoded = decodeURIComponent(text)
      if (decoded === text) break
      text = decoded
    } catch { break }
  }
  return false
}

// A response alone does not establish completeness. The fallback independently
// checks the three corresponding network rows in the vendor accessibility tree.
function observeZaraz(page, host, fingerprint, canary, trackPath) {
  const origin = 'https://' + host
  const diagnostics = { track_http: {}, content_types: {}, json_responses: 0, responses_with_collector_text: 0, declared_collectors: 0,
    expected_collectors: 0, foreign_collectors: 0, missing_tid: 0, different_source: 0,
    canary_collectors: 0, page_views: 0, engagements: 0, provider_status: {},
    response_collectors: 0, correlated_responses: 0, different_event: 0, echoed_collectors: 0, ambiguous_responses: 0,
    response_expected: 0, response_foreign: 0, response_bad_source: 0, response_missing_tid: 0,
    response_unresolved_tid: 0, response_other_known_property: 0, response_unknown_property: 0,
    response_canaries: 0, response_page_views: 0, response_engagements: 0 }
  const pending = new Set()
  function countStatus(target, status) {
    if (Number.isInteger(status) && status >= 100 && status <= 599) target[status] = (target[status] || 0) + 1
  }
  function visit(obj) {
    if (!obj || typeof obj !== 'object') return
    const declaredRequest = [obj.title, obj.message, obj.label, obj.name, obj.type]
      .some(value => typeof value === 'string' && /^Server-side network request(?:\s*:|$)/i.test(value))
    if (!declaredRequest) {
      for (const item of Object.values(obj)) visit(item)
      return
    }
    const value = obj.request?.url ?? obj.url ?? obj.data?.request?.url ?? obj.data?.url ?? obj.details?.url
    if (typeof value !== 'string' || !URL.canParse(value)) return
    const url = new URL(value)
    if (url.protocol !== 'https:' || !/(^|\.)google-analytics\.com$/.test(url.hostname) || url.pathname !== '/g/collect') return
    diagnostics.declared_collectors++
    countStatus(diagnostics.provider_status, obj.response?.status ?? obj.request?.status ?? obj.status)
    const q = url.searchParams
    if (!q.get('tid')) diagnostics.missing_tid++
    else if (createHash('sha256').update(host + '\n' + q.get('tid')).digest('hex') === fingerprint) diagnostics.expected_collectors++
    else diagnostics.foreign_collectors++
    const source = q.get('dl')
    if (!source || !URL.canParse(source) || new URL(source).origin !== origin) diagnostics.different_source++
    if (q.get('en') === canary) diagnostics.canary_collectors++
    if (q.get('en') === 'page_view') diagnostics.page_views++
    if (q.get('en') === 'user_engagement') diagnostics.engagements++
  }
  async function examine(response) {
    const url = new URL(response.url())
    if (url.origin !== origin || response.request().method() !== 'POST') return
    if (!url.pathname.startsWith('/cdn-cgi/zaraz/') && (!trackPath || url.pathname !== trackPath)) return
    countStatus(diagnostics.track_http, response.status())
    const headers = response.headers()
    const mime = (headers['content-type'] || '').toLowerCase().split(';')[0].trim()
    const kind = ['application/json', 'text/plain', 'application/javascript', 'text/javascript', 'text/html'].includes(mime) ? mime : 'other'
    diagnostics.content_types[kind] = (diagnostics.content_types[kind] || 0) + 1
    if (!['application/json', 'text/plain'].includes(kind) || Number(headers['content-length']) > 512_000) return
    const bytes = await response.body()
    if (bytes.length > 512_000) return
    const text = bytes.toString('utf8')
    if (/google-analytics\.com.{0,10}g.{0,4}collect/i.test(text)) diagnostics.responses_with_collector_text++
    const data = JSON.parse(text)
    diagnostics.json_responses++
    visit(data)
    const targets = collectorUrls(data)
    diagnostics.response_collectors += targets.size
    if (targets.size !== 1) diagnostics.ambiguous_responses++
    const submitted = response.request().postData() || ''
    const echoed = collectorUrls(submitted).size > 0 || /google-analytics/i.test(submitted)
    if (echoed) diagnostics.echoed_collectors++
    for (const target of targets) {
      const url = new URL(target)
      const fields = url.searchParams
      const tid = fields.get('tid')
      const validId = url.protocol === 'https:' && fields.getAll('tid').length === 1 && tid
        && createHash('sha256').update(host + '\n' + tid).digest('hex') === fingerprint
      if (!tid) diagnostics.response_missing_tid++
      else if (!validId) {
        diagnostics.response_foreign++
        if (/\{\{|%7b%7b|\$lookup|^undefined$|^null$/i.test(tid)) diagnostics.response_unresolved_tid++
        else if (Object.entries(sites).some(([other, id]) => other !== host
          && createHash('sha256').update(other + '\n' + tid).digest('hex') === id)) diagnostics.response_other_known_property++
        else diagnostics.response_unknown_property++
      }
      else diagnostics.response_expected++
      const source = fields.get('dl')
      const validSource = fields.getAll('dl').length === 1 && source && URL.canParse(source) && new URL(source).origin === origin
      if (!validSource) diagnostics.response_bad_source++
      const event = fields.get('en')
      const submission = { [canary]: canary, page_view: 'blawby_native_pageview', user_engagement: 'user_engagement' }
      const expected = Object.hasOwn(submission, event) && fields.getAll('en').length === 1
      if (!expected) diagnostics.different_event++
      if (event === canary) diagnostics.response_canaries++
      if (event === 'page_view') diagnostics.response_page_views++
      if (event === 'user_engagement') diagnostics.response_engagements++
      // A request can contain codes or context beyond the event. Only the exact
      // expected QA event literal is relevant and the raw input stays in memory.
      if (!echoed && targets.size === 1 && expected && validSource && validId && requestHasEvent(submitted, submission[event])) {
        diagnostics.correlated_responses++
      }
    }
  }
  const listener = response => {
    const work = examine(response).catch(() => {})
    pending.add(work)
    void work.finally(() => pending.delete(work))
  }
  page.on('response', listener)
  return async (finish = true) => {
    if (finish) page.off('response', listener)
    await Promise.race([Promise.allSettled([...pending]), delay(2500)])
    return { ...diagnostics, pending_responses: pending.size }
  }
}

function completeProviderEvidence(observed, accessibility) {
  return accessibility.shared_sender === 1 && accessibility.shared_network_labels === 3
    && observed.track_http[200] === 3 && Object.keys(observed.track_http).length === 1
    && observed.json_responses === 3 && observed.response_collectors === 3 && observed.correlated_responses === 3
    && observed.response_canaries === 1 && observed.response_page_views === 1 && observed.response_engagements === 1
    && observed.pending_responses === 0 && observed.ambiguous_responses === 0 && observed.echoed_collectors === 0
}

async function availablePackets(frame) {
  if (!frame || !await frame.getByText(/^Server-side network request:/).count()) return []
  try {
    return await readPackets(frame)
  } catch (error) {
    if (error instanceof CheckFailure || error.name === 'TimeoutError') return null
    throw error
  }
}

function inspect(requests, host, fingerprint, qaLocation, canary) {
  let pageViews = 0
  let engagements = 0
  let canaries = 0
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
      if (params.get('en') === canary) canaries++
    }
  }
  check(pageViews <= 1 && engagements <= 1 && canaries <= 1, 'duplicate collector requests for a QA event')
  return { pageViews, engagements, canaries, collectors }
}

async function openVersion(context, host, key, method, phase) {
  const origin = `https://${host}`
  const qaLocation = new URL(origin)
  qaLocation.searchParams.set('blawby_zaraz_qa', randomUUID())
  const step = label => phase(`${method}: ${label}`)
  step('installing host-only QA cookies')
  const cookies = [
    { name: 'kc_analytics_consent', value: encodeURIComponent(JSON.stringify({ kc_analytics: true })) },
    { name: 'zarazDebug', value: key },
  ]
  // Cloudflare documents setting zarazDebug directly as the alternative to
  // zaraz.debug(). Install it before navigation for both modes. The preview
  // still selects its unpublished configuration using the official helper.
  await context.addCookies(cookies.map(cookie => ({ ...cookie, url: origin + '/', sameSite: 'Lax', secure: true })))
  step('opening a clean page')
  const page = await context.newPage()
  page.setDefaultTimeout(wait)
  step('navigating to the public site')
  const response = await page.goto(qaLocation.href, { waitUntil: 'domcontentloaded' })
  check(response && response.headers()['cf-mitigated'] !== 'challenge', 'site returned a Cloudflare challenge')
  check(response.ok(), `site returned HTTP ${response.status()}`)
  check(new URL(page.url()).origin === origin, 'site redirected off the verified origin')
  if (method === 'preview') {
    step('waiting for the preview helper')
    const deadline = Date.now() + wait
    let ready = false
    do {
      try {
        ready = await page.evaluate(() => typeof window.zaraz?.preview === 'function')
      } catch (error) {
        if (!transientNavigation(error)) throw error
      }
      if (!ready) await delay(150)
    } while (!ready && Date.now() < deadline)
    check(ready, 'Cloudflare preview helper did not become available')
    step('activating preview and waiting for reload')
    await Promise.all([page.waitForEvent('domcontentloaded', { timeout: wait }), page.evaluate(({ origin, key }) => {
      if (location.origin !== origin) throw new Error('origin changed')
      window.zaraz.preview(key)
    }, { origin, key }).catch(error => {
      if (!transientNavigation(error)) throw error
    })])
  }
  check(new URL(page.url()).origin === origin, 'mode activation left the verified origin')
  step('waiting for the public event API')
  const trackDeadline = Date.now() + wait
  let trackReady = false
  do {
    try {
      trackReady = await page.evaluate(() => typeof window.zaraz?.track === 'function')
    } catch (error) {
      if (!transientNavigation(error)) throw error
    }
    if (!trackReady) await delay(150)
  } while (!trackReady && Date.now() < trackDeadline)
  check(trackReady, 'Cloudflare event API did not become available')
  return { page, qaLocation }
}

async function checkSender(frame, mode) {
  const shared = frame.getByRole('option', { name: 'Blawby GA4', exact: true })
  const legacy = frame.getByRole('option', { name: /^Tenant GA4 \(/ })
  const deadline = Date.now() + wait
  do {
    const [one, previous] = await Promise.all([shared.count(), legacy.count()])
    if ((one === 1 && previous === 0) || (one === 0 && previous === Object.keys(sites).length)) {
      check(one === 1, 'the ' + mode + ' configuration still contains legacy GA4 senders')
      return
    }
    await delay(150)
  } while (Date.now() < deadline)
  throw new CheckFailure('debugger showed an unexpected GA4 sender configuration')
}

export async function audit(browser, host, fingerprint, key, mode, canary, settings = {}) {
  check(mode === 'preview' || mode === 'published', 'unknown verification mode')
  check(/^blwqa_\d{1,16}_\d{1,4}_[a-z]{2}$/.test(canary), 'invalid Realtime marker')
  const context = await browser.newContext()
  const method = mode === 'preview' ? 'preview' : 'debug'
  let stage = 'opening the chosen debugger'
  let finishObservation
  let session = {}
  try {
    const phase = action => { stage = action }
    const { page, qaLocation } = await openVersion(context, host, key, method, phase)
    // Production intentionally suppresses ordinary automated visits. Exercise the
    // configured Zaraz triggers explicitly, with a unique QA location, in preview.
    check(new URL(page.url()).searchParams.get('blawby_zaraz_qa') === qaLocation.searchParams.get('blawby_zaraz_qa'),
      'preview did not retain the QA location')
    const location = new URL(page.url())
    const origin = location.origin
    finishObservation = observeZaraz(page, host, fingerprint, canary, settings.trackPath)
    const cookies = await context.cookies(origin)
    session = {
      configured_bot_threshold: settings.botThreshold ?? null,
      debug_cookie_matches: cookies.some(cookie => cookie.name === 'zarazDebug' && cookie.value === key),
      preview_cookie_present: cookies.some(cookie => /zaraz.*preview|preview.*zaraz/i.test(cookie.name)),
      ...await page.evaluate(() => {
        const consent = window.zaraz?.consent
        const granted = consent?.APIReady && typeof consent.getAll === 'function' ? consent.getAll()?.kc_analytics : null
        return { consent_api_ready: Boolean(consent?.APIReady), analytics_consent: typeof granted === 'boolean' ? granted : null }
      }),
    }
    stage = 'submitting the GA4 Realtime marker'
    await timeout(page.evaluate(async ({ origin, canary }) => {
      if (location.origin !== origin) throw new Error('origin changed')
      await window.zaraz.track(canary, { page_location: location.href, blawby_qa: 'zaraz_routing' })
    }, { origin, canary }))
    console.log(JSON.stringify({ host, mode, canary, submitted: true }))
    stage = 'locating the Cloudflare debugger'
    let frame = await locateDebugger(context, origin)
    stage = 'reading the initial debugger packets'
    if (frame) await delay(2000)
    const existing = await availablePackets(frame)
    const baseline = inspect(existing || [], host, fingerprint, location, canary)
    stage = 'sending the labeled preview events'
    await timeout(page.evaluate(async ({ href, pageView, engagement }) => {
      if (location.href !== href) throw new Error('origin changed')
      const fields = { page_location: href, debug_mode: true, blawby_qa: 'zaraz_routing' }
      if (pageView) await window.zaraz.track('blawby_native_pageview', fields)
      if (engagement) await window.zaraz.track('user_engagement', { ...fields, engagement_time_msec: 1 })
    }, { href: location.href, pageView: !baseline.pageViews, engagement: !baseline.engagements }))
    console.log(JSON.stringify({ host, mode, page_view_submitted: !baseline.pageViews, engagement_submitted: !baseline.engagements }))
    if (!frame) {
      stage = 'locating the Cloudflare debugger'
      frame = await locateDebugger(context, origin, 3000)
    }
    check(new URL(page.url()).origin === origin, 'debugger left the verified origin')
    stage = 'reading the sender options'
    if (frame) {
      const shared = await frame.getByRole('option', { name: 'Blawby GA4', exact: true }).count()
      const legacy = await frame.getByRole('option', { name: /^Tenant GA4 \(/ }).count()
      if (shared || legacy) await checkSender(frame, mode)
      else frame = null
    }
    stage = 'reading the outgoing collector requests'
    let stableSince = Date.now()
    let previousCount = -1
    const deadline = Date.now() + wait
    while (frame && existing !== null && Date.now() < deadline) {
      const requests = await availablePackets(frame)
      if (!requests?.length) break
      const observed = inspect(requests, host, fingerprint, location, canary)
      if (requests.length !== previousCount) {
        previousCount = requests.length
        stableSince = Date.now()
      }
      if (Date.now() - stableSince >= 2500) {
        if (observed.pageViews === 1 && observed.engagements === 1 && observed.canaries === 1) {
          return { mode, evidence: 'debugger', page_views: 1, engagements: 1, canaries: 1,
            collector_requests_checked: observed.collectors, explicit_preview_events: 2 - baseline.pageViews - baseline.engagements }
        }
        break
      }
      await delay(400)
    }

    stage = 'correlating the vendor accessibility rows and provider receipts'
    await delay(2500)
    session.accessibility = await debuggerAccessibility(context, origin)
    const observed = await finishObservation(false)
    check(completeProviderEvidence(observed, session.accessibility),
      'Cloudflare debugger did not open or provide complete, independently correlated collector evidence')
    return { mode, evidence: 'provider_responses_and_accessibility', page_views: 1, engagements: 1, canaries: 1,
      collector_requests_checked: observed.response_collectors, explicit_preview_events: 2 - baseline.pageViews - baseline.engagements }
  } catch (error) {
    throw new CheckFailure(error instanceof CheckFailure ? `${stage}: ${error.message}` : `${stage}: ${browserFailure(error)}`)
  } finally {
    try {
      if (finishObservation) {
        const observed = await finishObservation()
        console.log(JSON.stringify({ host, mode, diagnostics: { ...session, ...observed } }))
        check(!observed.foreign_collectors && !observed.missing_tid && !observed.different_source
          && !observed.response_foreign && !observed.response_missing_tid && !observed.response_bad_source,
          'provider response reported conflicting collector routing')
      }
    } finally { await context.close() }
  }
}

async function main() {
  const mode = process.env.BLAWBY_ZARAZ_MODE || 'preview'
  check(mode === 'preview' || mode === 'published', 'unknown verification mode')
  const run = process.env.GITHUB_RUN_ID
  const attempt = process.env.GITHUB_RUN_ATTEMPT
  check(/^\d{1,16}$/.test(run) && /^\d{1,4}$/.test(attempt), 'GitHub Actions run identity unavailable')
  const { key, ...settings } = await readRuntimeConfig()
  const browserEnv = Object.fromEntries(['HOME', 'PATH', 'LANG', 'TMPDIR', 'LD_LIBRARY_PATH']
    .filter(name => process.env[name]).map(name => [name, process.env[name]]))
  const browser = await chromium.launch({ env: browserEnv })
  try {
    for (const [host, fingerprint] of Object.entries(sites)) {
      try {
        const canary = `blwqa_${run}_${attempt}_${siteCodes[host]}`
        const counts = await audit(browser, host, fingerprint, key, mode, canary, settings)
        console.log(JSON.stringify({ host, result: 'passed', ...counts }))
      } catch (error) {
        console.error(JSON.stringify({ host, mode, result: 'failed', reason: error instanceof CheckFailure ? error.message : 'browser operation failed' }))
        process.exitCode = 1
      }
    }
  } finally {
    await browser.close()
  }
}

if (import.meta.main) {
  main().catch(error => {
    console.error(error instanceof CheckFailure ? error.message : 'Preview verifier could not complete')
    process.exitCode = 1
  })
}
