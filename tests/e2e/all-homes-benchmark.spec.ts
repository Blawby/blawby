import { execFileSync } from 'node:child_process'
import { writeFile, access, readFile } from 'node:fs/promises'
import { devices, expect, test, type Locator, type Page, type Response } from '@playwright/test'
import { E2E_ADMIN_ID } from '../../config/development-auth-fixtures'
import { calendarHomesOperation, DASHBOARD_PAYLOAD_ELEMENT, type DashboardPage } from '../../shared/dashboard-first-paint'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen'
import { layoutDocumentSchema } from '../../shared/dashboard-layout'
import { resolveDashboardLevels } from '../../shared/dashboard-route'
import { stayGuestFirstName } from '../../shared/bookings'
import { brotliCompressSync } from 'node:zlib'
import { authRequestHeaders, loginAs } from './helpers/auth'
import { localSql, readLocalTenant } from './test-env'
import { mcpRequest, publishOwnHostProfile } from './helpers/mcp'
import { addLocalDays } from '../../utils/timezone'
import { seededTenant } from './seed/manifest'

const payloadTag = new RegExp(`(<script type="application/json" id="${DASHBOARD_PAYLOAD_ELEMENT}">)([^<]*)(</script>)`)

async function timeTap(page: Page, button: Locator, pane: string, content: string, text?: string, touch = false) {
  await button.evaluate((element, target) => {
    Reflect.deleteProperty(window, 'calendarArrival')
    element.addEventListener(target.touch ? 'pointerdown' : 'click', () => {
      const activation = performance.now()
      performance.mark('all-homes-editor-activation')
      let placeholder = false
      let paneMounted = false
      const inView = (node: Element) => {
        const box = node.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight
          && getComputedStyle(node).visibility === 'visible'
      }
      const frame = () => {
        const panel = document.querySelector(target.pane)
        if (panel && !paneMounted) {
          performance.mark('all-homes-editor-pane')
          paneMounted = true
        }
        const busy = panel?.querySelector('[role="progressbar"]')
        if (busy && inView(busy)) placeholder = true
        const ready = [...panel?.querySelectorAll(target.content) ?? []].find(node =>
          (!target.text || node.textContent?.includes(target.text)) && inView(node))
        if (ready) {
          performance.mark('all-homes-editor-visible')
          Object.defineProperty(window, 'calendarArrival', { configurable: true, value: { visible: performance.now() - activation, placeholder } })
        }
        else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }, { once: true, capture: true })
  }, { pane, content, text, touch })
  if (touch) await button.tap()
  else await button.click()
  await page.waitForFunction(() => Boolean(Reflect.get(window, 'calendarArrival')), undefined, { polling: 100, timeout: 15_000 })
  return page.evaluate(() => Reflect.get(window, 'calendarArrival') as { visible: number; placeholder: boolean })
}

// The browser's zone, behind the UTC date on the runner's early-morning clock, so the reader's today is not the business's, which the grid opens on.
const READER_TIMEZONE = 'America/Los_Angeles'
// The benchmark workflow copies this spec into staging's checkout, so it imports only what both arms have: the reader's zone cookie is
// named here as shared/calendar-date.ts names it, and a baseline that does not read it ignores it.
const VIEWER_TIMEZONE_COOKIE = 'blawby_timezone'
const arm = process.env.ALL_HOMES_BENCHMARK_ARM
const turns = process.env.ALL_HOMES_BENCHMARK_TURNS
test.skip(!arm, 'Run the All Homes benchmark on its dedicated CI runner')
test.use({ channel: 'chromium', trace: 'off' })

test('All Homes cold mount, horizontal scroll and night selection', async ({ browser, request, baseURL }, info) => {
  test.skip(process.env.DOCUMENT_BENCHMARK === '1', 'Document timing uses the request-only journey')
  const pair = info.repeatEachIndex
  const traced = pair === 10
  // The diagnostic pair profiles every cold navigation. A turn waits up to the whole of its predecessor's run, then runs its own.
  const run = traced ? 360_000 : 240_000
  test.setTimeout(2 * run)
  // Arms alternate which goes first in a pair, so neither always reads right after the other's turn.
  const order = (index: number) => index % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']
  const predecessor = arm === order(pair)[1] ? `${order(pair)[0]}-${pair}` : pair ? `${order(pair - 1)[1]}-${pair - 1}` : undefined
  if (turns && predecessor) {
    await expect.poll(async () => {
      try { await access(`${turns}/${predecessor}`); return true } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw cause
      }
    }, { timeout: run, intervals: [200] }).toBe(true)
  }
  const tenant = seededTenant('lodging')
  await loginAs(request, baseURL!, undefined, tenant.organizationId)
  if (pair === 0) await publishOwnHostProfile(request, baseURL!, tenant.organizationId, 'Host')
  const publication = await mcpRequest(request, baseURL!, { method: 'tools/call', toolName: 'list_products', args: { organization_id: tenant.organizationId, kind: 'stay', published_only: true } })
  expect(publication.status()).toBe(200)
  const published = (await publication.json() as { result: { structuredContent: { products: Array<{ id: string; slug: string }> } } }).result.structuredContent.products
  const fixture = Object.keys(tenant.products).filter(key => /^cabin-/.test(key)).sort().map(key => tenant.products[key]!)
  const publicHome = published.find(home => fixture.some(item => item.id === home.id))
  expect(publicHome, `the 64-home fixture has an existing published home: ${JSON.stringify(published)}`).toBeDefined()
  const path = `/dashboard/${tenant.slug}/calendar`
  // The documents are read in the browser's zone, and its pages carry the zone the dashboard stores for a returning reader.
  const readerZone = { 'x-blawby-timezone': READER_TIMEZONE }
  const read = await request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path, pagination: 'grid' }, headers: readerZone })
  expect(read.status()).toBe(200)
  const operation = catalogScreenDocumentSchema.parse(await read.json()).business_calendar?.operation
  if (operation?.kind !== 'inventory' || !operation.scope) throw new Error('The fixture requires a calendar inventory document')
  const { all_homes: { viewport: { anchor } }, all_homes_window: inventory } = operation.scope
  expect(inventory.pagination?.total).toBe(64)
  if (pair === 0 && arm === 'candidate') {
    await writeFile(info.outputPath('calendar-viewport.json'), JSON.stringify(operation.scope.all_homes))
  }
  // API measurements share each interleaved turn, before browser profiling.
  const samples = []
  // Five units, each a home paired with one holding no reservation: homes with reservations on the same nights cannot share availability.
  const reserved = new Set<string>()
  for (let cursor: string | null = null, more = true; more;) {
    const page = await mcpRequest(request, baseURL!, { method: 'tools/call', toolName: 'list_product_bookings', args: { organization_id: tenant.organizationId, unit: 'nights', limit: 100, ...(cursor ? { cursor } : {}) } })
    expect(page.status()).toBe(200)
    const { bookings, page_info } = (await page.json() as { result: { structuredContent: { bookings: Array<{ product_id: string; status: string }>; page_info: { has_more: boolean; next_cursor: string | null } } } }).result.structuredContent
    for (const booking of bookings) if (booking.status !== 'cancelled') reserved.add(booking.product_id)
    cursor = page_info.next_cursor; more = page_info.has_more
  }
  const leads = [...fixture.filter(home => home.id === publicHome!.id), ...fixture.filter(home => home.id !== publicHome!.id)].slice(0, 5)
  const partners = fixture.filter(home => !reserved.has(home.id) && !leads.includes(home)).slice(0, 5)
  const grouped = leads.flatMap((home, index) => [home, partners[index]!].filter(Boolean))
  expect(grouped).toHaveLength(10)
  for (const cohort of ['separate', 'five-units'] as const) {
    const unitsConfigured = cohort === 'five-units'
    for (let index = 0; index < grouped.length; index += 2) {
      const save = await request.patch(`/api/dashboard/stay-homes/${grouped[index]!.id}`, { params: { org: tenant.slug }, headers: authRequestHeaders(baseURL!), data: { unit_with_product_id: unitsConfigured ? grouped[index + 1]!.id : null } })
      expect(save.status(), await save.text()).toBe(200)
    }
    const to = addLocalDays(anchor, 30)
    const routes = [
      ['all-homes', '/api/dashboard/bookings/calendar', { view: 'screen', path, pagination: 'grid' }],
      ['today', '/api/dashboard/today', { org: tenant.slug, range: 'today', document: 'true' }],
      ['reservations', '/api/dashboard/bookings', { org: tenant.slug, unit: 'nights', from: anchor, to }],
    ] as const
    // Both arms read every surface once before recording, so no recorded read follows a unit write directly.
    for (const [, route, params] of routes) expect((await request.get(route, { params })).status()).toBe(200)
    expect((await readLocalTenant(request, tenant.slug, `/api/public/products/${publicHome!.slug}/availability?from=${anchor}&to=${to}`)).status()).toBe(200)
    for (const [surface, route, params] of routes) {
      const response = await request.get(route, { params })
      expect(response.status(), await response.text()).toBe(200)
      samples.push({ cohort, units_configured: unitsConfigured, surface, wall_ms: Number(response.headers()['x-total-duration-ms']), d1_ms: Number(response.headers()['x-d1-duration-ms']), statements: Number(response.headers()['x-d1-query-count']), round_trips: Number(response.headers()['x-d1-round-trip-count']), rows_read: Number(response.headers()['x-d1-rows-read']) })
    }
    const response = await readLocalTenant(request, tenant.slug, `/api/public/products/${publicHome!.slug}/availability?from=${anchor}&to=${to}`)
    expect(response.status(), await response.text()).toBe(200)
    samples.push({ cohort, units_configured: unitsConfigured, surface: 'public-availability', wall_ms: Number(response.headers()['x-total-duration-ms']), d1_ms: Number(response.headers()['x-d1-duration-ms']), statements: Number(response.headers()['x-d1-query-count']), round_trips: Number(response.headers()['x-d1-round-trip-count']), rows_read: Number(response.headers()['x-d1-rows-read']) })
  }
  for (const sample of samples) {
    expect(Number.isFinite(sample.wall_ms)).toBe(true)
    expect(Number.isFinite(sample.d1_ms)).toBe(true)
    expect(sample.statements).toBeGreaterThan(0)
    expect(sample.round_trips).toBe(1)
  }
  await writeFile(info.outputPath(`api-${arm}.json`), JSON.stringify({ arm, pair, traced, samples }))
  const refreshed = await request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path, pagination: 'grid' }, headers: readerZone })
  expect(refreshed.status()).toBe(200)
  const currentOperation = catalogScreenDocumentSchema.parse(await refreshed.json()).business_calendar?.operation
  if (currentOperation?.kind !== 'inventory' || !currentOperation.scope) throw new Error('The current fixture calendar is missing')
  const currentInventory = currentOperation.scope.all_homes_window
  // A run can cross midnight, and the grid then opens a day later: the night and the stay it measures are on both.
  const nextAnchor = addLocalDays(anchor, 1)
  // Its date is fixed and its home is the first one free then: a later night can be past the days a phone draws, and is never there to tap.
  const cabin = currentInventory.homes.find(row => row.nights.some(day => day.date === nextAnchor && day.available && !day.closed && !day.booking_id))
  if (!cabin) throw new Error('The fixture needs a home available on the night after the opening day')
  const cellId = `night-${cabin.home.product_id}-${nextAnchor}`
  const stay = currentInventory.bookings.find(stay => stay.to && stay.check_in_date <= anchor && stay.check_out_date > nextAnchor)
  if (!stay?.to || !stay.guest_name) throw new Error('The fixture requires a visible reservation with a guest')
  const reservePane = resolveDashboardLevels(stay.to).at(-1)!.id
  const storageState = await request.storageState()
  storageState.origins.push({ origin: baseURL!, localStorage: [{ name: `blawby.notification-offer.${E2E_ADMIN_ID}`, value: 'true' }] })
  storageState.cookies.push({ name: VIEWER_TIMEZONE_COOKIE, value: encodeURIComponent(READER_TIMEZONE), domain: new URL(baseURL!).hostname, path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' })

  for (const width of [375, 1280]) for (const cpu of (pair % 2 ? [4, 1] : [1, 4])) {
    const options = {
      ...(width === 375 && devices['Pixel 7']),
      baseURL, storageState, viewport: { width, height: width === 375 ? 812 : 900 },
      isMobile: width === 375, hasTouch: width === 375, deviceScaleFactor: 1,
      timezoneId: READER_TIMEZONE,
    }
    const context = await browser.newContext(options)
    try {
      await context.addInitScript(({ payloadId, traced, homes }) => {
        const parse = JSON.parse
        JSON.parse = function (text, reviver) {
          if (typeof text !== 'string' || !text.startsWith('{"app_words":')) return parse.call(JSON, text, reviver)
          performance.mark('all-homes-inline-decode-start')
          const value = parse.call(JSON, text, reviver)
          JSON.parse = parse
          performance.mark('all-homes-inline-decode-end')
          return value
        }
        let layoutShift = 0
        new PerformanceObserver(list => {
          for (const item of list.getEntries() as Array<PerformanceEntry & { hadRecentInput: boolean; value: number }>) {
            if (!item.hadRecentInput) layoutShift += item.value
          }
        }).observe({ type: 'layout-shift', buffered: true })
        const staticFrame = new MutationObserver(() => {
          const row = document.querySelector('[data-calendar-frame]:not([data-calendar-fonts]) [data-first-calendar] [data-calendar-home]')
          if (!row) return
          staticFrame.disconnect()
          requestAnimationFrame(() => {
            if (row.isConnected) performance.mark('all-homes-static-row')
          })
        })
        staticFrame.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-calendar-fonts'] })
        Object.defineProperty(window, 'calendarLayoutShift', { get: () => layoutShift })
        const inventory = new Set(homes)
        const nodes: Node[] = []
        const cells = new Set<Element>()
        let target: Element | undefined
        let initialGrid: HTMLElement | undefined
        const visibility = new IntersectionObserver(entries => {
          const entry = entries.find(entry => entry.target === target && entry.isIntersecting && entry.intersectionRatio > 0)
          const grid = target?.closest<HTMLElement>('[data-testid="all-homes-grid"]')
          if (!entry || !grid) return
          visibility.disconnect()
          mount.disconnect()
          performance.mark('all-homes-first-row-rendered', { startTime: entry.time })
          requestAnimationFrame(() => performance.mark('all-homes-first-row-presented'))
          if (!traced) return
          // Collect geometry only after the paint probe in traced samples.
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const clip = grid.getBoundingClientRect()
            const scroller = grid.closest('[data-testid="all-homes-date-scroll"]')!.getBoundingClientRect()
            const homeEdge = target!.getBoundingClientRect().right
            const left = Math.max(clip.left, scroller.left, 0)
            const right = Math.min(clip.right, scroller.right, innerWidth)
            const top = Math.max(clip.top, entry.rootBounds?.top ?? 0)
            const bottom = Math.min(clip.bottom, entry.rootBounds?.bottom ?? innerHeight)
            const counts = { cells: 0, offscreenCells: 0, nodes: 0, offscreenNodes: 0, text: 0, offscreenText: 0 }
            const range = document.createRange()
            for (const node of nodes) {
              const text = node.nodeType === Node.TEXT_NODE
              if (text) range.selectNodeContents(node)
              const rect = text ? range.getBoundingClientRect() : (node as Element).getBoundingClientRect()
              const shown = rect.width > 0 && rect.height > 0 && rect.right > left && rect.left < right && rect.bottom > top && rect.top < bottom
              counts.nodes++
              if (!shown) counts.offscreenNodes++
              if (text) { counts.text++; if (!shown) counts.offscreenText++ }
              if (node instanceof Element && cells.has(node)) {
                counts.cells++
                if (!shown || rect.right <= homeEdge) counts.offscreenCells++
              }
            }
            performance.mark('all-homes-grid-counts', { detail: counts })
          }))
        })
        const mount = new MutationObserver(() => {
          const grid = document.querySelector<HTMLElement>('[data-testid="all-homes-grid"]')
          const home = grid?.querySelector(`[aria-label="${CSS.escape(homes[0]!)}"]`)
          if (!grid || !home) return
          if (!initialGrid) {
            initialGrid = grid
            performance.mark('all-homes-grid-commit')
            if (traced) {
              const walker = document.createTreeWalker(grid, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                nodes.push(node)
                if (!(node instanceof Element) || !inventory.has(node.getAttribute('aria-label') ?? '')) continue
                const row = node.parentElement?.previousElementSibling
                for (const cell of row?.children ?? []) {
                  const id = cell.getAttribute('data-testid')
                  if (!id?.startsWith('stay-') && !id?.startsWith('stays-more-')) cells.add(cell)
                }
              }
            }
          }
          if (target === home) return
          if (target) visibility.unobserve(target)
          target = home
          visibility.observe(target)
        })
        const inline = new MutationObserver(() => {
          if (!document.getElementById(payloadId)) return
          performance.mark('all-homes-inline-element')
          inline.disconnect()
        })
        inline.observe(document, { childList: true, subtree: true })
        mount.observe(document, { childList: true, subtree: true, characterData: true })
        document.addEventListener('load', event => {
          const script = event.target
          if (script instanceof HTMLScriptElement && /\/entry-[a-f0-9]+\.js$/.test(script.src)) {
            performance.mark('all-homes-entry-evaluated')
          }
        }, true)
        window.addEventListener('dashboard-frame-commit', () => performance.mark('all-homes-app-commit'), { once: true })
        const pane = new MutationObserver(() => {
          if (!document.getElementById('dashboard-panel-org-calendar')) return
          performance.mark('all-homes-route-pane')
          pane.disconnect()
        })
        pane.observe(document, { childList: true, subtree: true })
      }, { payloadId: DASHBOARD_PAYLOAD_ELEMENT, traced, homes: inventory.homes.map(row => row.home.internal_name) })
      const page = await context.newPage()
      const browserErrors: string[] = []
      page.on('pageerror', error => browserErrors.push(error.message))
      const cdp = await context.newCDPSession(page)
      await cdp.send('Network.enable')
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu })
      const events: unknown[] = []
      const traceComplete = traced ? new Promise<void>(resolve => cdp.once('Tracing.tracingComplete', () => resolve())) : undefined
      if (traced) {
        cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value))
        await cdp.send('Tracing.start', { categories: 'toplevel,devtools.timeline,blink.user_timing,loading,disabled-by-default-v8.cpu_profiler' })
      }
      const response = await page.goto(path, { waitUntil: 'commit' })
      expect(response?.status()).toBe(200)
      expect(response?.headers()['x-d1-round-trip-count']).toBe('1')
      await expect.poll(() => page.evaluate(traced => Boolean(performance.getEntriesByName(
        traced ? 'all-homes-grid-counts' : 'all-homes-first-row-presented',
      ).length), traced), { timeout: 15_000 }).toBe(true).catch(async (error: unknown) => {
        const diagnostics = await page.evaluate(() => performance.getEntriesByType('mark').map(mark => mark.name))
        throw new Error(JSON.stringify({ width, cpu, browserErrors, marks: diagnostics }), { cause: error })
      })
      const html = await response!.body()
      const htmlBytes = { decoded: html.length, brotli: brotliCompressSync(html).length }
      const timings = await page.evaluate(() => {
        const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
        return {
          htmlEnd: navigation.responseEnd, htmlBytes: navigation.decodedBodySize,
          cls: Reflect.get(window, 'calendarLayoutShift') as number,
          inlineBytes: document.getElementById('dashboard-payload')?.textContent?.length,
          marks: performance.getEntriesByType('mark').map(entry => ({ name: entry.name, at: entry.startTime, detail: (entry as PerformanceMark).detail })),
          paints: performance.getEntriesByType('paint').map(entry => ({ name: entry.name, at: entry.startTime })),
          resources: (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map(entry => ({
            name: new URL(entry.name).pathname, query: new URL(entry.name).search, start: entry.startTime, end: entry.responseEnd,
            compressed: entry.encodedBodySize, decoded: entry.decodedBodySize,
          })),
        }
      })
      expect(timings.inlineBytes).toBeGreaterThan(0)
      expect(timings.resources.filter(entry => entry.name === '/api/dashboard/bookings/calendar' && entry.query.includes('unit=nights'))).toEqual([])
      if (pair === 0 && cpu === 1) {
        await page.evaluate(() => document.fonts.ready.then(() => true))
        await page.screenshot({ path: info.outputPath(`calendar-${arm}-${width}.png`) })
      }

      const cell = page.getByTestId(cellId)
      await cell.evaluate(element => {
        element.addEventListener('click', () => {
          performance.mark('all-homes-tap')
          const edit = new MutationObserver(() => {
            const button = [...document.querySelectorAll('button, [role=button]')].find(item => item.textContent?.trim() === 'Edit selected nights')
            if (!button) return
            edit.disconnect()
            performance.mark('all-homes-edit-commit')
            requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('all-homes-edit-presented')))
          })
          edit.observe(document, { subtree: true, childList: true })
        }, { capture: true, once: true })
      })
      await cell.click()
      await expect(page.getByRole('button', { name: 'Edit selected nights', exact: true })).toBeVisible()
      await page.waitForFunction(() => performance.getEntriesByName('all-homes-edit-presented').length === 1, undefined, { polling: 250, timeout: 15_000 })
      const { tap, tapPresented } = await page.evaluate(() => ({
        tap: performance.measure('all-homes-edit', 'all-homes-tap', 'all-homes-edit-commit').duration,
        tapPresented: performance.measure('all-homes-edit-paint', 'all-homes-tap', 'all-homes-edit-presented').duration,
      }))
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      const horizontal = page.getByTestId('all-homes-date-scroll')
      const box = await horizontal.boundingBox()
      if (!box) throw new Error('The date scroller is missing')
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2)
      await horizontal.evaluate(element => {
        const before = element.scrollLeft
        const timestamps: number[] = []
        const longFrames: Array<{ name: string; startTime: number; duration: number }> = []
        const observer = new PerformanceObserver(list => longFrames.push(...list.getEntries().map(({ name, startTime, duration }) => ({ name, startTime, duration }))))
        observer.observe({ type: 'long-animation-frame' })
        observer.observe({ type: 'longtask' })
        let id = 0
        let previous = 0
        let first = 0
        let last = 0
        const frame = (time: number) => { timestamps.push(time); id = requestAnimationFrame(frame) }
        id = requestAnimationFrame(frame)
        element.addEventListener('wheel', () => {
          last = performance.now()
          if (first) return
          first = last
          previous = timestamps.findLast(time => time < first) ?? first
        }, { passive: true })
        Object.defineProperty(window, 'benchmarkScroll', { value: async () => {
          await new Promise(resolve => setTimeout(resolve, 140))
          cancelAnimationFrame(id)
          observer.disconnect()
          const end = timestamps.find(time => time > last + 70) ?? timestamps.at(-1)!
          const frames = timestamps.filter(time => time >= previous && time <= end)
          return {
            moved: element.scrollLeft - before,
            intervals: frames.slice(1).map((time, i) => time - frames[i]!),
            longFrames: longFrames.filter(frame => frame.startTime < end && frame.startTime + frame.duration > first),
          }
        } })
      })
      // Give the rAF sampler an initial frame, then use only browser input during the gesture.
      await new Promise(resolve => setTimeout(resolve, 50))
      for (let step = 0; step < 16; step++) {
        await page.mouse.wheel(22, 0)
        await new Promise(resolve => setTimeout(resolve, 32))
      }
      const scroll = await page.evaluate(() => {
        const sample = window as unknown as { benchmarkScroll: () => Promise<{ moved: number; intervals: number[]; longFrames: unknown[] }> }
        return sample.benchmarkScroll()
      })
      expect(scroll.moved).toBeGreaterThan(0)
      expect(scroll.intervals.length).toBeGreaterThan(1)
      if (traceComplete) {
        await cdp.send('Tracing.end')
        await traceComplete
        await writeFile(info.outputPath(`trace-${arm}-${width}-${cpu}.json`), JSON.stringify({ traceEvents: events }))
      }
      const editors: Record<string, unknown> = {}
      {
        const cold = async (name: string, measure: (page: Page) => Promise<unknown>, observe?: (page: Page) => () => Promise<void>) => {
          const fresh = await browser.newContext(options)
          try {
            const page = await fresh.newPage()
            const session = await fresh.newCDPSession(page)
            await session.send('Network.enable')
            await session.send('Network.setCacheDisabled', { cacheDisabled: true })
            await session.send('Emulation.setCPUThrottlingRate', { rate: cpu })
            const events: unknown[] = []
            const finished = traced ? new Promise<void>(resolve => session.once('Tracing.tracingComplete', () => resolve())) : undefined
            if (traced) {
              session.on('Tracing.dataCollected', ({ value }) => events.push(...value))
              await session.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,loading,disabled-by-default-v8.cpu_profiler' })
            }
            try {
              const afterCold = observe?.(page)
              await page.goto(path, { waitUntil: 'commit' })
              const result = await measure(page)
              await afterCold?.()
              return result
            } finally {
              if (finished) {
                await session.send('Tracing.end')
                await finished
                await writeFile(info.outputPath(`editor-${arm}-${width}-${cpu}-${name}.json`), JSON.stringify({ traceEvents: events }))
              }
            }
          } finally {
            await fresh.close()
          }
        }
        editors.reservation = await cold('reservation', page => timeTap(page, page.getByTestId(`stay-${stay.booking_id}`), '#dashboard-panel-' + reservePane,
          ':is(h2,[role="heading"][aria-level="2"])', stayGuestFirstName(stay.guest_name) ?? undefined))
        editors.selectedNights = await cold('selected-nights', async page => {
          await page.getByTestId(cellId).click()
          return timeTap(page, page.getByRole('button', { name: 'Edit selected nights', exact: true }), '#dashboard-panel-stay-nights',
            ':is([data-testid="catalog-night-price"], [data-testid="dashboard-menu-night-price"]):is(a,[role="link"])')
        })
        editors.listing = await cold('listing', async page => {
          await page.locator('#root').getByRole('link', { name: 'Catalog', exact: true }).click()
          const tile = page.locator('#dashboard-panel-catalog').getByTestId(`selector-item-${cabin.home.product_id}`)
          return timeTap(page, tile, '#dashboard-panel-product',
            '[data-testid="catalog-name"]')
        })
        const phone = width === 375
        const tab = async (page: Page, name: string, pane: string, content: string, title?: string) => {
          await expect(page.getByTestId(cellId)).toBeVisible()
          return timeTap(page, page.locator('#root').getByRole('link', { name, exact: true }), pane, content, title, phone)
        }
        const todayPath = `/dashboard/${encodeURIComponent(tenant.slug)}`
        const messagesDocument = new URL(resolveDashboardLevels(`${todayPath}/messages`).at(-1)!.documentPath, baseURL).href
        editors.today = await cold('tab-today', page => tab(page, 'Today', '#dashboard-panel-today', '[data-testid="today-title"]'), page => {
          let preload: Response | undefined
          // The source page's idle read of Messages is cancelled when the tap leaves it; the read that finished is the one Today holds.
          if (!phone) page.on('requestfinished', request => {
            if (request.url() === messagesDocument && request.method() === 'GET') void request.response().then(response => { preload ??= response ?? undefined })
          })
          return async () => {
            await expect(page).toHaveURL(new URL(todayPath, baseURL).href)
            const messages = page.locator('#root').getByRole('link', { name: 'Messages', exact: true })
            if (!phone) {
              await messages.hover()
              await expect.poll(() => preload !== undefined, { message: 'Messages screen document preload', timeout: 15_000 }).toBe(true)
              expect(preload!.status()).toBe(200)
              expect(layoutDocumentSchema.parse(await preload!.json()).screen.title).toBe('Messages')
              await expect(page).toHaveURL(new URL(todayPath, baseURL).href)
            }
            editors[phone ? 'coldMessages' : 'warmMessages'] = await timeTap(page, messages,
              '#dashboard-panel-organization-messages', '[data-testid="inbox-title"]:is(h1,h2,[role="heading"])', 'Messages', phone)
          }
        })
        if (phone) {
          editors.messages = await cold('tab-messages', page => tab(page, 'Messages', '#dashboard-panel-organization-messages',
            ':is(h1,h2,[role="heading"])', 'Messages'))
        }
      }
      if (pair === 0 && cpu === 1) {
        await page.route(path, async route => {
          const response = await route.fetch()
          const source = await response.text()
          if (!payloadTag.test(source)) throw new Error('The calendar navigation omitted its inline document')
          const body = source.replace(payloadTag, (_tag, open: string, json: string, close: string) => {
            const payload = JSON.parse(json) as DashboardPage
            const calendar = Object.values(payload.paint?.documents ?? {}).map(calendarHomesOperation).find(operation => operation?.scope)
            const row = calendar?.scope?.all_homes_window.homes.find(row => row.home.product_id === cabin.home.product_id)
            const sample = row?.nights.find(day => day.date === nextAnchor)
            if (!sample) throw new Error('The crop night is outside the opening dates')
            // Exercise the same populated cell with provider-owned display state in both arms.
            sample.channel = { state: 'needs_review', detail: 'Calendar update needs review' }
            return open + JSON.stringify(payload).replaceAll('<', '\\u003c') + close
          })
          await route.fulfill({ response, body })
        }, { times: 1 })
        await page.goto(path)
        await expect(cell.getByTestId('stay-homes-channel-needs_review')).toBeVisible()
        await page.evaluate(() => document.fonts.ready.then(() => true))
        await cell.screenshot({ path: info.outputPath(`channel-${arm}-${width}.png`) })
      }
      const output = info.outputPath(`calendar-${arm}-${width}-${cpu}.json`)
      await writeFile(output, JSON.stringify({ arm, pair, width, cpu, traced, timings, htmlBytes, tap, tapPresented, scroll, editors }))
    } finally {
      await context.close()
    }
  }
  if (turns) await writeFile(`${turns}/${arm}-${pair}`, '')
})


test('Today, reservation, selected nights and next homes timing', async ({ request, baseURL }, info) => {
  test.skip(process.env.DOCUMENT_BENCHMARK !== '1', 'Dedicated document measurement')
  test.setTimeout(360_000)
  const tenant = seededTenant('lodging')
  await loginAs(request, baseURL!, undefined, tenant.organizationId)
  if (turns) {
    await writeFile(`${turns}/${arm}-documents-ready`, '')
    await expect.poll(async () => {
      try { await access(`${turns}/${arm === 'candidate' ? 'baseline' : 'candidate'}-documents-ready`); return true } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw cause
      }
    }, { timeout: 180_000, intervals: [200] }).toBe(true)
  }
  let planBookingId!: string
  const recorded: Array<{ document: string; wall: number; d1: number; statements: number; round_trips: number; rows_read: number }> = []
  for (let pair = 0; pair < 10; pair++) {
    // Balance which arm runs first so a fixed request order cannot favor either checkout.
    const first = pair % 2 === 0 ? 'baseline' : 'candidate'
    const previousLast = pair % 2 === 0 ? 'baseline' : 'candidate'
    const predecessor = arm === first ? pair ? `${previousLast}-${pair - 1}` : undefined : `${first}-${pair}`
    if (turns && predecessor) await expect.poll(async () => {
      try { await access(`${turns}/${predecessor}`); return true } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw cause
      }
    }, { timeout: 180_000, intervals: [200] }).toBe(true)
    const inventory = await request.get('/api/dashboard/bookings/calendar', { params: { view: 'screen', path: `/dashboard/${tenant.slug}/calendar`, pagination: 'grid' } })
    expect(inventory.status()).toBe(200)
    const operation = catalogScreenDocumentSchema.parse(await inventory.json()).business_calendar?.operation
    if (operation?.kind !== 'inventory' || !operation.scope) throw new Error('Inventory fixture missing')
    expect(operation.scope.all_homes_window.pagination?.total).toBe(64)
    const booking = operation.scope.all_homes_window.bookings.find(row => row.to && row.product_id === tenant.products['cabin-01']!.id && row.check_in_date > operation.scope!.all_homes.viewport.anchor)
    if (!booking?.to) throw new Error('Reservation fixture missing')
    const id = booking.booking_id
    const home = operation.scope.all_homes_window.homes[0]!
    const night = home.nights.find(item => item.available && !item.closed && !item.booking_id)
    if (!night) throw new Error('Open night fixture missing')
    const nights = resolveDashboardLevels(`/dashboard/${tenant.slug}/calendar/nights?` + new URLSearchParams({
      view: 'homes', product_ids: JSON.stringify([home.home.product_id]), from: night.date, to: addLocalDays(night.date, 1),
    })).at(-1)!.documentPath
    const selectedHomeIds = operation.scope.all_homes_window.homes.slice(0, 10).map(row => row.home.product_id)
    expect(selectedHomeIds).toHaveLength(10)
    const selectionStart = addLocalDays(operation.scope.all_homes.viewport.anchor, 30)
    const selectedDates = Array.from({ length: 7 }, (_, day) => addLocalDays(selectionStart, day))
    const selectionEnd = addLocalDays(selectionStart, selectedDates.length)
    const selectedNightsPage = `/dashboard/${tenant.slug}/calendar/nights?` + new URLSearchParams({
      view: 'homes', date: selectionStart, product_ids: JSON.stringify(selectedHomeIds), from: selectionStart, to: selectionEnd,
    })
    const { from, to, pagination } = operation.scope.all_homes_window
    if (!pagination?.next_cursor) throw new Error('Next page fixture missing')
    const nextHomes = new URL(operation.scope.all_homes.viewport.endpoint, baseURL)
    for (const [key, value] of Object.entries({ from, to, cursor: pagination.next_cursor })) nextHomes.searchParams.set(key, value)
    const samples = []
    for (const [document, path] of [
      ['Today', '/api/dashboard/today?' + new URLSearchParams({ org: tenant.slug, range: 'today', document: 'true' })],
      ['Reservation', '/api/dashboard/catalog?' + new URLSearchParams({ org: tenant.slug, document: 'true', view: 'booking', booking: id, leaf: 'detail' })],
      ['Selected nights', nights],
      ['All Homes next page', nextHomes.href],
      ['Selected nights desktop page (10 homes × 7 nights)', selectedNightsPage],
    ]) {
      const direct = path === selectedNightsPage
      const options = direct ? { headers: { accept: 'text/html', 'sec-ch-ua-mobile': '?0' }, maxRedirects: 0 } : undefined
      // Each arm reads every document once before recording it, so a server's first read of a route is not a sample.
      if (pair === 0) expect((await request.get(path!, options)).status()).toBe(200)
      const response = await request.get(path!, options)
      expect(response.status(), response.status() === 200 ? undefined : await response.text()).toBe(200)
      expect(response.headers()['x-d1-batch-count']).toBe('1')
      if (document === 'Reservation') expect(catalogScreenDocumentSchema.parse(await response.json()).rows.some(row => row.id === 'readiness')).toBe(true)
      if (direct) {
        expect(response.headers()['x-d1-round-trip-count']).toBe('1')
        const embedded = payloadTag.exec(await response.text())?.[2]
        if (!embedded) throw new Error('The Selected nights page omitted its inline documents')
        const { paint } = JSON.parse(embedded) as DashboardPage
        const [grid, summary] = resolveDashboardLevels(selectedNightsPage).slice(-2)
        const opening = calendarHomesOperation(paint?.documents[grid!.documentPath])?.scope?.all_homes_window
        expect(opening?.homes.filter(row => selectedHomeIds.includes(row.home.product_id)).map(row => ({
          id: row.home.product_id,
          dates: row.nights.filter(item => item.date >= selectionStart && item.date < selectionEnd).map(item => item.date),
        }))).toEqual(selectedHomeIds.map(id => ({ id, dates: selectedDates })))
        const selected = catalogScreenDocumentSchema.parse(paint?.documents[summary!.documentPath])
        expect(selected.rows.map(row => row.id)).toEqual(expect.arrayContaining(['availability', 'night-price']))
        expect(Object.fromEntries(new URL(selected.title_to!, baseURL).searchParams)).toMatchObject({
          product_ids: JSON.stringify(selectedHomeIds), from: selectionStart, to: selectionEnd,
        })
      }
      const wall = Number(response.headers()['x-total-duration-ms'])
      const d1 = Number(response.headers()['x-d1-duration-ms'])
      expect(Number.isFinite(wall)).toBe(true)
      expect(Number.isFinite(d1)).toBe(true)
      const statements = Number(response.headers()['x-d1-query-count'])
      const roundTrips = Number(response.headers()['x-d1-round-trip-count'])
      const rowsRead = Number(response.headers()['x-d1-rows-read'])
      for (const count of [statements, roundTrips, rowsRead]) expect(Number.isFinite(count)).toBe(true)
      samples.push({ document: document!, wall, d1, statements, round_trips: roundTrips, rows_read: rowsRead })
    }
    recorded.push(...samples)
    if (pair === 0) planBookingId = id
    await writeFile(info.outputPath(`document-${arm}-${pair}.json`), JSON.stringify({ arm, pair, samples }))
    if (turns) await writeFile(`${turns}/${arm}-${pair}`, '')
  }
  if (turns) {
    await writeFile(`${turns}/${arm}-documents.json`, JSON.stringify(recorded))
    await writeFile(`${turns}/${arm}-documents-done`, '')
    await expect.poll(async () => {
      try { await access(`${turns}/${arm === 'candidate' ? 'baseline' : 'candidate'}-documents-done`); return true } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw cause
      }
    }, { timeout: 180_000, intervals: [200] }).toBe(true)
  }
  const turnover = execFileSync(process.execPath, ['--experimental-strip-types', '--import', './tests/unit/support/register-aliases.mjs', '--input-type=module', '-e', "import { stayTurnoverSql } from './server/domain/turnover-checklists.ts'; process.stdout.write(stayTurnoverSql('b', 'before'))"], { encoding: 'utf8' })
  const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
  const sql = `EXPLAIN QUERY PLAN SELECT ${turnover} FROM bookings b WHERE b.id = ${quote(planBookingId)}`
  const plan = await localSql(baseURL!, sql)
  await writeFile(info.outputPath(`document-plan-${arm}.json`), JSON.stringify(plan))

  // With two arms the candidate is judged, and staging is what it is compared with. A change with no product code has one arm, judged alone.
  if (turns && arm === 'baseline') return
  const staging: typeof recorded | undefined = turns ? JSON.parse(await readFile(`${turns}/baseline-documents.json`, 'utf8')) : undefined
  const of = (samples: typeof recorded, document: string, measure: 'wall' | 'statements' | 'round_trips' | 'rows_read') =>
    samples.filter(sample => sample.document === document).map(sample => sample[measure]).sort((a, b) => a - b)
  const median = (sorted: number[]) => (sorted[(sorted.length - 1) >> 1]! + sorted[sorted.length >> 1]!) / 2
  for (const document of new Set(recorded.map(sample => sample.document))) {
    if (staging) {
      for (const measure of ['statements', 'round_trips'] as const) {
        const candidate = of(recorded, document, measure).at(-1)!
        const baseline = of(staging, document, measure).at(-1)!
        expect.soft(candidate, `${document} ${measure}: candidate ${candidate}, baseline ${baseline}`).toBeLessThanOrEqual(baseline)
      }
      // Reported, not compared: each arm seeds its own database with its own random ids, and identical code reads a few rows more or fewer on each.
      console.log(`${document} rows_read: candidate ${of(recorded, document, 'rows_read').at(-1)}, baseline ${of(staging, document, 'rows_read').at(-1)}`)
    }
    if (document !== 'Selected nights' && document !== 'All Homes next page') continue
    const walls = of(recorded, document, 'wall')
    expect(walls).toHaveLength(10)
    const before = staging && of(staging, document, 'wall')
    // One slow sample is judged without its wait for the runner's local D1: a read whose SQL takes 1 ms has waited 186 ms there.
    const slowest = (samples: typeof recorded) => Math.max(...samples.filter(sample => sample.document === document).map(sample => sample.wall - sample.d1))
    for (const [measure, value, baseline, limit] of [
      ['median wall ms', median(walls), before && median(before), 100],
      ['slowest ms outside D1', slowest(recorded), staging && slowest(staging), 150],
    ] as const) {
      expect.soft(value, `${document} ${measure}: candidate ${value}, baseline ${baseline ?? 'not run'}`).toBeLessThan(limit)
    }
  }
})
