import { createHash } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { audit } from '../../scripts/verify-zaraz-preview.mjs'

const host = 'analytics-fixture.invalid'
const origin = 'https://' + host
const stream = 'G-FIXTURE'
const expected = createHash('sha256').update(host + '\n' + stream).digest('hex')
const csp = "default-src 'none'; script-src 'self'; frame-src 'self'"

const panel = `
  const root = document.querySelector('#panel').attachShadow({ mode: 'open' })
  const shared = location.pathname === '/shared'
  const names = shared ? ['Blawby GA4'] : ['A', 'B', 'C', 'D'].map(n => 'Tenant GA4 (' + n + ')')
  root.innerHTML = '<h1>Zaraz Debugger</h1><select></select><main></main>'
  for (const name of names) root.querySelector('select').add(new Option(name))
  addEventListener('message', ({ origin, data }) => {
    if (origin !== location.origin || !data?.event) return
    const row = document.createElement('details')
    const summary = document.createElement('summary')
    summary.textContent = 'Server-side network request: Blawby GA4'
    const url = new URL('https://www.google-analytics.com/g/collect')
    url.searchParams.set('dl', data.href)
    url.searchParams.set('en', data.event)
    url.searchParams.set('tid', '${stream}')
    const fields = document.createElement('dl')
    const definition = document.createElement('dd')
    definition.textContent = url.href
    fields.append(definition)
    row.append(summary, fields)
    root.querySelector('main').append(row)
  })
  const owner = window.opener || parent
  owner.postMessage('debugger-ready', location.origin)
`

function siteScript(published, placement) {
  return `
    const preview = document.cookie.split('; ').includes('qaPreview=active')
    const debug = document.cookie.split('; ').includes('zarazDebug=fixture-only')
    let target
    let ready = false
    const queue = []
    addEventListener('message', event => {
      if (event.origin !== location.origin || event.data !== 'debugger-ready') return
      ready = true
      for (const packet of queue.splice(0)) target.postMessage(packet, location.origin)
    })
    if (preview || debug) {
      const panelPath = preview || ${published} ? '/shared' : '/legacy'
      if (${placement === 'popup'}) {
        target = window.open(panelPath, 'fixture-panel')
      } else {
        const frame = document.createElement('iframe')
        frame.src = panelPath
        document.body.append(frame)
        target = frame.contentWindow
      }
    }
    window.zaraz = {
      preview(key) {
        if (key !== 'fixture-only') throw Error('wrong fixture key')
        document.cookie = 'qaPreview=active; path=/'
        location.reload()
      },
      track(name, fields) {
        const event = name === 'blawby_native_pageview' ? 'page_view' : name
        const packet = { event, href: fields.page_location || location.href }
        if (ready) target.postMessage(packet, location.origin)
        else queue.push(packet)
      },
    }
  `
}

for (const [mode, placement] of [['preview', 'iframe'], ['published', 'iframe'], ['preview', 'popup']]) {
  test(`checks ${mode} Zaraz packets in a ${placement}`, async ({ browser }) => {
    const external = []
    const contexts = []
    const client = {
      async newContext() {
        const context = await browser.newContext()
        contexts.push(context)
        await context.route('**/*', async route => {
          const url = new URL(route.request().url())
          if (url.origin !== origin) {
            external.push(url.origin)
            await route.abort()
            return
          }
          const files = {
            '/': '<body><script src="/site.js"></script></body>',
            '/site.js': siteScript(mode === 'published', placement),
            '/shared': '<body><div id="panel"></div><script src="/panel.js"></script></body>',
            '/legacy': '<body><div id="panel"></div><script src="/panel.js"></script></body>',
            '/panel.js': panel,
          }
          const body = files[url.pathname]
          await route.fulfill({
            status: body ? 200 : 404,
            contentType: url.pathname.endsWith('.js') ? 'application/javascript' : 'text/html',
            headers: { 'Content-Security-Policy': csp },
            body: body || '',
          })
        })
        return context
      },
    }
    const result = await audit(client, host, expected, 'fixture-only', mode, 'blwqa_12345_1_qa')
    expect(result).toMatchObject({ mode, page_views: 1, engagements: 1, collector_requests_checked: 3 })
    expect(contexts).toHaveLength(1)
    expect(external).toEqual([])
  })
}

test('records redacted provider receipts when the debugger uses a closed shadow root', async ({ browser }) => {
  test.setTimeout(65_000)
  const marker = 'blwqa_12345_1_qa'
  const events = []
  const external = []
  const lines = []
  const client = {
    async newContext() {
      const context = await browser.newContext()
      await context.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== origin) {
          external.push(url.origin)
          await route.abort()
          return
        }
        if (request.method() === 'POST' && url.pathname === '/cdn-cgi/zaraz/t') {
          const { en, dl } = request.postDataJSON()
          events.push(en)
          const packet = new URL('https://www.google-analytics.com/g/collect')
          packet.search = new URLSearchParams({ en, dl, tid: stream, cid: 'private-fixture-client' }).toString()
          await route.fulfill({ json: { debug: [{
            title: 'Server-side network request: Blawby GA4',
            request: { url: packet.href, status: 204 },
          }] } })
          return
        }
        const script = url.pathname === '/site.js'
        const body = script
          ? `const panel = document.createElement('div')
            document.body.append(panel)
            panel.attachShadow({mode:'closed'}).innerHTML='<h1>Zaraz Debugger</h1><select><option>Blawby GA4</option></select>'
            window.zaraz = {
              preview() { location.reload() },
              track(name, props) {
                const en = name === 'blawby_native_pageview' ? 'page_view' : name
                return fetch('/cdn-cgi/zaraz/t', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ en, dl: props.page_location }) }).then(r => r.json())
              },
            }`
          : '<body><script src="/site.js"></script></body>'
        await route.fulfill({ body, contentType: script ? 'application/javascript' : 'text/html',
          headers: { 'Content-Security-Policy': csp + "; connect-src 'self'" } })
      })
      return context
    },
  }
  const log = console.log
  try {
    console.log = value => lines.push(String(value))
    await expect(audit(client, host, expected, 'fixture-only', 'preview', marker)).rejects.toThrow(/debugger did not open/)
  } finally {
    console.log = log
  }
  expect(events).toEqual([marker, 'page_view', 'user_engagement'])
  expect(external).toEqual([])
  const output = lines.map(line => JSON.parse(line)).find(line => line.diagnostics)
  expect(output?.diagnostics).toMatchObject({
    debug_cookie_matches: true,
    track_http: { 200: 3 }, json_responses: 3, declared_collectors: 3, expected_collectors: 3,
    foreign_collectors: 0, missing_tid: 0, different_source: 0,
    canary_collectors: 1, page_views: 1, engagements: 1, provider_status: { 204: 3 },
  })
  expect(output.diagnostics.accessibility.queried).toBeGreaterThan(0)
  expect(output.diagnostics.accessibility.headings).toBeGreaterThan(0)
  for (const privateValue of [stream, 'fixture-only', 'private-fixture-client', 'google-analytics.com', 'blawby_zaraz_qa=']) {
    expect(lines.join('\n')).not.toContain(privateValue)
  }
})
