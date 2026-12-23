import { expect, test } from '@playwright/test'
import { findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { addLocalDays, localDateAt } from '../../utils/timezone'
import { acceptOrganizationInvitation, authRequestHeaders, loginAs } from './helpers/auth'
import { seededTenant } from './seed/manifest'

test('the released iPhone Calendar reads only the cleaner’s assigned stays', async ({ page, request, baseURL }) => {
  const workspace = seededTenant('lodging')
  const home = workspace.products['cabin-42']!
  const cleaner = findE2eAuthFixture('user-e2e-lodging-host')
  const today = localDateAt(new Date(), workspace.timezone)
  const org = { org: workspace.slug }
  const dates = { ...org, from: today, to: addLocalDays(today, 5) }

  await loginAs(request, baseURL!)
  const invitation = await request.post('/api/auth/organization/invite-member', {
    headers: authRequestHeaders(baseURL!),
    data: { organizationId: workspace.organizationId, email: cleaner.email, role: 'cleaner',
      listing_access: JSON.stringify([{ listing_id: home.id, access: 'tasks' }]) },
  })
  expect(invitation.status(), await invitation.text()).toBe(200)
  await loginAs(page.request, baseURL!, cleaner.id)
  const member = await acceptOrganizationInvitation(page.request, baseURL!, (await invitation.json()).id)

  const list = await page.request.get('/api/dashboard/bookings', { params: dates })
  expect(list.status(), await list.text()).toBe(200)
  const agenda = await list.json()
  expect(agenda.manage).toBe(false)
  expect(new Set(agenda.bookings.map((booking: { product_id: string }) => booking.product_id))).toEqual(new Set([home.id]))
  const stay = agenda.bookings.find((booking: { guest_name: string }) => booking.guest_name === 'Arun')
  expect(stay).toMatchObject({ name: 'Cabin 42', check_in_date: addLocalDays(today, 3) })
  expect(stay).not.toHaveProperty('total_minor')

  const search = await page.request.get('/api/dashboard/bookings/search', { params: { ...org, q: 'arun cabin' } })
  expect(search.status(), await search.text()).toBe(200)
  expect((await search.json()).bookings).toMatchObject([{ booking_id: stay.booking_id, guest_name: 'Arun', channel: null }])
  const privateSearch = await page.request.get('/api/dashboard/bookings/search', { params: { ...org, q: stay.booking_id } })
  expect(privateSearch.status(), await privateSearch.text()).toBe(200)
  expect((await privateSearch.json()).bookings).toEqual([])

  const bookingPath = `/api/dashboard/bookings/${stay.booking_id}`
  const detail = await page.request.get(bookingPath, { params: org })
  expect(detail.status(), await detail.text()).toBe(200)
  const turnover = await detail.json()
  expect(turnover).toMatchObject({ manage: false, booking: { guest_name: 'Arun', check_in_date: addLocalDays(today, 3) },
    home: { internal_name: 'Cabin 42', check_in_instructions: null } })
  expect(turnover.booking).not.toHaveProperty('guest_email')
  expect(turnover.booking).not.toHaveProperty('total_minor')

  const revoked = await request.put(`/api/messages/listings/${home.id}/participants`, {
    headers: authRequestHeaders(baseURL!),
    params: { organization_id: workspace.organizationId }, data: { member_id: member.id, access: null },
  })
  expect(revoked.status(), await revoked.text()).toBe(200)
  expect((await page.request.get(bookingPath, { params: org })).status()).toBe(404)
  const removed = await page.request.get('/api/dashboard/bookings', { params: dates })
  expect(removed.status(), await removed.text()).toBe(200)
  expect((await removed.json()).bookings).toEqual([])
})
