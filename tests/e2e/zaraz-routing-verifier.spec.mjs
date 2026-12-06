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
    if (origin !== location.origin) return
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
  parent.postMessage('debugger-ready', location.origin)
`

function siteScript(published) {
  return `
    const preview = document.cookie.split('; ').includes('qaPreview=active')
    const debug = document.cookie.split('; ').includes('zarazDebug=fixture-only')
    let frame
    let ready = false
    const queue = []
    addEventListener('message', event => {
      if (event.origin !== location.origin || event.data !== 'debugger-ready') return
      ready = true
      for (const packet of queue.splice(0)) frame.contentWindow.postMessage(packet, location.origin)
    })
    if (preview || debug) {
      frame = document.createElement('iframe')
      frame.src = preview || ${published} ? '/shared' : '/legacy'
      document.body.append(frame)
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
        if (ready) frame.contentWindow.postMessage(packet, location.origin)
        else queue.push(packet)
      },
    }
  `
}

for (const mode of ['preview', 'published']) {
  test(`checks ${mode} Zaraz packets in an isolated browser`, async ({ browser }) => {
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
            '/site.js': siteScript(mode === 'published'),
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
