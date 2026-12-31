import { findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { expect, test, type APIResponse } from '@playwright/test'
import { acceptOrganizationInvitation, authRequestHeaders, loginAs, sendOrganizationInvitation } from './helpers/auth'
import { captureWholePage, dismissPreviewToolbar, openTenantPage, embeddedDashboardDocument } from './helpers'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import { seededSiteHeaders } from './test-env'
import { seededTenant } from './seed/manifest'
import type { Product } from '../../server/types/products'
import type { BusinessToday } from '../../shared/dashboard-today'
import type { TaskView } from '../../server/domain/tasks'
import type { ConversationPage } from '../../shared/messages-contract'
import type { DashboardBookingDetails } from '../../server/utils/dashboard-booking-details'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen'
import { resolveDashboardLevels } from '../../shared/dashboard-route'

const SLUG = 'harbor-legal-aid'
const DASHBOARD = `/dashboard/${SLUG}`
const ACTOR = 'user-e2e-ncls-consultation-owner'

async function body<T>(response: Pick<APIResponse, 'status' | 'text' | 'json'>, status: number): Promise<T> {
  expect(response.status(), await response.text()).toBe(status)
  return response.json() as Promise<T>
}

test('an assigned staff member reviews a consultation from Calendar while Today holds only their own work', async ({ page, browser, request, baseURL }, testInfo) => {
  test.setTimeout(120_000)
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Provider hours and roles use disposable local data only')
  const ORGANIZATION = seededTenant('legal').organizationId
  const EDITOR = `/api/editor/organizations/${ORGANIZATION}`
  const release = await acquireTenantMutationLock(testInfo, ORGANIZATION)
  const memberContext = await browser.newContext()
  // The client reads the practice's hours in UTC, the attorney's own zone here.
  const clientContext = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1280, height: 900 } })
  let product: Product | null = null
  let requestId: string | null = null
  let bookingId: string | null = null
  let scheduleWritten = false
  let roleChanged = false
  const failures: unknown[] = []
  try {
  const ownerId = 'user-e2e-ncls-owner'
  await loginAs(page.request, baseURL!, ownerId)
  await loginAs(memberContext.request, baseURL!, ACTOR)
  const members = await body<{ members: Array<{ id: string; userId: string; role: string }> }>(
    await page.request.get('/api/dashboard/members', { params: { org: SLUG } }), 200)
  const actor = members.members.find(member => member.userId === ACTOR)
  expect(actor, 'The canonical actor fixture already belongs to Harbor Legal Aid').toBeTruthy()
  if (!actor) throw new Error('The assigned-staff actor fixture is missing')
  const owner = members.members.find(member => member.userId === ownerId)
  if (!owner) throw new Error('The owner attorney fixture is missing')
  let responsibleMemberId = actor.id
  const schedulePath = `/api/organizations/${ORGANIZATION}/members/${actor.id}/scheduling`
  type Schedule = { timezone: string; weekly: Array<{ weekday: number; start: string; end: string }>; time_off: Array<{ start: string; end: string }>; public_name: string | null; public_photo_url: string | null; public_bio: string | null; public_approved: number; updated_at: string }
  const previousSchedule = (await body<{ scheduling: Schedule | null }>(await page.request.get(schedulePath), 200)).scheduling
  const consultationMode = async () => (await body<{ settings: { consultation_mode: string } }>(
    await page.request.get('/api/dashboard/settings', { params: { org: SLUG } }), 200)).settings.consultation_mode
  const previousMode = await consultationMode()
  // A weekday at least two days out, inside the practice area attorney's Monday-to-Friday hours, so the consultation can be handed to them.
  const dayDate = new Date(Date.now() + 2 * 86_400_000)
  while (dayDate.getUTCDay() === 0 || dayDate.getUTCDay() === 6) dayDate.setUTCDate(dayDate.getUTCDate() + 1)
  const day = dayDate.toISOString().slice(0, 10)
  const guestName = `Maya Chen${Date.now()}`
  const guestFirstName = guestName.split(' ')[0]!
  try {
    // The consultation's host is this attorney, and publishing it needs their published profile.
    await body(await page.request.put(schedulePath, { data: { timezone: 'UTC', weekly: [{ weekday: dayDate.getUTCDay(), start: '14:00', end: '14:45' }], time_off: [], updated_at: previousSchedule?.updated_at ?? null, public_name: 'Assigned attorney', public_approved: true } }), 200)
    scheduleWritten = true
    product = (await body<{ product: Product }>(await page.request.post(`${EDITOR}/products`, { data: {
      kind: 'service', active: true, name: `Today assigned consultation ${Date.now()}`, description: 'A local appointment that verifies the assigned staff dashboard.',
      details: { preparation: 'Bring your consultation questions.' },
      variants: [{ name: 'Online', prices: [{ unit_amount: 0, currency: 'USD' }] }],
    } }), 201)).product
    expect(product.image, 'The authored consultation has no Product photo').toBeNull()
    await body(await page.request.put(`${EDITOR}/products/${product.id}/booking`, { data: { duration_minutes: 45, default_capacity: 1,
      confirmation_mode: 'review', online_payment_required: false, scheduling_mode: 'provider', assigned_member_id: actor.id, held_online: true } }), 200)
    await body(await page.request.put(`${EDITOR}/products/${product.id}/publication`, { data: { published: true } }), 200)
    await body(await page.request.put(`${EDITOR}/consultation`, { data: { mode: 'native' } }), 200)
    const headers = seededSiteHeaders('legal')
    const availabilityPath = `/api/public/products/${product.slug}/availability`
    const availabilityParams = { location_id: 'online', from: day, to: new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10) }
    const availability = await body<{ sessions: Array<{ id: string; starts_at: string; ends_at: string; timezone: string }> }>(
      await request.get(availabilityPath, { headers, params: availabilityParams }), 200)
    const session = availability.sessions.find(slot => slot.starts_at === `${day}T14:00:00.000Z`)
    expect(session, 'The saved provider hours expose an actual bookable future consultation').toBeTruthy()
    if (!session) throw new Error('The provider appointment is not bookable')
    expect(product.page, 'the consultation has its bound public page').toBeTruthy()
    const practiceAreaURL = new URL(product.page!.path, baseURL!)
    const scheduleURL = new URL('/schedule', baseURL!)
    const inquiryPage = await clientContext.newPage()
    await openTenantPage(inquiryPage, scheduleURL.href, headers)
    const consultations = inquiryPage.getByRole('region', { name: 'Choose your consultation' })
    const listedConsultation = consultations.locator('article').filter({ has: inquiryPage.getByRole('heading', { name: product.name, exact: true }) })
    await expect(listedConsultation.getByText('1 client max', { exact: true })).toBeVisible()
    await listedConsultation.screenshot({ path: testInfo.outputPath('legal-walk-schedule-capacity.png') })
    await body(await page.request.put(`${EDITOR}/consultation`, { data: { mode: 'native_disabled' } }), 200)
    expect(await consultationMode()).toBe('native_disabled')
    expect(await body(await request.get(availabilityPath, { headers, params: availabilityParams }), 200)).toMatchObject({ sessions: [] })
    expect(await body(await request.get(`/api/public/products/${product.slug}/quote`, {
      headers, params: { product_session_id: session.id, party_size: 1 },
    }), 409)).toMatchObject({ message: 'Contact the office to request a consultation.' })
    const publicBookingPath = `/api/public/products/${product.slug}/book`
    expect(await body(await request.post(publicBookingPath, { headers, data: {
      product_session_id: session.id, party_size: 1, guest_name: guestName,
      guest_email: `inquiries-only-${Date.now()}@playwright.example`, idempotency_key: `inquiries-only-${session.id}`,
    } }), 409)).toEqual({ error: 'Contact the office to request a consultation.' })
    await inquiryPage.reload()
    await expect(consultations).toHaveCount(0)
    practiceAreaURL.searchParams.set('book', '1')
    await inquiryPage.goto(practiceAreaURL.href)
    await expect(inquiryPage.getByRole('heading', { name: product.name, exact: true, level: 1 })).toBeVisible()
    await expect(inquiryPage.getByRole('link', { name: 'Enquire', exact: true }).filter({ visible: true })).toBeVisible()
    await expect(inquiryPage.locator('label[for="product-booking-toggle"]')).toHaveCount(0)
    await expect(inquiryPage.getByRole('dialog')).toHaveCount(0)
    await captureWholePage(inquiryPage, testInfo.outputPath('legal-walk-inquiries-only.png'))
    await inquiryPage.close()
    await body(await page.request.put(`${EDITOR}/consultation`, { data: { mode: 'native' } }), 200)
    // The client requests the consultation on the practice area's own public page.
    const client = await clientContext.newPage()
    await openTenantPage(client, new URL(product.page!.path, baseURL!).href, headers)
    await expect(client.getByRole('heading', { name: product.name, exact: true, level: 1 })).toBeVisible()
    await expect(client.getByText('Attorney: Assigned attorney', { exact: true })).toBeVisible()
    await expect(client.getByRole('heading', { name: 'Attorney', exact: true, level: 2 })).toBeVisible()
    await expect(client.getByRole('link', { name: 'Send message', exact: true })).toBeVisible()
    await client.getByRole('button', { name: 'Request Consultation', exact: true }).click()
    const requestDialog = client.getByRole('dialog', { name: product.name, exact: true })
    await requestDialog.getByRole('button', { name: '2:00 PM Available', exact: true }).first().click()
    await requestDialog.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(requestDialog.getByLabel('Phone number (Optional)', { exact: true })).toHaveValue('')
    await requestDialog.screenshot({ path: testInfo.outputPath('legal-walk-optional-phone.png') })
    await requestDialog.getByLabel('Full name', { exact: true }).fill(guestName)
    await requestDialog.getByLabel('Email address', { exact: true }).fill(`today-assigned-${Date.now()}@playwright.example`)
    const submitted = client.waitForResponse(response => new URL(response.url()).pathname === publicBookingPath && response.request().method() === 'POST')
    await requestDialog.getByRole('button', { name: 'Request Consultation', exact: true }).click()
    const submission = await submitted
    expect(submission.request().postDataJSON()).toMatchObject({ product_session_id: session.id, guest_name: guestName })
    const booked = await body<{ conversation_id: string; booking_id: string; status: string }>(submission, 201)
    await expect(client).toHaveURL(/\/bookings\/confirmed/)
    await expect(client.getByRole('heading', { name: `Thank you, ${guestName}!`, exact: true, level: 1 })).toBeVisible()
    await expect(client.getByText('Request received', { exact: true })).toBeVisible()
    requestId = booked.conversation_id
    bookingId = booked.booking_id
    expect(booked.status).toBe('pending')
    const bookingPath = `${DASHBOARD}/bookings/${bookingId}`
    const conversationPath = `${DASHBOARD}/messages/${requestId}`
    const reservationPath = `${conversationPath}/reservation/${bookingId}`
    const conversationWithReservationPath = `${reservationPath}?pane=beside`
    const read = await body<{ booking: DashboardBookingDetails }>(
      await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)
    expect(read.booking).toMatchObject({ status: 'pending', assigned_member_id: actor.id, location_title: 'Online' })
    await body(await page.request.post('/api/auth/organization/update-member-role', {
      headers: authRequestHeaders(baseURL!), data: { organizationId: ORGANIZATION, memberId: actor.id, role: 'member' },
    }), 200)
    roleChanged = true
    // Organization-wide surfaces conceal what a member's role cannot reach with 404.
    const deniedAnalytics = await memberContext.request.get('/api/dashboard/analytics', { params: { org: SLUG } })
    expect(deniedAnalytics.status(), await deniedAnalytics.text()).toBe(404)
    const officeIndex = await body(await memberContext.request.get('/api/dashboard/locations', { params: { org: SLUG, organization: 'true', status: 'all' } }), 200)
    expect(officeIndex).toMatchObject({ title: 'Offices', can_create: false, locations: [] })
    const ownerOffices = await body<{ locations: Array<{ id: string }> }>(await page.request.get('/api/dashboard/locations', { params: { org: SLUG, organization: 'true', status: 'all' } }), 200)
    expect(ownerOffices.locations).toContainEqual(expect.objectContaining({ id: seededTenant('legal').locations.raleigh!.id }))
    const assignedRead = await body<{ booking: DashboardBookingDetails }>(
      await memberContext.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)
    expect(assignedRead.booking).toMatchObject({ conversation_id: requestId, assigned_member_id: actor.id })

    // A member's Today shows the request waiting for their decision, with no money. The card opens the client's
    // conversation with the consultation beside it where there is room.
    const when = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en', { timeZone: session.timezone, ...options }).format(new Date(session.starts_at))
    const today = await body<BusinessToday>(await memberContext.request.get('/api/dashboard/today', { params: { org: SLUG } }), 200)
    expect([today.title, today.cards]).toEqual(['You have 1 request', [{
      id: `booking:${bookingId}`, // This read sends no viewer zone, as the released iOS app does not, so the time names the practice's zone (UTC here).
      when: `${when({ weekday: 'short', month: 'short', day: 'numeric' })} · ${when({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}`, image_url: null, guest: { image_url: null, initial: guestFirstName.charAt(0) }, icon: 'i-lucide-scale', done: null,
      headline: `${guestFirstName} wants to book`, line: `${product.name} · Online`, action: { title: 'Review the request', detail: '', icon: 'i-lucide-calendar-check' }, to: conversationWithReservationPath, destination: null, draft: null,
    }]])

    const memberPage = await memberContext.newPage()
    await dismissPreviewToolbar(memberPage)
    const requestToday = await memberContext.newPage()
    await requestToday.setViewportSize({ width: 1440, height: 900 })
    const requestFrame = await requestToday.goto(DASHBOARD)
    expect(requestFrame?.status()).toBe(200)
    const frame = await requestFrame!.text()
    expect(frame).toContain('data-first-part="today-schedule"')
    await expect(requestToday.getByTestId('today-title')).toHaveText('You have 1 request')
    await expect(requestToday.locator('[data-testid^="today-section:"]')).toHaveCount(0)
    for (const size of [{ width: 375, height: 812 }, { width: 1280, height: 900 }]) {
      await requestToday.setViewportSize(size)
      await captureWholePage(requestToday, testInfo.outputPath(`stay-host-parity-legal-today-${size.width}.png`))
    }
    await requestToday.close()
    expect((await memberPage.goto(new URL(`${DASHBOARD}/locations`, baseURL!).href))?.status()).toBe(200)
    const offices = memberPage.locator('#dashboard-panel-locations')
    await expect(offices.getByRole('heading', { name: 'Offices', exact: true })).toBeVisible()
    await expect(offices.getByText('No offices assigned', { exact: true })).toBeVisible()
    await expect(offices.getByRole('link', { name: /^Add (office|your first office)$/ })).toHaveCount(0)
    await captureWholePage(memberPage, testInfo.outputPath('legal-walk-offices-staff.png'))
    expect((await memberPage.goto(`${DASHBOARD}/tasks`))?.status()).toBe(200)
    await expect(memberPage.getByTestId('task-kind-all')).toBeVisible()
    for (const kind of ['turnover', 'maintenance', 'order_fulfillment']) await expect(memberPage.getByTestId(`task-kind-${kind}`)).toHaveCount(0)
    await memberPage.getByTestId('task-kinds').screenshot({ path: testInfo.outputPath('legal-walk-tasks-staff.png') })
    const productPath = `${DASHBOARD}/products/${product.id}`
    expect((await memberPage.goto(new URL(`${productPath}/description`, baseURL!).toString()))?.status()).toBe(200)
    const legalCards = memberPage.locator('#dashboard-panel-product')
    await expect(legalCards).toBeVisible()
    await expect(legalCards.getByTestId('catalog-name')).toContainText(product.name)
    await expect(memberPage.getByRole('link', { name: 'View', exact: true })).toHaveCount(0)
    await expect(memberPage.getByRole('link', { name: 'Translations', exact: true })).toHaveCount(0)
    await expect(legalCards.getByTestId('catalog-page')).not.toHaveAttribute('href')
    const description = `${product.description} Bring your questions about this legal consultation.`
    const descriptionLeaf = memberPage.locator('#dashboard-panel-product-description')
    await descriptionLeaf.getByRole('textbox', { name: 'Short description', exact: true }).fill(description)
    const savedDescription = memberPage.waitForResponse(response => new URL(response.url()).pathname === `${EDITOR}/products/${product!.id}` && response.request().method() === 'PATCH')
    await descriptionLeaf.getByRole('button', { name: 'Save', exact: true }).click()
    expect((await savedDescription).status()).toBe(200)
    const descriptionReadback = await body<{ product: Product }>(await page.request.get(`${EDITOR}/products/${product.id}`), 200)
    expect(descriptionReadback.product).toMatchObject({ id: product.id, name: product.name, description, booking: { assigned_member_id: actor.id, held_online: true } })
    expect(descriptionReadback.product.image, 'The independently read Product still has no authored photo').toBeNull()
    await expect(legalCards.getByTestId('catalog-description')).toContainText(description)
    expect(product.page, 'the assigned Product has a real bound Page').toBeTruthy()
    const ownerPage = await body<{ page: { product_id: string }; preview_token: string }>(await page.request.get(`${EDITOR}/pages/${product.page!.id}`), 200)
    expect(ownerPage.page.product_id).toBe(product.id)
    expect(ownerPage.preview_token).toBeTruthy()
    const forbiddenPage = await memberContext.request.get(new URL(`${EDITOR}/pages/${product.page!.id}`, baseURL!).toString())
    expect(forbiddenPage.status(), await forbiddenPage.text()).toBe(404)
    expect(await forbiddenPage.json()).not.toHaveProperty('preview_token')
    // Server-rendered editors return the access decision in the document response.
    expect((await memberPage.goto(new URL(`${productPath}/page`, baseURL!).toString()))?.status()).toBe(404)
    await expect(memberPage.getByRole('heading', { name: 'Page not found', exact: true })).toBeVisible()
    await expect(memberPage.locator('#dashboard-panel-product-page')).toHaveCount(0)
    await expect(memberPage.locator(`a[href="${DASHBOARD}/website/pages/${product.page!.id}"]`)).toHaveCount(0)
    expect((await memberPage.goto(new URL(`${productPath}/description?editMode=preview&previewViewport=desktop`, baseURL!).toString()))?.status()).toBe(200)
    await expect(memberPage.getByRole('dialog', { name: 'Legal Services preview', exact: true }).getByText('Your role does not have access to website previews.', { exact: true })).toBeVisible()
    await expect(memberPage.getByTestId('content-preview-frame')).toHaveCount(0)
    // The owner's day agenda includes the online request, while availability follows the seeded office's hours.
    const calendarPath = `${DASHBOARD}/calendar/${day}?view=month`
    const ownerCalendarResponse = await page.request.get(calendarPath)
    expect(ownerCalendarResponse.status()).toBe(200)
    const ownerCalendarDay = await embeddedDashboardDocument(page, await ownerCalendarResponse.text(), calendarPath, 'calendar-day')
    expect(ownerCalendarDay.rows.filter(row => row.id === `booking:${requestId}`)).toHaveLength(1)
    expect(ownerCalendarDay.business_calendar?.availability).toMatchObject({ title: 'Available', detail: 'This date is open in your calendar.' })

    // The assigned member can open the consultation from its day.
    await memberPage.setViewportSize({ width: 1280, height: 900 })
    const calendarDocument = await memberPage.goto(calendarPath)
    expect(calendarDocument?.status()).toBe(200)
    expect(calendarDocument?.headers()['cache-control']).toContain('no-store')
    const calendarDay = await embeddedDashboardDocument(memberPage, await calendarDocument?.text(), calendarPath, 'calendar-day')
    const calendarReservationPath = `${DASHBOARD}/calendar/reservation/${bookingId}?view=month&month=${day.slice(0, 7)}&date=${day}`
    expect(calendarDay.rows.filter(row => row.to === calendarReservationPath)).toHaveLength(1)
    await memberPage.locator(`#dashboard-panel-calendar-day a[href="${calendarReservationPath}"]`).click()
    await expect(memberPage).toHaveURL(new URL(calendarReservationPath, baseURL!).href)
    const detail = memberPage.locator('#dashboard-panel-booking-details')
    await expect(detail.getByRole('heading', { name: 'Consultation', level: 1, exact: true })).toBeVisible()
    await expect(detail.getByTestId('catalog-message')).toHaveAttribute('href', conversationPath)

    // The conversation still has its own paired reservation and its separate phone details.
    const conversationWithReservationUrl = new URL(conversationWithReservationPath, baseURL!).href
    const reservationUrl = new URL(reservationPath, baseURL!).href
    expect((await memberPage.goto(conversationWithReservationUrl))?.status()).toBe(200)
    await expect(memberPage).toHaveURL(conversationWithReservationUrl)
    const thread = memberPage.locator('#dashboard-panel-organization-messages-thread')
    await expect(thread).toBeVisible()
    await expect(detail.getByRole('heading', { name: 'Consultation', level: 1, exact: true })).toBeVisible()
    const threadBounds = await thread.boundingBox()
    const detailBounds = await detail.boundingBox()
    expect(threadBounds).not.toBeNull()
    expect(detailBounds).not.toBeNull()
    expect(threadBounds!.x + threadBounds!.width).toBeLessThanOrEqual(detailBounds!.x + 1)

    await memberPage.setViewportSize({ width: 390, height: 844 })
    await expect(memberPage).toHaveURL(conversationWithReservationUrl)
    await expect(thread).toBeVisible()
    await expect(detail).toBeHidden()
    await thread.getByRole('button', { name: 'Details', exact: true }).click()
    const conversationDetails = memberPage.getByTestId('conversation-sheet')
    await conversationDetails.getByRole('button', { name: 'Show consultation', exact: true }).click()
    await expect(memberPage).toHaveURL(reservationUrl)
    await expect(thread).toBeHidden()
    await expect(detail.getByRole('heading', { name: 'Consultation', level: 1, exact: true })).toBeVisible()

    // Browser Back restores the paired visit and shows the client's conversation at phone width.
    await memberPage.goBack()
    await expect(memberPage).toHaveURL(conversationWithReservationUrl)
    await expect(thread.getByTestId('conversation-header')).toBeVisible()
    await expect(detail).toBeHidden()
    await memberPage.goForward()
    await expect(memberPage).toHaveURL(reservationUrl)

    // The record leads with the client's full name, then the day and its times as one range, the practice area booked and its state.
    await expect(detail.getByRole('heading', { name: guestName, level: 2, exact: true })).toBeVisible()
    const at = (instant: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { ...options, timeZone: session.timezone }).format(new Date(instant)).replace(/[\u00a0\u202f]/g, ' ')
    const range = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: session.timezone }).formatRange(new Date(session.starts_at), new Date(session.ends_at)).replace(/[\u00a0\u2009\u202f]/g, ' ')
    await expect(detail.getByText(`${at(session.starts_at, { weekday: 'short', month: 'short', day: 'numeric' })} · ${range}\n${product.name}\nAwaiting review`, { exact: true })).toBeVisible()
    await expect(detail.getByRole('link', { name: '1 client', exact: true })).toBeVisible()
    // The seeded platform owns Help. Never follow a link or redirect to a live site from CI.
    const help = new URL('/help', baseURL!).href
    const helpLink = detail.getByTestId('catalog-help')
    await expect(helpLink).toHaveAttribute('href', '/help')
    await expect(helpLink).toHaveJSProperty('href', help)
    const support = await memberPage.request.get(help, { maxRedirects: 0 })
    expect(support.status()).toBe(200)
    expect(await support.text()).toContain('Blawby Support')
    // Their initial is drawn in the header and again in Clients.
    await expect(detail.getByText('M', { exact: true })).toHaveCount(2)
    await expect(detail.getByRole('heading', { name: 'Clients', exact: true })).toBeVisible()
    await expect(detail.getByRole('heading', { name: 'Attorney', exact: true })).toBeVisible()
    await expect(detail.getByText('Assigned attorney', { exact: true })).toBeVisible()
    await expect(detail.getByRole('link', { name: 'Assigned attorney', exact: true })).toHaveCount(0)
    await memberPage.setViewportSize({ width: 375, height: 812 })
    await captureWholePage(memberPage, testInfo.outputPath('menu-parity-consultation-record-375.png'))
    await memberPage.setViewportSize({ width: 390, height: 844 })
    await dismissPreviewToolbar(page)
    await page.setViewportSize({ width: 390, height: 844 })
    const initialReservationReads: string[] = []
    const watchInitialRead = (request: import('@playwright/test').Request) => {
      const path = new URL(request.url()).pathname
      if (path === '/api/dashboard/context' || path === `/api/dashboard/bookings/${bookingId}`) initialReservationReads.push(path)
    }
    page.on('request', watchInitialRead)
    const documentResponse = await page.goto(new URL(bookingPath, baseURL!).toString())
    expect(documentResponse?.status()).toBe(200)
    expect(documentResponse?.headers()['cache-control']).toContain('no-store')
    const reservation = await embeddedDashboardDocument(page, await documentResponse?.text(), bookingPath, 'booking-details')
    expect(reservation.title).toBe('Consultation')
    await expect(page).toHaveURL(new URL(bookingPath, baseURL!).toString())
    // The owner reads the booking's attorney from the consultation record.
    const ownerDetail = page.locator('#dashboard-panel-booking-details')
    await expect(ownerDetail.getByRole('heading', { name: 'Attorney', exact: true })).toBeVisible()
    await expect(ownerDetail.getByText('Assigned attorney', { exact: true })).toBeVisible()
    // The owner manages bookings, so the attorney row opens the choice of who the consultation is with.
    await expect(ownerDetail.getByRole('link', { name: 'Assigned attorney', exact: true })).toHaveAttribute('href', `${bookingPath}/person`)
    expect(initialReservationReads).toEqual([])
    page.off('request', watchInitialRead)
    // Changes open from the record's one Manage destination, as Airbnb's Manage reservation.
    await detail.getByRole('link', { name: 'Manage consultation', exact: true }).click()
    await expect(memberPage).toHaveURL(`${reservationUrl}/manage`)
    await memberPage.locator('#dashboard-panel-booking-manage').getByRole('link', { name: 'Change consultation', exact: true }).click()
    await expect(memberPage).toHaveURL(`${reservationUrl}/change`)
    const change = memberPage.locator('#dashboard-panel-booking-change')
    await expect(change.getByRole('heading', { name: 'Consultation details', exact: true })).toBeVisible()
    const times = change.getByRole('radiogroup', { name: 'Time', exact: true }).getByRole('radio')
    await expect(times).toHaveCount(5)
    await expect(times.first()).toHaveAttribute('aria-checked', 'true')
    await expect(change.getByRole('spinbutton', { name: 'Clients', exact: true })).toHaveValue('1')
    await expect(change.getByRole('button', { name: 'Send request', exact: true })).toBeDisabled()
    const changeUrl = new URL(memberPage.url())
    const changePath = changeUrl.pathname + changeUrl.search
    const changeLevel = resolveDashboardLevels(changePath).find(level => level.id === 'booking-change')
    if (!changeLevel) throw new Error('The Change route has no booking-change pane')
    const changeDocumentPath = changeLevel.documentPath
    const changePage = await memberContext.request.get(changeUrl.href)
    expect(changePage.status()).toBe(200)
    const paintedChange = await embeddedDashboardDocument(memberPage, await changePage.text(), changePath, 'booking-change')
    const changeDocument = await memberContext.request.get(changeDocumentPath)
    expect(changeDocument.headers()['x-d1-batch-count']).toBe('1')
    expect(catalogScreenDocumentSchema.parse(await body(changeDocument, 200))).toEqual(paintedChange)
    await change.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(memberPage).toHaveURL(reservationUrl)
    await expect(change).toBeHidden()
    const confirmed = memberPage.waitForResponse(response => new URL(response.url()).pathname.endsWith(`/bookings/${bookingId}/confirm`))
    await detail.getByRole('button', { name: 'Confirm consultation', exact: true }).click()
    expect((await confirmed).status()).toBe(200)
    const persisted = await body<{ booking: { status: string; assigned_member_id: string } }>(
      await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)
    expect(persisted.booking).toMatchObject({ status: 'confirmed', assigned_member_id: actor.id })

    const moveOptions = await memberContext.request.get(`/api/dashboard/bookings/${bookingId}/move-options`, {
      params: { org: SLUG, from: day, to: new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10) },
    })
    expect(await body(moveOptions, 200)).toMatchObject({ options: expect.arrayContaining([
      expect.objectContaining({ product_session_id: session.id, starts_at: session.starts_at, ends_at: session.ends_at }),
    ]) })
    expect(moveOptions.headers()['x-d1-batch-count']).toBe('1')
    expect(moveOptions.headers()['x-d1-round-trip-count']).toBe('1')

    await page.reload()
    const privateNote = 'Share the consultation checklist with the attorney'
    const privateNoteLink = ownerDetail.getByRole('link', { name: /Private note/ })
    await privateNoteLink.click()
    const noteEditor = page.locator('#dashboard-panel-booking-private-note')
    await noteEditor.getByRole('textbox', { name: 'Private note' }).fill(privateNote)
    const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/dashboard/bookings/${bookingId}`)
    await noteEditor.getByRole('button', { name: 'Save', exact: true }).click()
    const noteResponse = await saved
    expect(noteResponse.status()).toBe(200)
    expect(await noteResponse.json()).toEqual({ booking: { booking_id: bookingId, private_notes: privateNote, assigned_member_id: actor.id, version: expect.any(Number) } })
    await expect(privateNoteLink.getByText(privateNote, { exact: true })).toBeVisible()
    expect(await body(await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)).toMatchObject({
      booking: { booking_id: bookingId, private_notes: privateNote, status: 'confirmed' },
    })
    // Confirming the consultation answers the request: nothing is left on Today, and the consultation is the member's Upcoming.
    const after = await body<BusinessToday>(await memberContext.request.get('/api/dashboard/today', { params: { org: SLUG } }), 200)
    expect([after.title, after.cards]).toEqual(['Nothing needs you today', []])
    const upcoming = await body<BusinessToday>(await memberContext.request.get('/api/dashboard/today', { params: { org: SLUG, range: 'upcoming' } }), 200)
    expect([upcoming.title, upcoming.cards.map(card => [card.id, card.headline, card.action.title, card.to])]).toEqual(['You have 1 upcoming consultation',
      [[`booking:${bookingId}`, `${guestFirstName} has a consultation`, 'Say hello to your client', conversationWithReservationPath]]])
    await memberPage.setViewportSize({ width: 1440, height: 900 })
    // Watch a fresh page so the pending-request capture cannot refresh during the cold read.
    const coldToday = await memberContext.newPage()
    await coldToday.setViewportSize({ width: 1440, height: 900 })
    const todayReads: string[] = []
    const watchTodayRead = (request: import('@playwright/test').Request) => {
      const path = new URL(request.url()).pathname
      if (path === '/api/dashboard/context' || path === '/api/dashboard/today') todayReads.push(path)
    }
    coldToday.on('request', watchTodayRead)
    const todayDocument = await coldToday.goto(DASHBOARD)
    expect(todayDocument?.status()).toBe(200)
    expect(todayDocument?.headers()['cache-control']).toContain('no-store')
    expect(await todayDocument?.text()).toContain('Nothing needs you today')
    await expect(coldToday.getByTestId('today-title')).toHaveText('Nothing needs you today')
    expect(todayReads).toEqual([])
    await coldToday.close()
    await memberPage.setViewportSize({ width: 1440, height: 900 })
    await memberPage.goto(bookingPath)
    await memberPage.clock.setFixedTime(new Date(`${day}T13:00:00.000Z`))
    await memberPage.reload()
    // The record's line under the client names the consultation's own day, then its times, and the practice area booked.
    await expect(detail.getByText(`${when({ weekday: 'short', month: 'short', day: 'numeric' })} · ${range}\n${product.name}`, { exact: true })).toBeVisible()
    const missingId = crypto.randomUUID()
    const missingRead = await memberContext.request.get(`/api/dashboard/bookings/${missingId}`, { params: { org: SLUG } })
    expect(await body(missingRead, 404)).not.toHaveProperty('booking')
    await memberPage.goto(`${DASHBOARD}/bookings/${missingId}/change`)
    await expect(memberPage.getByRole('heading', { name: 'Page not found', exact: true })).toBeVisible()
    await expect(change).toHaveCount(0)

    await body(await page.request.put(`${EDITOR}/products/${product.id}/booking`, { data: { assigned_member_id: owner.id } }), 200)
    responsibleMemberId = owner.id
    const original = await body<{ booking: DashboardBookingDetails }>(
      await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)
    expect(original.booking.assigned_member_id).toBe(actor.id)
    const originalChange = catalogScreenDocumentSchema.parse(await body(await memberContext.request.get(changeDocumentPath), 200))
    const timeField = originalChange.fields?.find(field => field.key === 'product_session_id')
    expect(timeField?.kind).toBe('radio')
    expect(timeField?.choices).toHaveLength(5)
    expect(timeField).toEqual(paintedChange.fields?.find(field => field.key === 'product_session_id'))
    await page.goto(bookingPath)
    const bookedAttorney = ownerDetail.getByText('Assigned attorney', { exact: true })
    await expect(bookedAttorney).toBeVisible()
    await bookedAttorney.scrollIntoViewIfNeeded()
    await ownerDetail.screenshot({ path: testInfo.outputPath('booking-keeps-attorney.png'),
      mask: [ownerDetail.getByText(guestName, { exact: true }), ownerDetail.getByText(/@playwright\.example/)], maskColor: '#e5e7eb' })
    await memberPage.goto(changePath)
    await expect(times).toHaveCount(5)
    await times.first().scrollIntoViewIfNeeded()
    await change.screenshot({ path: testInfo.outputPath('booking-keeps-attorney-hours.png'),
      mask: [change.getByText(guestName, { exact: true })], maskColor: '#e5e7eb' })

    // The owner gives this one consultation to the practice area's attorney from its Attorney row, then gives it back.
    await page.goto(`${bookingPath}/person`)
    const person = page.locator('#dashboard-panel-booking-person')
    await expect(person.getByRole('radio', { name: 'Assigned attorney', exact: true })).toHaveAttribute('aria-checked', 'true')
    await person.getByRole('radio', { name: 'Dana Brooks, Esq.', exact: true }).click()
    await person.screenshot({ path: testInfo.outputPath('booking-reassign-attorney.png') })
    const reassigned = page.waitForResponse(response => new URL(response.url()).pathname === `/api/dashboard/bookings/${bookingId}` && response.request().method() === 'PATCH')
    await person.getByRole('button', { name: 'Save', exact: true }).click()
    expect((await reassigned).status()).toBe(200)
    const handedOver = await body<{ booking: DashboardBookingDetails }>(await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)
    expect(handedOver.booking.assigned_member_id).toBe(owner.id)
    await body(await page.request.patch(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG }, data: { version: handedOver.booking.version, assigned_member_id: actor.id } }), 200)
    expect((await body<{ booking: DashboardBookingDetails }>(await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)).booking.assigned_member_id).toBe(actor.id)

    // Removing the attorney opens one form: their upcoming bookings and the offerings they run move, to the practice area's attorney by default or to whoever is chosen.
    await page.goto(`${DASHBOARD}/team`)
    await page.getByRole('button', { name: 'Options for Assigned attorney', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Remove member', exact: true }).click()
    await expect(page).toHaveURL(new URL(`${DASHBOARD}/team/${actor.id}/remove`, baseURL!).toString())
    const removal = page.locator('#dashboard-panel-team-member-remove')
    await expect(removal.getByRole('heading', { name: 'Remove Assigned attorney?', exact: true })).toBeVisible()
    const moveTo = removal.getByRole('radiogroup', { name: 'Their upcoming bookings and the offerings they run move to', exact: true })
    await expect(moveTo.getByRole('radio', { name: 'Dana Brooks, Esq.', exact: true })).toHaveAttribute('aria-checked', 'true')
    await removal.screenshot({ path: testInfo.outputPath('member-removal-moves-bookings.png') })
    await removal.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page).not.toHaveURL(/\/remove$/)
    expect((await body<{ members: Array<{ id: string }> }>(await page.request.get('/api/dashboard/members', { params: { org: SLUG } }), 200)).members.some(member => member.id === actor.id)).toBe(true)

    // A client writes to the office that its door sticks. The owner makes a maintenance job of that message, prefilled with the office,
    // for this member, who now does maintenance; their Today has the job, and Done with a note closes it in the job's conversation.
    // A booking's opening, which Blawby writes for the client, offers no such job.
    await body(await page.request.post('/api/auth/organization/update-member-role', {
      headers: authRequestHeaders(baseURL!), data: { organizationId: ORGANIZATION, memberId: actor.id, role: 'maintenance' },
    }), 200)
    const office = seededTenant('legal').locations.raleigh!
    const repairTitle = `Lobby door sticks ${Date.now()}`
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(new URL(conversationPath, baseURL!).toString())
    await expect(page.getByTestId('conversation-header')).toBeVisible()
    // Before the guest writes, no message exists to act on.
    await expect(page.getByRole('button', { name: /^Actions for .* message$/ })).toHaveCount(0)
    const report = await body<{ conversation_id: string }>(await clientContext.request.post('/api/public/contact', {
      headers: seededSiteHeaders('legal'),
      data: { name: guestName, email: `today-repair-${Date.now()}@playwright.example`, subject: 'general', message: 'The lobby door at your office sticks and is hard to open.', location_id: office.id, consent: true },
    }), 201)
    await page.goto(new URL(`${DASHBOARD}/messages/${report.conversation_id}`, baseURL!).toString())
    // The job is made from the message's ⋯ menu, as Airbnb keeps per-message actions.
    await page.getByRole('button', { name: /^Actions for .* message$/ }).first().click()
    await page.getByRole('menuitem', { name: 'Create maintenance job', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'New maintenance job', exact: true })
    await sheet.getByLabel(/^What needs doing/).fill(repairTitle)
    await expect(sheet.getByRole('combobox', { name: /^Where/ })).toContainText(office.title)
    const eligible = await body<{ assignees: Array<{ id: string; name: string }> }>(await page.request.get(`/api/organizations/${ORGANIZATION}/tasks/maintenance-options`), 200)
    const fixer = eligible.assignees.find(person => person.id === actor.id)
    if (!fixer) throw new Error('The maintenance member is not offered for repair work')
    await sheet.getByRole('combobox', { name: /^Assigned/ }).click()
    await page.getByRole('option', { name: fixer.name, exact: true }).click()
    const creating = page.waitForResponse(response => new URL(response.url()).pathname === `/api/organizations/${ORGANIZATION}/tasks` && response.request().method() === 'POST')
    await sheet.getByRole('button', { name: 'Create', exact: true }).click()
    const { task: repair } = await body<{ task: TaskView }>(await creating, 201)
    expect(repair).toMatchObject({ kind: 'maintenance', status: 'open', title: repairTitle, place: office.title, assignee: { id: actor.id } })
    await expect(sheet).toBeHidden()
    await memberPage.goto(`${DASHBOARD}/tasks`)
    await memberPage.getByTestId('task-kind-other').click()
    await expect(memberPage.getByText(repairTitle, { exact: true })).toBeVisible()
    // The job is posted in the office's conversation; the member's Today card opens it and closes from its strip.
    const repairCard = async () => (await body<BusinessToday>(await memberContext.request.get('/api/dashboard/today', { params: { org: SLUG } }), 200)).cards.find(card => card.id === `task:${repair.id}`)
    await expect.poll(async () => (await repairCard())?.to ?? null).toMatch(new RegExp(`^${DASHBOARD}/messages/`))
    const card = (await repairCard())!
    expect(card).toMatchObject({ when: 'Maintenance', headline: repairTitle, line: office.title, done: { path: `/api/organizations/${ORGANIZATION}/tasks/${repair.id}/complete` } })
    await memberPage.setViewportSize({ width: 1280, height: 900 })
    await memberPage.goto(new URL(card.to!, baseURL!).toString())
    const jobCard = memberPage.getByTestId('conversation-job-card').filter({ hasText: repairTitle })
    await expect(jobCard).toBeVisible()
    await expect(jobCard.getByTestId('conversation-job-done')).toBeVisible()
    const note = 'Planed the door; it closes now.'
    const fixed = await body<{ task: TaskView }>(await memberContext.request.post(card.done!.path, { data: { note } }), 200)
    expect(fixed.task).toMatchObject({ status: 'done', outcome: { note } })
    // Read back through the owner's task read, not the completion's answer.
    expect((await body<{ task: TaskView }>(await page.request.get(`/api/organizations/${ORGANIZATION}/tasks/${repair.id}`), 200)).task).toMatchObject({ status: 'done', outcome: { note } })
    // The owner reads the note in the job's conversation.
    const repairThread = card.to!.split('/').pop()!
    const ownerRead = await body<ConversationPage>(await page.request.get(`/api/messages/${repairThread}`), 200)
    expect(ownerRead.entries.some(entry => entry.type === 'message' && entry.body === note && entry.author_user_id === ACTOR)).toBe(true)
  } finally {
    try {
      if (requestId) {
        const { booking } = await body<{ booking: DashboardBookingDetails }>(await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)
        await body(await page.request.post(`/api/dashboard/bookings/${bookingId}/cancel`, { params: { org: SLUG }, data: { version: booking.version, idempotency_key: crypto.randomUUID() } }), 200)
        const cancelled = await body<{ booking: { status: string } }>(await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)
        expect(cancelled.booking.status).toBe('cancelled')
      }
      if (product) {
        await body(await page.request.put(`${EDITOR}/products/${product.id}/publication`, { data: { published: false } }), 200)
        if (requestId) {
          // Archive the authored consultation with its attorney configuration and booked history.
          await body(await page.request.patch(`${EDITOR}/products/${product.id}`, { data: { active: false } }), 200)
          const archived = await body<{ product: Product }>(await page.request.get(`${EDITOR}/products/${product.id}`), 200)
          expect(archived.product).toMatchObject({ active: false, booking: { held_online: true, scheduling_mode: 'provider', assigned_member_id: responsibleMemberId } })
          expect(archived.product.publications).toContainEqual({ organization_id: ORGANIZATION, published: false })
          const history = await body<{ booking: DashboardBookingDetails }>(await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: SLUG } }), 200)
          expect(history.booking).toMatchObject({ conversation_id: requestId, status: 'cancelled', assigned_member_id: actor.id })
        } else await body(await page.request.delete(`${EDITOR}/products/${product.id}`), 200)
      }
    } catch (error) { failures.push(error) }
    try {
      await body(await page.request.put(`${EDITOR}/consultation`, { data: { mode: previousMode } }), 200)
      expect(await consultationMode()).toBe(previousMode)
    } catch (error) { failures.push(error) }
    try {
      if (scheduleWritten && previousSchedule) {
        const current = await body<{ scheduling: Schedule }>(await page.request.get(schedulePath), 200)
        const profile = { public_name: previousSchedule.public_name, public_photo_url: previousSchedule.public_photo_url, public_bio: previousSchedule.public_bio }
        await body(await page.request.put(schedulePath, { data: { timezone: previousSchedule.timezone, weekly: previousSchedule.weekly, time_off: previousSchedule.time_off, updated_at: current.scheduling.updated_at, ...profile, public_approved: Boolean(previousSchedule.public_approved) } }), 200)
        const restored = await body<{ scheduling: Schedule | null }>(await page.request.get(schedulePath), 200)
        expect(restored.scheduling).toMatchObject({ timezone: previousSchedule.timezone, weekly: previousSchedule.weekly, time_off: previousSchedule.time_off, ...profile, public_approved: previousSchedule.public_approved })
      } else if (scheduleWritten) {
        // An absent schedule is restored through Better Auth's existing removal
        // and invitation lifecycle, rather than direct authentication-row writes.
        await body(await page.request.post('/api/auth/organization/remove-member', { headers: authRequestHeaders(baseURL!), data: { organizationId: ORGANIZATION, memberIdOrEmail: actor.id } }), 200)
        const invitationId = await sendOrganizationInvitation(page.request, baseURL!, ORGANIZATION, findE2eAuthFixture(ACTOR).email, 'member')
        const joined = await acceptOrganizationInvitation(memberContext.request, baseURL!, invitationId)
        await body(await page.request.post('/api/auth/organization/update-member-role', { headers: authRequestHeaders(baseURL!), data: { organizationId: ORGANIZATION, memberId: joined.id, role: actor.role } }), 200)
        roleChanged = false
        const restored = await body<{ scheduling: Schedule | null }>(await page.request.get(`/api/organizations/${ORGANIZATION}/members/${joined.id}/scheduling`), 200)
        expect(restored.scheduling).toBeNull()
      }
      if (roleChanged) await body(await page.request.post('/api/auth/organization/update-member-role', { headers: authRequestHeaders(baseURL!), data: { organizationId: ORGANIZATION, memberId: actor.id, role: actor.role } }), 200)
      const restoredMembers = await body<{ members: Array<{ userId: string; role: string }> }>(await page.request.get('/api/dashboard/members', { params: { org: SLUG } }), 200)
      expect(restoredMembers.members.find(member => member.userId === ACTOR)?.role).toBe(actor.role)
    } catch (error) { failures.push(error) }
  }
  } catch (error) {
    failures.unshift(error)
  } finally {
    await clientContext.close()
    await memberContext.close()
    await release()
  }
  if (failures.length) throw new AggregateError(failures, 'Assigned appointment workflow or cleanup did not complete')
})
