import { resolveDashboardLevels } from '../../shared/dashboard-route.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDocuments } from '../../apps/dashboard/src/shell/documents.ts'
import { affectedDocument, writeDocuments } from '../../shared/dashboard-document-change.ts'
import { businessCalendarLink } from '../../shared/business-calendar.ts'

test('the destination consumes the read started by navigation even if it already finished', async () => {
  const path = '/api/dashboard/catalog?org=fixture&view=listing&product_id=home'
  const reads: string[] = []
  const store = createDocuments(() => async endpoint => {
    reads.push(endpoint)
    return { read: reads.length }
  })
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
  })
  await store.prefetch(inbox, 1000)
  const prefetch = store.prefetch(task, 1000)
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
  const store = createDocuments(() => () => Promise.reject(++reads === 1 ? first : opened))

  await assert.rejects(store.prefetch(path, 1000), cause => cause === first)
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
  })
  const ahead = store.prefetch(path, 1000, source.signal)
  store.promote(path)
  source.abort()
  const opened = store.read(path)
  answer.resolve({ title: 'Reservation' })
  assert.equal(requests.length, 1)
  assert.equal(requests[0]?.aborted, false)
  assert.deepEqual(await opened, { title: 'Reservation' })
  assert.strictEqual(await ahead, await opened)
})

test('a product write expires its calendar and catalog filters within its workspace', () => {
  const calendar = (product_id?: string, org = 'fixture') => businessCalendarLink(org, { product_id }).document.endpoint
  const change = { documents: [calendar('first-product'), '/api/dashboard/catalog?org=fixture&document=true'] }

  assert.equal(affectedDocument(change, calendar('first-product')), true)
  assert.equal(affectedDocument(change, calendar()), true)
  assert.equal(affectedDocument(change, calendar('second-product')), false)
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
  const store = createDocuments(() => path => access || path === other ? Promise.resolve({ path }) : Promise.reject(denied))
  await store.prefetch(inbox, 10_000)
  await store.prefetch(other, 10_000)
  access = false
  store.invalidate({ documents: [], access: { slug: 'Workspace', organizationId: 'org-key' } })
  assert.equal(store.held(inbox), undefined)
  assert.deepEqual(store.held(other), { path: other })
  await assert.rejects(store.read(inbox), cause => cause === denied)
})


test('workspace writers expire their dependent panes and preserve unrelated records', () => {
  const doc = (path: string) => resolveDashboardLevels(path).at(-1)!.documentPath
  const root = '/dashboard/fixture'
  const check = (path: string, affected: string[], kept: string[], documents: string[] = []) => {
    const levels = resolveDashboardLevels(root + path)
    const change = writeDocuments(levels.at(-1)!, levels.slice(0, -1), 'org-key', { documents })
    for (const target of affected) assert.equal(affectedDocument(change, doc(root + target)), true, target)
    for (const target of kept) assert.equal(affectedDocument(change, doc(root + target)), false, target)
  }

  check('/locations/venue/name', ['/calendar?location_id=venue', '/products?kind=stay', '/website'], ['/earnings', '/messages'])
  check('/website/preferences/status', ['/website', '/website/preferences'], ['/locations', '/messages'])
  check('/messages/automatic/example', ['/messages/automatic?product_id=home', '/messages/scheduled?offset=20', '/messages/thread/scheduled'], ['/messages/thread', '/earnings'])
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
