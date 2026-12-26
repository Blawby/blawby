import { expect, test } from '@playwright/test'
import { z } from 'zod'
import { insightsIndexSchema, insightsOverviewSchema, insightsPageSchema } from '../../shared/insights-contract'
import { paymentMoney } from '../../shared/payment-display'
import { dashboardPresentationSchema } from '../../shared/dashboard-presentation-contract'
import { arrivedEarnings, type EarningsPerformance } from '../../shared/earnings-display'
import { layoutDocumentSchema } from '../../shared/dashboard-layout'

const text = z.string()
const monthRow = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), paid: z.number().int(), refunded: z.number().int() })
const earningsShape = z.object({ currency: z.string(), months: z.array(monthRow).length(12), comparison: z.object({ year: z.number().int(), months: z.array(monthRow).length(12) }).optional() })
const nullableText = text.nullable()
const assignee = z.object({ type: z.literal('member'), id: text, name: text, initial: text, you: z.boolean() })
const feed = z.object({ assignees: z.array(assignee), resolved_at: text })

test('the deployed dashboard reconnects and refreshes its inbox without a global warning', async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  if (!baseURL) throw new Error('Set PLAYWRIGHT_PREVIEW_URL for the deployed environment')
  const email = process.env.CANARY_LOGIN_EMAIL
  const password = process.env.CANARY_LOGIN_PASSWORD
  if (!email || !password) throw new Error('Configure the deployed canary login')
  const signIn = await page.request.post('/api/auth/sign-in/email', {
    headers: { origin: new URL(baseURL).origin }, data: { email, password, rememberMe: false },
  })
  expect(signIn.status(), 'Browser canary sign-in').toBe(200)
  const connected = page.waitForEvent('websocket', { predicate: socket => new URL(socket.url()).pathname === '/api/dashboard/guest-inbox/socket' })
  const heartbeat = connected.then(socket => socket.waitForEvent('framereceived', { predicate: frame => frame.payload === 'pong', timeout: 25_000 }))
  const document = await page.goto('/dashboard/saltleaf-stays-demo/messages')
  expect(document?.status()).toBe(200)
  await heartbeat
  await expect(page.getByTestId('dashboard-nav')).toBeVisible()
  const closed = (await connected).waitForEvent('close')
  await page.context().setOffline(true)
  await closed
  await expect(page.getByTestId('dashboard-status-banner')).toHaveCount(0)
  const reconnected = page.waitForEvent('websocket', { predicate: socket => new URL(socket.url()).pathname === '/api/dashboard/guest-inbox/socket' })
  const recoveredHeartbeat = reconnected.then(socket => socket.waitForEvent('framereceived', { predicate: frame => frame.payload === 'pong', timeout: 25_000 }))
  // The web Inbox refreshes the screen document it renders.
  const refreshed = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/api/messages' && url.searchParams.get('view') === 'screen' && response.request().method() === 'GET'
  })
  await page.context().setOffline(false)
  const inbox = await refreshed
  expect(inbox.status()).toBe(200)
  const screen = layoutDocumentSchema.parse(await inbox.json()).screen
  expect(screen.title).toBe('Messages')
  await recoveredHeartbeat
  await expect(page.getByTestId('dashboard-status-banner')).toHaveCount(0)
})

// TodayWork in App Store build 39 (iOS commit d0d572b148e3c18f28b8e0422873ed85b3e88644).
const website = z.object({
  address: text, preview_url: text, preview_label: text, status_label: text,
  action: z.object({ label: text, to: text, type: z.enum(['publish', 'visit']) }),
})
const side = z.object({ label: text, time: text, guest: nullableText })
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('complete'), label: text }),
  z.object({ type: z.literal('open'), label: text, path: text }),
  z.object({ type: z.literal('reopen'), label: text }),
])
const task = z.object({
  id: text, kind: text, status: z.enum(['open', 'done', 'skipped', 'cancelled']), version: z.number().int(),
  face: z.enum(['photo', 'compact']), title: text,
  tag: nullableText, image_url: nullableText, status_line: nullableText, when: nullableText,
  detail: nullableText, error: nullableText, note: nullableText, notes: nullableText, booking_id: nullableText,
  avatar: z.object({ initial: text, tone: z.enum(['warm', 'cool']) }).nullable(),
  person: assignee.nullable(), assignee: assignee.nullable(), action: action.nullable(),
  sheet: z.object({ heading: text, title: text, date: nullableText, checkout: side.nullable(), checkin: side.nullable() }),
  outcome: z.object({
    note: nullableText, photos: z.array(z.object({ id: text, url: text, thumbnail_url: text })),
    closed_at: text, closed_by: nullableText,
  }).nullable(),
  can: z.object({ complete: z.boolean(), skip: z.boolean(), reopen: z.boolean(), assign: z.boolean(), edit: z.boolean() }),
  dismiss: z.object({ label: text }).nullish(),
})
const shipped = feed.extend({
  website: website.nullable(),
  tasks: z.array(z.object({ id: text, title: nullableText, subtitle: nullableText, tasks: z.array(task) })),
  opportunities: z.array(z.object({ id: text, status_line: text, title: text, detail: text, path: text })),
  opportunity_issues: z.array(text),
})

// BusinessToday in TestFlight build 44 (iOS commit 3eb33e5c387ac1df13f95cad2f95b4f19a09b56a).
const candidate = feed.extend({
  title: text,
  cards: z.array(z.object({
    id: text, when: nullableText, image_url: nullableText, headline: text, line: nullableText,
    icon: z.enum(['i-lucide-house', 'i-lucide-ticket', 'i-lucide-scale', 'i-lucide-utensils',
      'i-lucide-calendar-check', 'i-lucide-list-checks', 'i-lucide-credit-card']),
    action: z.object({ title: text, detail: text }), to: nullableText, draft: nullableText,
    done: z.object({ path: text }).nullable(),
    claim: z.object({ path: text, version: z.number().int(), label: text }).nullish(),
  })),
  claim_options: z.object({
    roles: z.array(z.object({ value: text, label: text })),
    listings: z.array(z.object({ listing_id: text, label: text })),
  }).nullish(),
})

test('native Today and Upcoming support the shipped and candidate iOS builds', async ({ baseURL }) => {
  if (!baseURL) throw new Error('Set PLAYWRIGHT_PREVIEW_URL for the deployed environment')
  const origin = new URL(baseURL).origin
  const email = process.env.CANARY_LOGIN_EMAIL
  const password = process.env.CANARY_LOGIN_PASSWORD
  if (!email || !password) throw new Error('Configure the deployed canary login')

  // Native clients take the token from the sign-in response and send no browser cookies.
  const signIn = await fetch(new URL('/api/auth/sign-in/email', origin), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: origin },
    body: JSON.stringify({ email, password, rememberMe: false }), redirect: 'error', signal: AbortSignal.timeout(12_000),
  })
  expect(signIn.status, 'Native canary sign-in').toBe(200)
  const token = signIn.headers.get('set-auth-token')
  if (!token) throw new Error('Better Auth did not issue a native bearer token')

  await Promise.all(['today', 'upcoming'].map(async (range) => {
    const url = new URL('/api/dashboard/today', origin)
    url.search = new URLSearchParams({ org: 'saltleaf-stays-demo', range }).toString()
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(12_000),
    })
    expect(response.status, `Native ${range} response`).toBe(200)
    const body: unknown = await response.json()
    for (const [build, schema] of [[39, shipped], [44, candidate]] as const) {
      const result = schema.safeParse(body)
      const invalidFields = result.success ? [] : result.error.issues.map(issue => issue.path.join('.') || '(response)')
      expect.soft(invalidFields, `iOS build ${build} cannot decode ${range}`).toEqual([])
    }
  }))
})


test('native Performance and Earnings preserve their metric values in one D1 round trip', async ({ baseURL }) => {
  test.setTimeout(90_000)
  if (!baseURL) throw new Error('Set PLAYWRIGHT_PREVIEW_URL for the deployed environment')
  const origin = new URL(baseURL).origin
  const email = process.env.CANARY_LOGIN_EMAIL, password = process.env.CANARY_LOGIN_PASSWORD
  if (!email || !password) throw new Error('Configure the deployed canary login')
  const signIn = await fetch(new URL('/api/auth/sign-in/email', origin), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password, rememberMe: false }), redirect: 'error', signal: AbortSignal.timeout(12_000),
  })
  expect(signIn.status).toBe(200)
  const token = signIn.headers.get('set-auth-token')
  if (!token) throw new Error('Better Auth did not issue a native bearer token')
  const read = async (path: string, query: Record<string, string> = {}) => {
    const url = new URL(path, origin)
    url.search = new URLSearchParams({ org: 'saltleaf-stays-demo', ...query }).toString()
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(12_000) })
    expect(response.status, path).toBe(200)
    expect(response.headers.get('x-d1-round-trip-count'), path).toBe('1')
    return response.json() as Promise<unknown>
  }
  const index = insightsIndexSchema.parse(await read('/api/dashboard/insights'))
  const overview = insightsOverviewSchema.parse(await read('/api/dashboard/insights/overview', { days: '30' }))
  expect(overview.sections.map(section => section.id)).toEqual(expect.arrayContaining(['quality', 'rates', 'conversion']))
  expect(overview.summary.map(metric => `${metric.page}/${metric.key}`)).toEqual(['rates/occupancy-rate/nights_booked', 'rates/nightly-rate/income', 'quality/overall-rating/five_star'])
  expect(overview.sections.flatMap(section => section.metrics.map(metric => metric.page))).toEqual(expect.arrayContaining(['quality/overall-rating', 'rates/occupancy-rate', 'rates/nightly-rate', 'conversion/booking-conversion', 'conversion/lead-time', 'conversion/returning']))
  const available = new Set<string>(index.sections.flatMap(section => section.pages.map(page => page.id)))
  for (const pageId of new Set(overview.sections.flatMap(section => section.metrics.map(metric => metric.page)))) {
    expect(available.has(pageId), pageId).toBe(true)
    const detail = insightsPageSchema.parse(await read(`/api/dashboard/insights/${pageId}`, { start_date: overview.range.start_date, end_date: overview.range.end_date }))
    for (const metric of [...overview.summary, ...overview.sections.flatMap(section => section.metrics)].filter(metric => metric.page === pageId)) {
      expect(detail.metrics.find(value => value.key === metric.key)?.display, `${pageId}/${metric.key}`).toBe(metric.display)
    }
  }
  const from = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10)
  const to = new Date(Date.now() + 31 * 86_400_000).toISOString().slice(0, 10)
  const homes = z.object({ homes: z.array(z.object({ home: z.object({ product_id: z.string() }) })) })
    .parse(await read('/api/dashboard/bookings/calendar', { unit: 'nights', from, to })).homes.map(entry => entry.home.product_id)
  const grid = z.object({
    from: z.string(), to: z.string(), presentation: z.object({ day_header_height: z.number(), settings_label: z.string() }),
    homes: z.array(z.object({ home: z.object({ product_id: z.string() }), nights: z.array(z.object({ date: z.string() })) })),
    home_context: z.object({ homes: z.array(z.object({ product_id: z.string() }).passthrough()), manage: z.boolean() }),
  }).parse(await read('/api/dashboard/bookings/calendar', { unit: 'nights', from, to, product_ids: JSON.stringify(homes), include_homes: 'true' }))
  expect(grid.from).toBe(from)
  expect(grid.to).toBe(to)
  expect(grid.home_context.homes.length).toBeGreaterThan(0)
  expect(grid.homes.map(entry => entry.home.product_id)).toEqual(grid.home_context.homes.map(home => home.product_id))
  for (const entry of grid.homes) expect(entry.nights).toHaveLength(45)
  for (const home of grid.home_context.homes) {
    const { home: { photo_rooms: _rooms, accessibility: _accessibility, ...record } } = await read(`/api/dashboard/stay-homes/${home.product_id}`) as { home: Record<string, unknown> }
    // The night sheet's homes are the homes' settings; their photos are not sent.
    expect(home).toEqual({ ...record, photos: [] })
  }
  const month = new Date().toISOString().slice(0, 7)
  const landing = await read('/api/dashboard/payments', { view: 'overview', year: month.slice(0, 4), month }) as { month: string; performance: EarningsPerformance; payouts: unknown }
  expect(landing.month).toBe(month)
  earningsShape.parse(landing.performance)
  const earnings = await read('/api/dashboard/payments', { view: 'performance', year: month.slice(0, 4), month, comparison: 'previous_year' }) as EarningsPerformance
  earningsShape.parse(earnings)
  expect(earnings.months.find(row => row.month === month)).toEqual(landing.performance.months.find(row => row.month === month))
  expect(earnings.comparison?.year).toBe(Number(month.slice(0, 4)) - 1)
  expect(earnings.comparison?.months).toHaveLength(12)
  const membershipsResponse = await fetch(new URL('/api/auth/organization/list', origin), { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(12_000) })
  expect(membershipsResponse.status).toBe(200)
  const memberships = z.array(z.object({ id: z.string(), slug: z.string() })).parse(await membershipsResponse.json())
  // The whole Menu must use one batch and agree with the canonical financial report.
  for (const org of ['saltleaf-stays-demo', 'cedar-legal-demo', 'ember-slice-demo']) {
    const menu = z.object({ title: z.string(), presentation: dashboardPresentationSchema,
      cards: z.array(z.object({ id: z.string(), title: z.string(), value: z.string(), detail: z.string(), bars: z.array(z.number()), amount: z.number().optional(), currency: z.string().optional(), month: z.string().optional() })),
      insights: insightsIndexSchema,
    }).parse(await read('/api/dashboard/menu', { org }))
    expect(menu.cards.map(card => card.id)).toEqual(['earnings', 'insights'])
    expect(menu.insights.sections.find(section => section.id === 'quality')?.pages.map(page => page.id)).toContain('quality/overall-rating')
    const organization = memberships.find(value => value.slug === org)
    if (!organization) throw new Error(`Missing review workspace ${org}`)
    const records = z.object({ reviews: z.array(z.object({ rating: z.number(), status: z.string() })) }).parse(await read(`/api/editor/organizations/${organization.id}/reviews`, { org }))
    const eligible = records.reviews.filter(review => review.status === 'approved')
    const rating = eligible.length ? (eligible.reduce((sum, review) => sum + review.rating, 0) / eligible.length).toFixed(1) : null
    expect(menu.cards[1]!.value).toBe(rating === null ? 'No ratings yet' : `★ ${rating}`)
    expect(menu.cards[1]!.detail).toBe(`${eligible.length} ${eligible.length === 1 ? 'review' : 'reviews'}`)

    const card = menu.cards[0]!
    const report = await read('/api/dashboard/payments', { org, view: 'performance', year: month.slice(0, 4), month }) as EarningsPerformance
    earningsShape.parse(report)
    const current = report.months.find(row => row.month === month)!
    const arrived = arrivedEarnings(current)
    expect(card.amount).toBe(arrived)
    expect(card.value).toBe(paymentMoney(arrived, report.currency))
    expect(card.currency).toBe(report.currency)
    expect(card.bars).toEqual(report.months.map(arrivedEarnings))
    expect(menu.presentation).toEqual(overview.presentation)
  }

})
