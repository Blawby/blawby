import { resolveDashboardLevels } from '../../shared/dashboard-route.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDocuments, openingFrom, shownDashboardLevels } from '../../apps/dashboard/src/shell/documents.ts'
import { affectedDocument, writeDocuments } from '../../shared/dashboard-document-change.ts'
import { businessCalendarLink } from '../../shared/business-calendar.ts'

const unexpectedReport = () => async (cause: unknown) => { throw new Error('Every read here has a caller to hear its failure', { cause }) }

test('the destination consumes the read started by navigation even if it already finished', async () => {
  const path = '/api/dashboard/catalog?org=fixture&view=listing&product_id=home'
  const reads: string[] = []
  const store = createDocuments(() => async endpoint => {
    reads.push(endpoint)
    return { read: reads.length }
  }, unexpectedReport)
  store.open(path)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(await store.read(path), { read: 1 })
  assert.deepEqual(reads, [path])
  assert.deepEqual(await store.read(path), { read: 2 })
  assert.deepEqual(store.held(path), { read: 2 })

  store.invalidate({ documents: [path] })
  store.open(path)
  store.finishNavigation('/api/dashboard/today')
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(await store.read(path), { read: 4 })
})

test('an inbox navigation reads the panes it opens in one request, and only that opening uses them', async () => {
  const inbox = '/api/messages?org=fixture&view=screen'
  const thread = '/api/messages/first/screen?org=fixture'
  const reads: string[] = []
  const store = createDocuments(() => async path => {
    reads.push(path)
    const asked = new URL(path, 'https://dashboard.local').searchParams.getAll('path')
    return asked.length ? { documents: Object.fromEntries(asked.map(path => [path, { read: reads.length }])) } : { read: reads.length }
  }, unexpectedReport)
  store.openTogether('fixture', [inbox, thread])
  store.finishNavigation(inbox)
  assert.deepEqual(await store.read(inbox), { read: 1 })
  store.openTogether('fixture', [thread], true)
  store.finishNavigation(thread)
  assert.deepEqual(await store.read(thread), { read: 1 })
  assert.deepEqual(reads, ['/api/dashboard/documents?' + new URLSearchParams([['org', 'fixture'], ['path', inbox], ['path', thread]])])
  assert.deepEqual(await store.read(thread), { read: 2 })

  store.openTogether('fixture', [inbox, thread])
  await store.read(inbox)
  store.finishNavigation('/api/dashboard/today')
  assert.deepEqual(await store.read(thread), { read: 4 })

  store.openTogether('fixture', [inbox, thread])
  await store.read(inbox)
  store.open(thread, false)
  store.finishNavigation(thread)
  assert.deepEqual(await store.read(thread), { read: 6 })
})

test('a message that arrives while the inbox or a conversation is being read is in the answer its readers get', async () => {
  const answers: Array<(value: unknown) => void> = []
  const store = createDocuments(() => () => new Promise(resolve => { answers.push(resolve) }), unexpectedReport)
  const first = store.read('/inbox')
  store.messaged('/inbox')
  const second = store.read('/inbox')
  answers[0]!({ has_unread: false })
  answers[1]!({ has_unread: true })
  assert.deepEqual(await Promise.all([first, second]), [{ has_unread: true }, { has_unread: true }])
  assert.equal(answers.length, 2)

  const thread = '/api/messages/first/screen?org=fixture'
  store.openTogether('fixture', [thread, '/reservation'])
  store.messaged('/inbox')
  const opened = store.read(thread)
  answers[2]!({ documents: { [thread]: 'before the message', '/reservation': 'reservation' } })
  answers[3]!('with the message')
  assert.equal(await opened, 'with the message')
  assert.equal(await store.read('/reservation'), 'reservation')
  assert.equal(answers.length, 4)
})

test('opening reservation details reads once at navigation even if the held detail changed without an event', async () => {
  let requests = 0
  let status = 'confirmed'
  const store = createDocuments(() => async () => { requests++; return { status } }, unexpectedReport)
  assert.deepEqual(await store.read('/reservation'), { status: 'confirmed' })
  status = 'cancelled'
  store.open('/reservation', true, undefined, true)
  await new Promise<void>(resolve => setImmediate(resolve))
  store.finishNavigation('/reservation')
  assert.deepEqual(await store.arriving('/reservation'), { status: 'cancelled' })
  assert.equal(requests, 2)
})

test('a pane waiting for a stale prefetch joins one post-write read', async () => {
  const task = '/api/dashboard/catalog?org=fixture&view=tasks&task_id=task&leaf=task'
  const edit = '/api/dashboard/catalog?org=fixture&view=tasks&task_id=task&leaf=edit'
  const inbox = '/api/messages?org=fixture&view=screen'
  const opened = Promise.withResolvers<{ status: string }>()
  const refreshed = Promise.withResolvers<{ status: string }>()
  const reads: string[] = []
  const store = createDocuments(() => path => {
    reads.push(path)
    if (path === inbox) return Promise.resolve({ unread: false })
    return reads.filter(path => path === task).length === 1 ? opened.promise : refreshed.promise
  }, unexpectedReport)
  await store.prefetch(inbox)
  const prefetch = store.prefetch(task)
  const pane = store.arriving(task)
  assert.ok(pane)
  store.invalidate({ documents: [edit] })
  const otherPane = store.read(task)
  refreshed.resolve({ status: 'done' })
  assert.deepEqual(await pane, { status: 'done' })
  assert.deepEqual(await otherPane, { status: 'done' })
  opened.resolve({ status: 'open' })
  assert.equal(await prefetch, undefined)
  assert.deepEqual(store.held(task), { status: 'done' })
  assert.deepEqual(store.held(inbox), { unread: false })
  assert.deepEqual(reads, [inbox, task, task])
})

test('a failed prefetch leaves the pane to make a fresh read and receive its failure', async () => {
  const path = '/api/dashboard/today?org=fixture'
  const first = new Error('Speculative read failed')
  const opened = new Error('Pane read failed')
  let reads = 0
  const store = createDocuments(() => () => Promise.reject(++reads === 1 ? first : opened), unexpectedReport)

  await assert.rejects(store.prefetch(path), cause => cause === first)
  assert.equal(store.held(path), undefined)
  assert.equal(store.arriving(path), undefined)
  await assert.rejects(store.read(path), cause => cause === opened)
  assert.equal(reads, 2)
})

test('opening a destination keeps its in-flight read when the source leaves', async () => {
  const path = '/api/dashboard/catalog?org=fixture&view=booking&booking=stay&leaf=detail'
  const source = new AbortController()
  const answer = Promise.withResolvers<{ title: string }>()
  const requests: (AbortSignal | undefined)[] = []
  const store = createDocuments(() => (_path, _method, _body, signal) => {
    requests.push(signal)
    return answer.promise
  }, unexpectedReport)
  const ahead = assert.rejects(store.prefetch(path, source.signal), { name: 'AbortError' })
  const opened = store.read(path)
  source.abort()
  answer.resolve({ title: 'Reservation' })
  assert.equal(requests.length, 1)
  assert.equal(requests[0]?.aborted, false)
  assert.deepEqual(await opened, { title: 'Reservation' })
  await ahead
})

test('a read its callers left finishes, a caller that comes back joins it, and its answer is held', async () => {
  const path = '/api/editor/organizations/fixture/products/home/agreement-template'
  const reads: AbortSignal[] = []
  const answer = Promise.withResolvers<{ text: string }>()
  const store = createDocuments(() => (_path, _method, _body, signal) => {
    reads.push(signal!)
    return reads.length === 1 ? answer.promise : Promise.resolve({ text: 'revalidated' })
  }, unexpectedReport)
  const closing = new AbortController()
  const left = assert.rejects(store.read(path, closing.signal), { name: 'AbortError' })
  closing.abort()
  await left
  assert.equal(reads[0]?.aborted, false)
  assert.equal(store.busy(), true)
  const back = store.read(path, new AbortController().signal)
  answer.resolve({ text: 'saved' })
  assert.deepEqual(await back, { text: 'saved' })
  assert.equal(store.busy(), false)
  assert.equal(reads.length, 1)
  assert.deepEqual(store.held(path), { text: 'saved' })
  assert.deepEqual(await store.prefetch(path), { text: 'saved' })
  assert.equal(reads.length, 1)
  assert.deepEqual(await store.read(path), { text: 'revalidated' })
  assert.equal(reads.length, 2)
})

test('an invalidation still discards the read on the wire', async () => {
  const path = '/api/dashboard/today?org=fixture'
  const reads: AbortSignal[] = []
  const stale = Promise.withResolvers<string>()
  const store = createDocuments(() => (_path, _method, _body, signal) => {
    reads.push(signal!)
    return reads.length === 1 ? stale.promise : Promise.resolve('fresh')
  }, unexpectedReport)
  const closing = new AbortController()
  const left = assert.rejects(store.read(path, closing.signal), { name: 'AbortError' })
  closing.abort()
  await left
  store.invalidate({ documents: [path] })
  assert.equal(reads[0]?.aborted, true)
  stale.resolve('stale')
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(store.held(path), undefined)
  assert.equal(await store.read(path), 'fresh')
  assert.equal(reads.length, 2)
})

test('a read its callers left that fails is reported once and not kept; an invalidated one is not reported', async () => {
  const path = '/api/dashboard/today?org=fixture'
  const failed = Promise.withResolvers<string>()
  const stale = Promise.withResolvers<string>()
  const failure = new Error('Read failed')
  const reported: [unknown, string][] = []
  let reads = 0
  const store = createDocuments(() => () => [failed.promise, stale.promise][reads++] ?? Promise.resolve('Today'), () => async (cause, context) => {
    reported.push([cause, context])
  })
  const closing = new AbortController()
  const left = assert.rejects(store.read(path, closing.signal), { name: 'AbortError' })
  closing.abort()
  await left
  failed.reject(failure)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(reported, [[failure, 'Dashboard background refresh']])
  assert.equal(store.held(path), undefined)
  assert.equal(store.arriving(path), undefined)

  const leaving = new AbortController()
  const gone = assert.rejects(store.read(path, leaving.signal), { name: 'AbortError' })
  leaving.abort()
  await gone
  store.invalidate({ documents: [path] })
  stale.reject(new Error('Invalidated read failed'))
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(reported.length, 1)
  assert.equal(await store.read(path), 'Today')
  assert.equal(reads, 3)
})

test('a read ahead every caller left is cancelled, kept nowhere and not reported', async () => {
  const path = '/api/dashboard/catalog?org=fixture&document=true&pagination=grid'
  const reads: AbortSignal[] = []
  const store = createDocuments(() => (_path, _method, _body, signal) => {
    reads.push(signal!)
    return reads.length === 1 ? new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))) : Promise.resolve('Catalog')
  }, unexpectedReport)
  const idle = new AbortController()
  const ahead = assert.rejects(store.prefetch(path, idle.signal), { name: 'AbortError' })
  assert.equal(store.busy(), false)
  idle.abort()
  assert.equal(reads[0]?.aborted, true)
  assert.equal(store.arriving(path), undefined)
  await ahead
  let quiet = 0
  const unquiet = store.whenQuiet(() => { quiet++ })
  const opened = store.read(path)
  assert.equal(store.busy(), true)
  assert.equal(await opened, 'Catalog')
  assert.equal(store.busy(), false)
  assert.equal(quiet, 1)
  unquiet()
  assert.equal(reads.length, 2)
})

test('the shell stays busy until both its document and its direct host request settle', async () => {
  const document = Promise.withResolvers<string>()
  const window = Promise.withResolvers<string>()
  const store = createDocuments(() => () => document.promise, unexpectedReport)
  let quiet = 0
  const unquiet = store.whenQuiet(() => { quiet++ })
  const direct = store.foregroundRequest(() => window.promise)
  const pane = store.read('/calendar')
  document.resolve('Calendar')
  await pane
  assert.equal(store.busy(), true)
  assert.equal(quiet, 0)

  const failure = new Error('Calendar window refused')
  window.reject(failure)
  await assert.rejects(direct, cause => cause === failure)
  assert.equal(store.busy(), false)
  assert.equal(quiet, 1)
  unquiet()
})

test('read-ahead and refresh never make an opened document more recent', async () => {
  let reads = 0
  const store = createDocuments(() => async () => ++reads, unexpectedReport)
  for (let i = 0; i < 64; i++) await store.read('/' + i)
  store.visit('/0')
  store.presented('/1')
  await store.prefetch('/1')
  await store.prefetch('/unopened')
  assert.equal(reads, 64)
  assert.equal(store.held('/unopened'), undefined)
  assert.equal(store.held('/1'), 2)
  await store.read('/1')
  store.presented('/1')
  assert.equal(store.held('/1'), 65)
  await store.read('/new')
  assert.equal(store.held('/0'), 1)
  assert.equal(store.held('/1'), undefined)
})

test('a refused background refresh evicts the held screen for each terminal status', async () => {
  for (const status of [401, 403, 404]) {
    const path = '/api/dashboard/today?org=fixture'
    let allowed = true
    const store = createDocuments(() => async () => {
      if (!allowed) throw Object.assign(new Error('Read refused'), { status })
      return 'Today'
    }, unexpectedReport)
    await store.read(path)
    allowed = false
    await assert.rejects(store.read(path), { status })
    assert.equal(store.held(path), undefined)
  }
})

test('deleting an article refreshes the Blog without rereading the article behind its settings', async () => {
  const blog = '/dashboard/fixture/website/blog'
  const levels = resolveDashboardLevels(`${blog}/draft/settings`)
  const settings = levels.at(-1)!
  const article = levels.at(-2)!.documentPath
  const index = resolveDashboardLevels(blog).at(-1)!.documentPath
  const reads: string[] = []
  const store = createDocuments(() => async path => {
    reads.push(path)
    return { path }
  }, unexpectedReport)
  store.seed({ [article]: { path: article }, [index]: { path: index } })
  const refreshed: Promise<unknown>[] = []
  const disconnect = store.connect()
  const unsubscribe = [article, index].map(path => store.subscribe(Symbol(), path, () => { refreshed.push(store.read(path)) }))
  try {
    store.changed(writeDocuments(settings, levels.slice(0, -1), 'fixture'), blog)
    await Promise.all(refreshed)
    assert.deepEqual(reads, [index])
    assert.equal(store.held(article), undefined)
    assert.deepEqual(store.held(index), { path: index })
  } finally {
    unsubscribe.forEach(stop => stop())
    disconnect()
  }
})

test('a product write expires its calendar and catalog filters within its workspace', () => {
  const calendar = (product_id?: string, org = 'fixture') => businessCalendarLink(org, { product_id }).document.endpoint
  const change = { documents: [calendar('first-product'), '/api/dashboard/catalog?org=fixture&document=true'] }

  assert.equal(affectedDocument(change, calendar('first-product')), true)
  assert.equal(affectedDocument(change, calendar()), true)
  assert.equal(affectedDocument(change, calendar('second-product')), false)
  assert.equal(affectedDocument(change, businessCalendarLink('fixture', { view: 'homes', product_id: 'second-product' }).document.endpoint), true)
  assert.equal(affectedDocument(change, businessCalendarLink('other', { view: 'homes', product_id: 'second-product' }).document.endpoint), false)
  assert.equal(affectedDocument(change, calendar('first-product', 'other')), false)
  assert.equal(affectedDocument(change, '/api/dashboard/bookings/calendar?view=settings&path=%2Fdashboard%2Ffixture%2Fcalendar%2Fsettings'), false)
  assert.equal(affectedDocument(change, '/api/dashboard/catalog?org=fixture&document=true&kind=stay'), true)
})

test('a team write expires assignment forms in its workspace', () => {
  const change = { assignmentOrg: 'fixture', assignmentOrganizationId: 'org-key', documents: ['/api/dashboard/catalog?org=fixture&view=team&leaf=index'] }

  assert.equal(affectedDocument(change, '/api/dashboard/catalog?org=fixture&view=tasks&task_id=task&leaf=edit'), true)
  assert.equal(affectedDocument(change, '/api/dashboard/catalog?org=fixture&view=listing&product_id=product&screen=team'), true)
  assert.equal(affectedDocument(change, '/api/dashboard/catalog?org=fixture&view=listing&product_id=product&screen=photos'), false)
  assert.equal(affectedDocument(change, '/api/dashboard/catalog?org=other&view=tasks&task_id=task&leaf=edit'), false)
  assert.equal(affectedDocument(change, '/api/organizations/org-key/tasks/form?range=today'), true)
  assert.equal(affectedDocument(change, '/api/organizations/other-key/tasks/form?range=today'), false)
})

test('an access change discards the workspace’s prefetched Inbox before its next read', async () => {
  const inbox = '/api/messages?org=Workspace&view=screen'
  const other = '/api/messages?org=other&view=screen'
  const denied = Object.assign(new Error('Workspace access ended'), { statusCode: 404 })
  let access = true
  const store = createDocuments(() => path => access || path === other ? Promise.resolve({ path }) : Promise.reject(denied), unexpectedReport)
  await store.prefetch(inbox)
  await store.prefetch(other)
  access = false
  store.invalidate({ documents: [], access: { slug: 'Workspace', organizationId: 'org-key' } })
  assert.equal(store.held(inbox), undefined)
  assert.deepEqual(store.held(other), { path: other })
  await assert.rejects(store.read(inbox), cause => cause === denied)
})


test('workspace writers expire their dependent panes and preserve unrelated records', () => {
  const doc = (path: string) => resolveDashboardLevels(path).at(-1)!.documentPath
  const root = '/dashboard/fixture'
  const check = (path: string, affected: string[], kept: string[], documents?: string[]) => {
    const levels = resolveDashboardLevels(root + path)
    const change = writeDocuments(levels.at(-1)!, levels.slice(0, -1), 'org-key', documents && { documents })
    for (const target of affected) assert.equal(affectedDocument(change, doc(root + target)), true, target)
    for (const target of kept) assert.equal(affectedDocument(change, doc(root + target)), false, target)
  }

  check('/products/home/agreement/template', ['/products/home', '/products/home/agreement', '/products/home/agreement/pdf'], ['/products/other/agreement/pdf'])
  const agreement = resolveDashboardLevels(root + '/products/home/agreement/template')
  const agreementWrite = writeDocuments(agreement.at(-1)!, agreement.slice(0, -1), 'org-key')
  assert.equal(affectedDocument(agreementWrite, '/api/editor/organizations/org-key/products/home/agreement-template'), true)
  assert.equal(affectedDocument(agreementWrite, '/api/editor/organizations/org-key/products/other/agreement-template'), false)
  check('/calendar/settings/stay/nightly?product_id=home', ['/calendar?view=homes&product_id=home', '/products/home', '/products/home/price', '/products/home/availability'], ['/products/other/price'])
  const nights = '/calendar/nights'
  const selection = '?' + new URLSearchParams({ product_ids: JSON.stringify(['first-home', 'second-home']), from: '2027-01-02', to: '2027-01-03' })
  const otherNight = nights + '/price' + selection.replace('from=2027-01-02', 'from=2027-01-01')
  const price = nights + '/price' + selection
  const percentage = price + '&mode=percent'
  check(price, ['/calendar', nights + selection, percentage, nights + '/minimum' + selection], [otherNight])
  check(percentage, ['/calendar', nights + selection, price, nights + '/minimum' + selection], [otherNight + '&mode=percent'])
  check('/bookings/booking/refund', ['/menu', '/payments/unpaid', '/earnings/booking-value', '/insights', '/insights/rates/nightly-rate?kind=stay'], ['/products/home'])
  check('/locations/venue/name', ['/calendar?location_id=venue', '/products?kind=stay', '/products/home', '/website'], ['/earnings', '/messages'])
  check('/website/preferences/status', ['', '/website', '/website/preferences'], ['/locations', '/messages'])
  check('/messages/settings/quick-replies/example', ['/messages/settings/quick-replies?unread=1', '/messages/thread/quick-replies', '/messages/scheduled?offset=20', '/messages/thread/scheduled'], ['/messages/thread', '/earnings'])
  check('/website/reviews/review', ['/website', '/website/reviews?location_id=venue'], ['/website/reviews/other', '/earnings'])
  check('/earnings/refunds/approve?id=approval', ['', '/earnings/transactions?months=3', '/bookings/booking'],
    ['/bookings/other', '/website'], [doc(root + '/bookings/booking')])
  check('/bookings/booking/payment', ['', '/earnings/refunds', '/bookings/booking'], ['/bookings/other', '/website'])
})

test('the calendar Fees list is an index level that opens each fee as a leaf', () => {
  const settings = (path: string) => `/api/dashboard/bookings/calendar?view=settings&path=${encodeURIComponent(`/dashboard/fixture/calendar/settings/stay${path}?product_id=home`)}`
  assert.deepEqual(resolveDashboardLevels('/dashboard/fixture/calendar/settings/stay/fees/pet?product_id=home').slice(-3).map(level => [level.id, level.index, level.documentPath]), [
    ['calendar-stay-settings', true, settings('')],
    ['calendar-stay-fees', true, settings('/fees')],
    ['calendar-stay-fee', false, settings('/fees/pet')],
  ])
})

test('booking forms leave their own query behind and keep the Calendar start day', () => {
  const reservation = '/dashboard/fixture/calendar/reservation/visit'
  const calendar = 'view=month&from=2027-01-01'
  const [baseCalendar, baseRecord] = resolveDashboardLevels(`${reservation}?${calendar}`)
  for (const [leaf, local, documentQuery] of [
    ['change', 'change_from=2027-02-01', { from: '2027-02-01' }],
    ['extension', 'extension_from=2027-02-01&to=2027-02-07&version=4', { from: '2027-02-01', to: '2027-02-07', version: '4' }],
    ['payment', 'period_start=2027-02-01&rent_action=request', { period_start: '2027-02-01', rent_action: 'request' }],
  ] as const) {
    const [calendarPane, recordPane, form] = resolveDashboardLevels(`${reservation}/${leaf}?${calendar}&${local}`)
    assert.equal(calendarPane?.documentPath, baseCalendar?.documentPath)
    assert.equal(recordPane?.documentPath, baseRecord?.documentPath)
    const query = new URL(form!.documentPath, 'https://dashboard.local').searchParams
    assert.equal(query.get('back'), `${reservation}?${calendar}`)
    for (const [key, value] of Object.entries(documentQuery)) assert.equal(query.get(key), value)
  }
  const initialChange = resolveDashboardLevels(`${reservation}/change?${calendar}`).at(-1)!
  assert.equal(new URL(initialChange.documentPath, 'https://dashboard.local').searchParams.has('from'), false)
})

test('a conversation keeps the list it was opened from, and opened by its address reads the list that holds it', () => {
  const list = (url: string) => shownDashboardLevels(url).find(level => level.id === 'organization-messages')!
  const messages = '/dashboard/fixture/messages'
  const read = '/api/messages?view=screen&mailbox=current&org=fixture'
  assert.equal(list(messages).documentPath, read)
  openingFrom(list(messages), messages + '/one')
  assert.equal(list(messages + '/one').documentPath, read)
  assert.equal(list(messages + '/one/reservation/stay').documentPath, read)
  assert.equal(list(messages + '/two').documentPath, read + '&conversation_id=two')
  // Messaging settings opened over that list stands over it too.
  openingFrom(list(messages + '/two'), messages + '/settings')
  assert.equal(list(messages + '/settings').documentPath, read + '&conversation_id=two')
  const unread = list(messages + '?unread=1')
  openingFrom(unread, messages + '/one?unread=1')
  assert.equal(list(messages + '/one/reservation/stay').documentPath, unread.documentPath)
  // Opened by an address that names a filter, the list keeps the filter and holds the conversation; a search lists what it finds.
  assert.equal(list(messages + '/three?kind=all').documentPath, '/api/messages?kind=all&view=screen&mailbox=current&org=fixture&conversation_id=three')
  assert.equal(list(messages + '/three?q=omar').documentPath, '/api/messages?q=omar&view=screen&mailbox=current&org=fixture')
  // Leaving Messages forgets it: the conversation's next address reads the list that holds it.
  shownDashboardLevels('/dashboard/fixture')
  assert.equal(list(messages + '/one').documentPath, read + '&conversation_id=one')
})
