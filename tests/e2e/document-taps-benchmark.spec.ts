import { access, writeFile } from 'node:fs/promises'
import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test'
import { E2E_ADMIN_ID } from '../../config/development-auth-fixtures'
import { calendarHomesOperation, DASHBOARD_PAYLOAD_ELEMENT, type DashboardPage } from '../../shared/dashboard-first-paint'
import { addLocalDays } from '../../shared/calendar-date'
import { CONVERSATION_LEVEL_ID, resolveDashboardLevels, resolveDashboardRoute } from '../../shared/dashboard-route'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen'
import { layoutDocumentSchema, type DashboardLayoutNode } from '../../shared/dashboard-layout'
import { loginAs } from './helpers/auth'
import { seededTenant } from './seed/manifest'

const arm = process.env.ALL_HOMES_BENCHMARK_ARM
const turns = process.env.ALL_HOMES_BENCHMARK_TURNS
const profile = process.env.DASHBOARD_TAP_PROFILE
test.skip(!arm, 'Run with the interleaved dashboard benchmark')
test.use({ channel: 'chromium', trace: 'off', actionTimeout: 10_000, navigationTimeout: 15_000 })

const endpoint = (route: string) => {
  const level = resolveDashboardRoute(route)
  if (!level) throw new Error(`No dashboard level for ${route}`)
  return level.documentPath
}
const id = (name: string) => `[data-testid=${JSON.stringify(name)}]`
const byHref = (page: Page, to: string) => page.locator(`a[href=${JSON.stringify(to)}]`).filter({ visible: true }).first()
type Destination = { name: string; from: string; to: string; control(page: Page): Locator; marker: string; markerDocument?: string; editable?: string; readOnOpen?: true; prepare?(page: Page): Promise<void>; back?(page: Page): Promise<void> }

const conversationLevel = (address: string) => resolveDashboardLevels(address).find(level => level.id === CONVERSATION_LEVEL_ID)
function composer(to: string) {
  const level = conversationLevel(to)
  if (!level) throw new Error(`No conversation for ${to}`)
  return { to, markerDocument: level.documentPath, marker: '[aria-label^="Write a message"]' }
}

async function markTap(page: Page, control: Locator, marker: string, editable?: string, captureScripts = false) {
  await page.evaluate(({ target, editable }) => {
    window.addEventListener('pointerdown', event => {
      const input = performance.now() - event.timeStamp
      const start = event.timeStamp
      Reflect.set(window, 'tapStarted', start)
      window.dispatchEvent(new Event('dashboard-benchmark-tap'))
      const visible = (selector: string) => [...document.querySelectorAll(selector)].some(element => {
        const box = element.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight && getComputedStyle(element).visibility === 'visible'
      })
      let painted: number | undefined, editableAt: number | undefined
      const frame = () => {
        if (painted === undefined && visible(target)) requestAnimationFrame(time => { painted = time - start })
        if (editable && editableAt === undefined && visible(editable)) requestAnimationFrame(time => { editableAt = time - start })
        if (painted !== undefined && (!editable || editableAt !== undefined)) {
          Reflect.set(window, 'tapResult', { elapsed: painted, editable: editableAt, input, start })
        } else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }, { once: true, capture: true })
    Reflect.deleteProperty(window, 'tapStarted')
    Reflect.deleteProperty(window, 'tapResult')
  }, { target: marker, editable })
  if ((page.viewportSize()?.width ?? Infinity) <= 390) await control.tap()
  else await control.click()
  try {
    await page.waitForFunction(() => Reflect.has(window, 'tapResult'), undefined, { timeout: 15_000 })
  } catch (cause) {
    const state = await page.evaluate(target => ({ tapped: Reflect.has(window, 'tapStarted'), marker: target, matches: document.querySelectorAll(target).length, path: location.pathname }), marker)
    throw new Error(`Destination did not paint after the tap ${JSON.stringify(state)}`, { cause })
  }
  return page.evaluate(captureScripts => {
    const tap = Reflect.get(window, 'tapResult') as { elapsed: number; editable?: number; input: number; start: number }
    if (!captureScripts) return tap
    // Read completed script timings after the destination has painted and any required editor is editable.
    const scripts = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).flatMap(entry => {
      const url = new URL(entry.name)
      const name = url.origin === location.origin && /^\/_expo\/static\/js\/web\/([^/]+\.js)$/.exec(url.pathname)?.[1]
      return name ? [{ name, initiator: entry.initiatorType, status: entry.responseStatus,
        start: entry.startTime - tap.start, end: entry.responseEnd - tap.start }] : []
    })
    return { ...tap, scripts }
  }, captureScripts)
}

function captureRequests(session: CDPSession, origin: string, includeMedia = false) {
  const counts: { path: string; priority: string; at: number; end?: number; bytes?: number; firstByte?: number; timing?: string; ray?: string; d1?: number; worker?: number }[] = []
  const requests = new Map<string, { item: typeof counts[number]; timestamp: number }>()
  session.on('Network.requestWillBeSent', ({ requestId, request, wallTime, timestamp }) => {
    const url = new URL(request.url)
    if (url.origin !== origin || !(url.pathname.startsWith('/api/') || includeMedia && url.pathname.startsWith('/__media/'))) return
    const item = { path: url.pathname + url.search, priority: request.initialPriority, at: wallTime * 1000 }
    counts.push(item)
    requests.set(requestId, { item, timestamp })
  })
  session.on('Network.responseReceived', ({ requestId, response }) => {
    const item = requests.get(requestId)?.item
    if (!item) return
    item.firstByte = response.timing?.receiveHeadersStart
    const headers = new Map(Object.entries(response.headers).map(([key, value]) => [key.toLowerCase(), value]))
    item.timing = headers.get('server-timing')
    item.ray = headers.get('cf-ray')
    const d1 = headers.get('x-d1-round-trip-count')
    const worker = headers.get('x-total-duration-ms')
    if (d1 !== undefined) item.d1 = Number(d1)
    if (worker !== undefined) item.worker = Number(worker)
  })
  session.on('Network.loadingFinished', ({ requestId, encodedDataLength, timestamp }) => {
    const sent = requests.get(requestId)
    if (sent) {
      sent.item.bytes = encodedDataLength
      sent.item.end = sent.item.at + (timestamp - sent.timestamp) * 1000
    }
  })
  return counts
}

async function openInSession(page: Page, path: string) {
  await page.evaluate(path => {
    // Expo Router accepts a browser history entry with a URL and no saved navigation state.
    if (location.pathname + location.search === path) return
    history.pushState(null, '', path)
    dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

function actions(node: DashboardLayoutNode): { to: string; id: string; native?: string }[] {
  return [...(node.action?.kind === 'route' ? [{ to: node.action.to, id: node.id, native: node.action.native }] : []), ...(node.children ?? []).flatMap(actions)]
}

test('ten dashboard taps across a fresh read, a held read and a revisit', async ({ browser, request, baseURL }, info) => {
  const pair = info.repeatEachIndex
  test.setTimeout(650_000)
  const predecessor = arm === 'candidate' ? `baseline-${pair}` : pair ? `candidate-${pair - 1}` : undefined
  if (turns && predecessor) {
    await expect.poll(async () => {
      try { await access(`${turns}/${predecessor}`); return true } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw cause
      }
    }, { timeout: 360_000, intervals: [200] }).toBe(true)
  }
  const tenant = seededTenant('lodging')
  await loginAs(request, baseURL!, undefined, tenant.organizationId)
  const root = `/dashboard/${tenant.slug}`
  const all = root + '/calendar'
  const inbox = root + '/messages'
  const documents: Record<string, { value: unknown; statements: string | null; batches: string | null }> = {}
  const read = async (route: string, includeValue = true): Promise<unknown> => {
    const response = await request.get(endpoint(route))
    expect(response.status(), route).toBe(200)
    const value: unknown = await response.json()
    documents[route] = { value: includeValue ? value : undefined, statements: response.headers()['x-d1-query-count'] ?? null, batches: response.headers()['x-d1-batch-count'] ?? null }
    return value
  }
  const inventory = calendarHomesOperation(catalogScreenDocumentSchema.parse(await read(all)))?.scope
  if (!inventory) throw new Error('The fixture needs All Homes')
  const cabin = inventory.all_homes_window.homes[0]!
  const night = cabin.nights.find(item => item.available && !item.closed && !item.booking_id)
  if (!night) throw new Error('The opening home needs an open night')
  const nights = `${all}/nights?${new URLSearchParams({ view: 'homes', date: night.date, product_ids: JSON.stringify([cabin.home.product_id]), from: night.date, to: addLocalDays(night.date, 1) })}`
  const inboxDoc = layoutDocumentSchema.parse(await read(inbox))
  const automaticThread = inboxDoc.screen.auto_open
  const automaticThreadDoc = automaticThread ? catalogScreenDocumentSchema.parse(await read(automaticThread)) : undefined
  const inboxReturn = new URL(automaticThreadDoc?.auto_open ?? automaticThread ?? inbox, baseURL).pathname
  const inboxActions = actions(inboxDoc.screen.layout.body)
  const firstInboxThread = inboxActions.find(action => action.id.startsWith('inbox-open:'))?.to
  const threads = inboxActions.filter(action => action.native === 'guest-conversation').map(action => action.to)
  const todayDoc = layoutDocumentSchema.parse(await read(root))
  // Today reads ahead its first conversation card.
  const todayConversation = actions(todayDoc.screen.layout.body).find(action =>
    action.id.startsWith('today-item:') && action.to === todayDoc.screen.read_ahead?.[0] && action.to.startsWith(inbox + '/'))
  if (!firstInboxThread || !threads[0] || !todayConversation) throw new Error('The fixture needs an Inbox guest thread and a Today conversation')
  if (arm === 'candidate') expect(inboxDoc.screen.read_ahead).toEqual([firstInboxThread])
  const todayThread = todayConversation.to
  let guest: { thread: string; reservation: string; scheduled: string; manage: string; change: string } | undefined
  for (const address of new Set([todayThread, ...threads])) {
    const thread = conversationLevel(address)?.path
    if (!thread) continue
    const doc = catalogScreenDocumentSchema.parse(await read(thread)).thread
    const reservation = doc?.reservation_to
    const scheduled = doc?.scheduled_to
    if (!reservation || !scheduled) continue
    const manage = `${reservation}/manage`
    const change = catalogScreenDocumentSchema.parse(await read(manage)).rows.find(row => row.id === 'dates')?.to
    if (change) { guest = { thread, reservation, scheduled, manage, change }; break }
  }
  if (!guest) throw new Error('The fixture needs a guest thread with scheduled messages and a changeable reservation')
  const { thread, reservation, scheduled, manage, change } = guest
  const managePane = resolveDashboardRoute(manage)?.id
  if (!managePane) throw new Error('The fixture needs a reservation management pane')
  const threadOnly = new URL(thread, baseURL)
  threadOnly.searchParams.set('editMode', 'translations')
  const threadSource = threadOnly.pathname + threadOnly.search
  const nightDoc = catalogScreenDocumentSchema.parse(await read(nights))
  // Staging's build draws the price as a card, this branch as a row.
  const nightly = [...nightDoc.rows, ...nightDoc.cards ?? []].find(row => row.id === 'night-price')?.to
  if (!nightly) throw new Error('The night needs a price editor')
  const listing = `${root}/products/${cabin.home.product_id}`
  const price = listing + '/price'
  const agreement = listing + '/agreement'
  // The same benchmark runs on staging, where the editor may still read its stored value separately. Omit the private form from the artifact.
  const agreementDocument = await read(agreement + '/template', false) as { values_from?: { path: string } }
  catalogScreenDocumentSchema.parse(agreementDocument)
  const agreementValues = agreementDocument.values_from?.path
  const search = inbox + '?search=1'
  const byId = (name: string) => (page: Page) => page.getByTestId(name).filter({ visible: true }).first()
  const link = (to: string) => (page: Page) => byHref(page, to)
  const details = async (page: Page) => {
    const control = page.getByRole('button', { name: 'Details', exact: true }).filter({ visible: true })
    if (await control.count()) await control.first().click()
  }
  const showReservation = (page: Page) => page.getByTestId('conversation-sheet').getByText('Show reservation', { exact: true })
    .or(page.getByTestId('conversation-show-reservation')).filter({ visible: true }).last()
  const reservationHeading = '#dashboard-panel-booking-details :is(h2, [role="heading"][aria-level="2"])'
  // The baseline arm runs this spec against staging's build, so a destination whose control changed in this branch is marked by either control.
  const cases: Destination[] = [
    { name: 'per-night', from: price, to: price + '/nightly', control: byId('catalog-nightly'), marker: 'input[aria-label^="Per night"]' },
    { name: 'monthly-discount', from: price, to: price + '/monthly', control: byId('catalog-monthly'), marker: 'input[aria-label^="Discount"]' },
    { name: 'agreement-template', from: agreement, to: agreement + '/template', control: byId('catalog-template'), marker: '#dashboard-panel-product-agreement-template :is(textarea, [role="textbox"])[aria-label="Write your template"]', editable: ':is(textarea:not([disabled]):not([readonly]), [role="textbox"][contenteditable="true"])[aria-label="Write your template"]' },
    { name: 'inbox-thread', from: inbox + '?editMode=translations', ...composer(firstInboxThread), control: link(firstInboxThread) },
    { name: 'thread-reservation', from: threadSource, to: reservation, prepare: details, control: showReservation, marker: reservationHeading },
    { name: 'nightly-price', from: nights, to: nightly, control: link(nightly), marker: 'input[aria-label^="Nightly price"]' },
    // The same conversation's Today card can change kind at local midnight.
    { name: 'today-thread', from: root, ...composer(todayThread),
      control: page => page.locator(`#root a[data-testid^="today-item:"][href=${JSON.stringify(todayThread)}]`).filter({ visible: true }).first(),
      back: async page => { await page.locator('#root').getByRole('link', { name: 'Today', exact: true }).click() } },
    { name: 'inbox-search', from: inbox + '?editMode=translations', to: search, control: page => page.getByRole('button', { name: 'Search messages', exact: true }).first(), marker: 'input[aria-label="Search messages"]', readOnOpen: true,
      back: async page => {
        await page.getByRole('button', { name: 'Close search', exact: true }).first().click()
        if (page.viewportSize()?.width === 1280) await page.waitForURL(url => url.pathname === inboxReturn)
      } },
    { name: 'sent-and-upcoming', from: threadSource, to: scheduled, control: page => page.getByRole('button', { name: 'Sent and upcoming', exact: true }).filter({ visible: true }).first(), marker: '#dashboard-panel-conversation-outbox :is([data-testid^="scheduled-status:"], [data-testid="scheduled-empty-title"])' },
    { name: 'change-dates', from: manage, to: change, control: page => page.locator('#dashboard-panel-' + managePane).getByTestId('catalog-dates'), marker: '[aria-label="Check-in"]' },
  ]
  const storageState = await request.storageState()
  storageState.origins.push({ origin: baseURL!, localStorage: [{ name: `blawby.notification-offer.${E2E_ADMIN_ID}`, value: 'true' }] })
  if (!pair) {
    for (const route of [listing, ...cases.flatMap(step => [step.from, step.to])]) {
      if (!documents[route]) await read(route)
    }
    await writeFile(info.outputPath('dashboard-documents.json'), JSON.stringify(documents))
  }

  if (!pair && profile === '375-1') {
    const today = { name: 'Today', to: root, marker: `[data-first-part="today-title"], ${id('today-title')}` }
    const calendar = { name: 'Calendar', to: all, marker: `[data-calendar-home], ${id('calendar-home-' + cabin.home.product_id)}` }
    const catalog = { name: 'Catalog', to: root + '/products', marker: '#dashboard-panel-catalog :is(h1,h2,[role="heading"])' }
    const messages = { name: 'Messages', to: inbox, marker: id('inbox-title') }
    const tasks = { name: 'Tasks', to: root + '/tasks', marker: id('tasks-title') }
    const postLoad = []
    for (const width of [390, 1440]) for (const [source, next] of [[today, calendar], [calendar, catalog], [catalog, messages], [messages, today], [tasks, messages]] as const) {
      const context = await browser.newContext({ baseURL, storageState, viewport: { width, height: 900 }, isMobile: width === 390, hasTouch: width === 390 })
      try {
        const page = await context.newPage()
        const session = await context.newCDPSession(page)
        await session.send('Network.enable')
        const requests = captureRequests(session, baseURL!, true)
        await page.goto(source.to, { waitUntil: 'commit' })
        await expect(page.locator(source.marker).filter({ visible: true }).first()).toBeVisible()
        await page.waitForFunction(() => {
          const first = performance.getEntriesByName('first-contentful-paint')[0]?.startTime
          return first !== undefined && performance.now() >= first + 2000
        })
        const paint = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByName('first-contentful-paint')[0]!.startTime)
        const background = requests.filter(request => request.at >= paint && request.at < paint + 2000)
        const control = page.getByTestId('dashboard-nav').getByRole('link', { name: next.name, exact: true })
        const address = await control.getAttribute('href')
        if (!address) throw new Error(`The ${next.name} tab has no address`)
        const documentPath = endpoint(address)
        const tap = await markTap(page, control, next.marker)
        const tapTime = await page.evaluate(start => performance.timeOrigin + start, tap.start)
        await page.waitForFunction(path => performance.getEntriesByName(new URL(path, location.origin).href)
          .some(entry => (entry as PerformanceResourceTiming).responseStatus === 200), documentPath)
        const destination = requests.filter(request => request.path === documentPath && request.end !== undefined).at(-1)
        postLoad.push({ width, screen: source.name, next: next.name, api: background.filter(request => request.path.startsWith('/api/')).length,
          d1: background.reduce((total, request) => total + (request.d1 ?? 0), 0), missingD1: background.filter(request => request.d1 === undefined).length,
          draw: tap.elapsed, prefetched: destination !== undefined && destination.at < tapTime,
          roundTrip: destination?.end === undefined ? undefined : destination.end - destination.at, worker: destination?.worker })
      } finally { await context.close() }
    }
    await writeFile(info.outputPath(`dashboard-post-load-${arm}.json`), JSON.stringify(postLoad, null, 2))
  }

  for (const [width, cpu] of [[375, 1], [375, 4], [1280, 1]] as const) {
    if (profile && profile !== `${width}-${cpu}`) continue
    const results: unknown[] = []
    const paints: unknown[] = []
    const start = Date.now()
    for (const [route, marker] of [[root, `[data-first-part="today-title"], ${id('today-title')}`], [inbox, id('inbox-title')], [all, `[data-calendar-home], ${id('calendar-home-' + cabin.home.product_id)}`], [listing, `${id('catalog-publication')}, ${id('catalog-name')}`]] as const) {
      const context = await browser.newContext({ baseURL, storageState, viewport: { width, height: 900 }, isMobile: width === 375, hasTouch: width === 375 })
      try {
        const page = await context.newPage()
        const session = await context.newCDPSession(page)
        await session.send('Network.enable')
        await session.send('Network.setCacheDisabled', { cacheDisabled: true })
        if (cpu > 1) await session.send('Emulation.setCPUThrottlingRate', { rate: cpu })
        await page.goto(route, { waitUntil: 'commit' })
        await page.waitForFunction(target => [...document.querySelectorAll(target)].some(node => {
          const box = node.getBoundingClientRect()
          return box.width > 0 && box.height > 0 && box.top < innerHeight && box.bottom > 0 && getComputedStyle(node).visibility === 'visible'
        }), marker, { polling: 'raf', timeout: 15_000 })
        const painted = await page.evaluate(() => ({
          html: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).responseEnd, visible: performance.now(),
        }))
        await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0, undefined, { timeout: 15_000 })
        const fcp = await page.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0]!.startTime)
        paints.push({ ...painted, fcp })
      } finally { await context.close() }
    }
    for (const phase of ['early', 'ready'] as const) for (const step of cases) {
      console.log(`[dashboard tap] ${width}px ${cpu}x ${phase} ${step.name}`)
      const context = await browser.newContext({ baseURL, storageState, viewport: { width, height: 900 }, isMobile: width === 375, hasTouch: width === 375 })
      try {
        // A paired reservation URL still paints the conversation's composer. Hold that same read on both arms.
        const destination = endpoint(step.to)
        const target = step.markerDocument ?? destination
        const pairedPhone = width === 375 && destination !== target
        const opensReservation = arm === 'candidate' && step.name === 'thread-reservation'
        const targets = step.editable && agreementValues ? [target, agreementValues] : [target]
        if (phase === 'ready' && !pairedPhone && destination !== target) targets.push(destination)
        await context.addInitScript(({ early, targets }) => {
          const original = window.fetch
          let tapped = false
          window.addEventListener('dashboard-benchmark-tap', () => { tapped = true }, { once: true })
          window.fetch = function(input, init) {
            const url = new URL(input instanceof Request ? input.url : input.toString(), location.href)
            if (early && !tapped && targets.includes(url.pathname + url.search)) {
              return new Promise<Response>((resolve, reject) => {
                const send = () => {
                  init?.signal?.removeEventListener('abort', cancel)
                  resolve(original.call(window, input, init))
                }
                const cancel = () => {
                  window.removeEventListener('dashboard-benchmark-tap', send)
                  reject(init?.signal?.reason)
                }
                if (init?.signal?.aborted) cancel()
                else {
                  window.addEventListener('dashboard-benchmark-tap', send, { once: true })
                  init?.signal?.addEventListener('abort', cancel, { once: true })
                }
              })
            }
            return original.call(window, input, init)
          }
        }, { early: phase === 'early', targets })
        const page = await context.newPage()
        const session = await context.newCDPSession(page)
        await session.send('Network.enable')
        await session.send('Network.setCacheDisabled', { cacheDisabled: true })
        if (cpu > 1) await session.send('Emulation.setCPUThrottlingRate', { rate: cpu })
        const counts = captureRequests(session, baseURL!)
        const reservationReads = () => counts.filter(request => request.path === destination)
        await page.goto(step.from, { waitUntil: 'commit' })
        if (step.prepare) await step.prepare(page)
        const source = step.control(page)
        await expect(source, step.name).toBeVisible()
        if (phase === 'ready') {
          // Keep both arms idle for the same interval. On a paired phone, readiness is the conversation read.
          await page.waitForFunction(() => performance.now() > (performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? Infinity) + 900, undefined, { timeout: 15_000 })
          if (arm === 'candidate' && step.readOnOpen) {
            expect(counts.filter(request => request.path === target), `${step.name} reads before opening`).toHaveLength(0)
          } else if (arm === 'candidate' && step.to === nightly) {
            const payload = JSON.parse(await page.locator(`#${DASHBOARD_PAYLOAD_ELEMENT}`).textContent() ?? '') as DashboardPage
            const selection = catalogScreenDocumentSchema.parse(payload.paint?.documents[endpoint(step.from)])
            const form = catalogScreenDocumentSchema.parse(selection.documents?.[target])
            expect(form.fields[0]?.key).toBe('price_minor')
            if (!pair) expect(form).toEqual(catalogScreenDocumentSchema.parse(documents[nightly]!.value))
            expect(counts.filter(request => request.path === target)).toHaveLength(0)
          } else if (!opensReservation && (arm === 'candidate' || pairedPhone)) await page.waitForFunction(paths => paths.every(path => performance.getEntriesByType('resource').some(entry => {
            const url = new URL(entry.name)
            return url.pathname + url.search === path && (entry as PerformanceResourceTiming).responseStatus === 200
          })), targets, { timeout: 12_000 })
        }
        const before = await page.evaluate(paths => {
          const paint = performance.getEntriesByName('first-contentful-paint')[0]?.startTime
          const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
          const completion = paths.map(path => resources.find(resource => {
            const url = new URL(resource.name)
            return url.pathname + url.search === path && resource.responseStatus === 200
          })?.responseEnd)
          return { origin: performance.timeOrigin, paint, ahead: completion.every(end => end !== undefined) ? Math.max(...completion as number[]) : undefined, html: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).responseEnd }
        }, targets)
        if (phase === 'early') expect(before.ahead, step.name + ' read completed before the early tap').toBeUndefined()
        const pairedReady = phase === 'ready' && pairedPhone
        if (opensReservation || pairedReady && arm === 'candidate') {
          expect(reservationReads(), `${step.name} reservation reads before opening`).toHaveLength(0)
        }
        const tap = await markTap(page, source, step.marker, step.editable, phase === 'early' || step.markerDocument !== undefined)
        if (arm === 'candidate' && step.readOnOpen) {
          await page.waitForFunction(path => performance.getEntriesByName(new URL(path, location.origin).href)
            .some(entry => (entry as PerformanceResourceTiming).responseStatus === 200), target)
          expect(counts.filter(request => request.path === target), `${step.name} reads on opening`).toHaveLength(1)
        }
        if (opensReservation || pairedReady && arm === 'baseline') {
          // Staging reads the reservation beside the conversation. The candidate reads it when its own control opens it.
          await page.waitForFunction(({ href, start }) => performance.getEntriesByName(href).some(entry =>
            entry.startTime >= start && (entry as PerformanceResourceTiming).responseStatus === 200
          ), { href: new URL(destination, baseURL).href, start: tap.start }, { timeout: 12_000 })
          if (opensReservation) expect(reservationReads(), `${step.name} reservation reads on first opening`).toHaveLength(1)
        }
        let revisit
        if (phase === 'ready') {
          if (step.back) await step.back(page)
          else await page.goBack({ waitUntil: 'commit' })
          if (step.prepare) await step.prepare(page)
          await expect(step.control(page), step.name).toBeVisible()
          revisit = await markTap(page, step.control(page), step.marker, step.editable)
          if (opensReservation) {
            await expect.poll(() => reservationReads().filter(request => request.end !== undefined).length).toBe(2)
            expect(reservationReads(), `${step.name} reservation reads after reopening`).toHaveLength(2)
          }
          if (pairedPhone && arm === 'candidate') {
            expect(reservationReads(), `${step.name} hidden reservation reads through reopening the thread`).toHaveLength(0)
          }
        }
        results.push({ name: step.name, phase, target, before, tap, revisit, requests: counts })
      } finally { await context.close() }
    }
    // Only the phone CI profile runs the request-cost walk. Keep the same shell and store for both passes.
    const walk = []
    if (width === 375 && cpu === 1) {
      const context = await browser.newContext({ baseURL, storageState, viewport: { width, height: 900 }, isMobile: true, hasTouch: true })
      try {
        const page = await context.newPage()
        const session = await context.newCDPSession(page)
        await session.send('Network.enable')
        await session.send('Network.setCacheDisabled', { cacheDisabled: true })
        const requests = captureRequests(session, baseURL!)
        const now = () => page.evaluate(() => performance.timeOrigin + performance.now())
        await page.goto(cases[0]!.from, { waitUntil: 'commit' })
        const origin = await page.evaluate(() => performance.timeOrigin)
        for (let pass = 1; pass <= 2; pass++) {
          const first = requests.length
          const steps = []
          for (const step of cases) {
            const arrived = await now()
            await openInSession(page, step.from)
            if (step.prepare) await step.prepare(page)
            const control = step.control(page)
            await expect(control, `${step.name}, walk ${pass}`).toBeVisible()
            // Give background requests the same window on each pass.
            await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 850)))
            const tap = await markTap(page, control, step.marker, step.editable)
            await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 850)))
            steps.push({ name: step.name, source: endpoint(step.from), target: step.markerDocument ?? endpoint(step.to), arrived, tap: origin + tap.start })
          }
          expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin)
          walk.push({ pass, steps, requests: requests.slice(first) })
        }
      } finally { await context.close() }
    }
    await writeFile(info.outputPath(`document-taps-${arm}-${width}-${cpu}.json`), JSON.stringify({ pair, width, cpu, elapsed: Date.now() - start, results, paints, walk }))
  }
  if (turns) await writeFile(`${turns}/${arm}-${pair}`, '')
})
