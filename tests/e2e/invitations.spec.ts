import { expect, test } from '@playwright/test'
import { E2E_ADMIN_ID, E2E_PASSWORD, findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { saveDashboardFixesEvidence, waitForNuxtHydration } from './helpers'
import { acceptOrganizationInvitation, authRequestHeaders, loginAs } from './helpers/auth'
import { seededTenant } from './seed/manifest'
import { testBaseUrl } from './test-env'
import { teamScreenEndpoint } from '../../shared/catalog-routes'
import type { CatalogScreenDocument } from '../../shared/catalog-screen'
import { homeCalendarScopeSchema } from '../../shared/home-calendar-viewport'
import { addLocalDays } from '../../utils/timezone'

const writableEnvironment = ['localhost', '127.0.0.1'].includes(new URL(testBaseUrl()).hostname)
test.skip(!writableEnvironment, 'Invitations write only local disposable data')

test('the email link offers mailbox verification and only the invited account can join', async ({ page, request, baseURL, browser }, testInfo) => {
  test.setTimeout(60_000)
  const restaurant = seededTenant('restaurant')
  const invitee = findE2eAuthFixture('user-e2e-lodging-invitee')
  const other = findE2eAuthFixture('user-e2e-oauth-private-cimd')
  await loginAs(request, baseURL!)
  // A law office is offered its own roles and its legal staff, not maintenance; another vertical is offered general staff and maintenance.
  // Owner leads and general (legal) staff close the list.
  for (const [key, roles] of [['legal', ['owner', 'admin', 'attorney', 'paralegal', 'member']], ['experience', ['owner', 'admin', 'maintenance', 'member']]] as const) {
    const workspace = seededTenant(key)
    const form = await request.get('/api/dashboard/members/invitations', { params: { org: workspace.slug } })
    expect(form.status(), await form.text()).toBe(200)
    const { fields } = await form.json() as { fields: Array<{ key: string; choices?: Array<{ value: string }> }> }
    expect(fields.find(field => field.key === 'role')!.choices!.map(role => role.value)).toEqual(roles)
  }
  const owner = await browser.newContext({ baseURL, viewport: { width: 375, height: 812 } })
  let invitationId: string
  try {
    await loginAs(owner.request, baseURL!)
    const team = await owner.newPage()
    await team.goto('/dashboard/' + restaurant.slug + '/team')
    await expect(team.getByRole('heading', { name: 'Members', exact: true })).toBeVisible()
    await expect(team.getByRole('heading', { name: 'Pending invitations', exact: true })).toBeVisible()
    await team.getByRole('link', { name: 'Invite a team member' }).click()
    // The invitation opens over Team, and Send invite waits until there is a valid address and a role.
    await expect(team.getByRole('dialog', { name: 'Invite a team member', exact: true })).toBeVisible()
    const send = team.getByRole('button', { name: 'Send invite', exact: true })
    await expect(send).toBeDisabled()
    await team.getByLabel('Email address').fill('not-an-address')
    await team.getByLabel('Email address').blur()
    await expect(team.getByLabel('Email address')).toHaveAccessibleDescription('Please enter a valid email address.')
    await team.getByLabel('Email address').fill(invitee.email)
    await expect(team.getByLabel('Email address')).toHaveAttribute('aria-invalid', 'false')
    // Nothing is chosen for the owner: a role is required, so an address alone sends nothing.
    const generalStaff = team.getByRole('checkbox', { name: 'General Staff', exact: true })
    await expect(generalStaff).not.toBeChecked()
    await expect(send).toBeDisabled()
    const role = team.getByRole('group', { name: 'Role', exact: true })
    const unsent = await request.get('/api/auth/organization/list-invitations', { params: { organizationId: restaurant.organizationId } })
    expect(unsent.status()).toBe(200)
    expect((await unsent.json() as Array<{ email: string }>).some(invitation => invitation.email === invitee.email)).toBe(false)
    await expect(team.getByRole('checkbox', { name: /^Restaurant Manager/ })).toBeVisible()
    await expect(team.getByRole('checkbox', { name: /^Cleaner/ })).toHaveCount(0)
    await team.getByRole('checkbox', { name: /^Kitchen/ }).click()
    // Choosing a role answers the Role field, and Send invite is ready.
    await expect(role).toHaveAttribute('aria-invalid', 'false')
    await expect(send).toBeEnabled()
    // A member can hold several roles; Better Auth stores them together.
    await team.getByRole('checkbox', { name: /^Host/ }).click()
    await generalStaff.click()
    const table = Object.values(restaurant.products).find(product => product.kind === 'table')
    if (!table) throw new Error('No restaurant table in the fixture')
    await team.getByRole('combobox', { name: table.name, exact: true }).click()
    await team.getByRole('option', { name: 'Tasks', exact: true }).click()
    await team.getByRole('button', { name: 'Send invite', exact: true }).click()
    // A pending invitation is a row with its own •••, which resends or revokes it; the row opens nothing.
    const pending = team.locator('[data-testid^="catalog-"]').filter({ hasText: invitee.email }).first()
    // Its row says the role, when its email went and when it expires, and only an email that was not sent adds a line.
    await expect(pending.getByText(/^Kitchen, Host, and General Staff · Sent \w+ \d+, \d{4} · Expires \w+ \d+, \d{4}$/)).toBeVisible()
    await pending.scrollIntoViewIfNeeded()
    await team.screenshot({ path: testInfo.outputPath('menu-parity-team-invitation-375.png'), animations: 'disabled' })
    await expect(pending).not.toContainText('The invitation email wasn’t sent.')
    const list = await request.get('/api/auth/organization/list-invitations', { params: { organizationId: restaurant.organizationId } })
    expect(list.status()).toBe(200)
    const sent = (await list.json() as Array<{ email: string; id: string; status: string; role: string }>).find(invitation => invitation.email === invitee.email)
    expect(sent).toMatchObject({ status: 'pending', role: 'kitchen,host,member' })
    if (!sent) throw new Error('Better Auth did not return the invitation sent by Team')
    invitationId = sent.id
    const roster = async () => {
      const read = await owner.request.get('/api/dashboard/members', { params: { org: restaurant.slug } })
      expect(read.status(), await read.text()).toBe(200)
      return (await read.json() as { invitations: Array<{ id: string; email: string; expiresAt: string; delivery: unknown }> }).invitations
    }
    const invitedUntil = (await roster()).find(invitation => invitation.id === invitationId)?.expiresAt
    if (!invitedUntil) throw new Error('Team did not list the invitation it sent')
    // Better Auth keeps the expiry in whole seconds and a resend restarts it, so a resend a second later moves it.
    await team.waitForTimeout(1000)
    await team.getByRole('button', { name: `Options for ${invitee.email}`, exact: true }).click()
    const resent = team.waitForResponse(response => response.url().endsWith('/api/auth/organization/invite-member') && response.request().method() === 'POST')
    await team.getByRole('menuitem', { name: 'Resend invitation', exact: true }).click()
    expect((await resent).status()).toBe(200)
    await expect(team).toHaveURL(url => url.pathname === `/dashboard/${restaurant.slug}/team`)
    const resentInvitation = (await roster()).find(invitation => invitation.id === invitationId)
    expect(resentInvitation).toMatchObject({ email: invitee.email, delivery: { sent: true, failed: false } })
    expect(Date.parse((resentInvitation!.delivery as { sent_at: string }).sent_at)).toBeGreaterThan(0)
    expect(Date.parse(resentInvitation!.expiresAt)).toBeGreaterThan(Date.parse(invitedUntil))
    await expect(pending).toBeVisible()
    await expect(pending).not.toContainText('The invitation email wasn’t sent.')

    // Revoking is asked first, through the invitation's own •••, and takes the invitation out of Better Auth.
    const withdrawn = `withdrawn-${Date.now()}@playwright.example`
    const second = await owner.request.post('/api/auth/organization/invite-member', { data: { organizationId: restaurant.organizationId, email: withdrawn, role: 'kitchen' }, headers: { origin: baseURL! } })
    expect(second.status(), await second.text()).toBe(200)
    const withdrawnId = (await second.json() as { id: string }).id
    await team.reload()
    await team.getByRole('button', { name: `Options for ${withdrawn}`, exact: true }).click()
    await team.getByRole('menuitem', { name: 'Revoke invitation', exact: true }).click()
    const confirm = team.getByRole('dialog', { name: 'Revoke invitation', exact: true })
    await expect(confirm).toContainText(withdrawn)
    const cancelled = team.waitForResponse(response => response.url().endsWith('/api/auth/organization/cancel-invitation') && response.request().method() === 'POST')
    await confirm.getByRole('button', { name: 'Revoke invitation', exact: true }).click()
    expect((await cancelled).status()).toBe(200)
    await expect(team.getByRole('button', { name: `Options for ${withdrawn}`, exact: true })).toHaveCount(0)
    const remaining = await roster()
    expect(remaining.map(invitation => invitation.id)).not.toContain(withdrawnId)
    expect(remaining.map(invitation => invitation.id)).toContain(invitationId)
  } finally {
    await owner.close()
  }
  const path = '/accept-invitation/' + invitationId

  await page.setViewportSize({ width: 375, height: 812 })
  const unsigned = await page.goto(path)
  expect(unsigned?.status()).toBe(200)
  const invitation = page.getByRole('heading', { name: `${findE2eAuthFixture(E2E_ADMIN_ID).name} invited you to join ${restaurant.name}`, exact: true })
  await expect(invitation).toBeVisible()
  await expect(page.getByText(invitee.email)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0)
  const masked = invitee.email[0] + '•••@•••'
  await expect(page.getByText(`Continue to send a sign-in code to ${masked}.`)).toBeVisible()

  await loginAs(page.request, baseURL!, other.id)
  await page.goto(path)
  await waitForNuxtHydration(page)
  await expect(invitation).toBeVisible()
  await expect(page.getByText(`Continue to send a sign-in code to ${masked}.`)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0)
  await saveDashboardFixesEvidence(page, testInfo, 'invitation-mailbox-375.png')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(page.getByText(`Enter the sign-in code we sent to ${masked}.`)).toBeVisible()
  await expect(invitation).toBeVisible()
  await expect(page.getByLabel('Verification code')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0)
  await saveDashboardFixesEvidence(page, testInfo, 'invitation-code-375.png')
  // The CI email transport does not retain the message body. The D1 test
  // exercises OTP confirmation, and this browser continues with the seeded session.
  await loginAs(page.request, baseURL!, invitee.id)
  await page.goto(path)
  await expect(page).toHaveURL(path)
  await expect(invitation).toBeVisible()
  await expect(page.getByText('Your role will be Kitchen, Host, and General Staff.', { exact: false })).toBeVisible()
  await saveDashboardFixesEvidence(page, testInfo, 'invitation-accept-375.png')
  await page.context().grantPermissions(['notifications'])
  await page.getByRole('button', { name: 'Accept invitation' }).click()
  await expect(page.getByRole('heading', { name: "You've joined " + restaurant.name })).toBeVisible()
  const organizations = await page.request.get('/api/account/organizations')
  expect(organizations.status()).toBe(200)
  expect(await organizations.json()).toMatchObject({ organizations: expect.arrayContaining([
    expect.objectContaining({ id: restaurant.organizationId, role: 'kitchen,host,member' }),
  ]) })
  const members = await request.get(teamScreenEndpoint(restaurant.slug, 'index'))
  expect(members.status(), await members.text()).toBe(200)
  const member = (await members.json() as CatalogScreenDocument).rows.find(row => row.summary === invitee.email)
  expect(member?.lines).toEqual(['Kitchen, Host, and General Staff'])
  expect(member?.to).toBe(`/dashboard/${restaurant.slug}/team/${member!.id}`)
  const detail = await request.get(teamScreenEndpoint(restaurant.slug, 'member', { member_id: member!.id }))
  expect(detail.status(), await detail.text()).toBe(200)
  expect((await detail.json() as CatalogScreenDocument).rows.find(row => row.id === 'role')?.summary).toBe('Kitchen, Host, and General Staff')
  const staffIndex = await page.request.get(teamScreenEndpoint(restaurant.slug, 'index'))
  expect(staffIndex.status()).toBe(200)
  const staffRows = (await staffIndex.json() as CatalogScreenDocument).rows.filter(row => row.group === 'members')
  const coworker = staffRows.find(row => row.id !== member!.id)!
  expect(coworker.to).toBeUndefined()
  expect(coworker.document).toBeUndefined()
  expect(staffRows.find(row => row.id === member!.id)?.to).toBe(member!.to)
  const refusedDetail = await page.request.get(teamScreenEndpoint(restaurant.slug, 'member', { member_id: coworker.id }))
  expect(refusedDetail.status()).toBe(403)
  await page.goto(`/dashboard/${restaurant.slug}/team`)
  const coworkerRow = page.getByTestId(`catalog-${coworker.id}`)
  await expect(coworkerRow).toBeVisible()
  await expect(coworkerRow).not.toHaveAttribute('href')
  await page.screenshot({ path: testInfo.outputPath('legal-walk-team-staff.png') })
  await page.getByTestId(`catalog-${member!.id}`).click()
  await expect(page).toHaveURL(member!.to!)
  const catalog = await page.request.get('/api/dashboard/catalog', { params: { org: restaurant.slug, location_id: restaurant.locations.brooklyn!.id } })
  expect(catalog.status(), await catalog.text()).toBe(200)
  expect(await catalog.json()).toMatchObject({
    title: 'Menu',
    rows: [{ label: 'Brooklyn Clam Pie' }, { label: 'Burrata' }, { label: 'Garlic Knots' },
      { label: 'Margherita' }, { label: 'Pepperoni' }, { label: 'Wild Mushroom' }],
  })
  const foreignMenu = await page.request.get('/api/dashboard/catalog', {
    params: { org: restaurant.slug, location_id: Object.values(seededTenant('experience').locations)[0]!.id },
  })
  expect(foreignMenu.status()).toBe(404)
  const team = await page.request.get('/api/dashboard/members', { params: { org: restaurant.slug } })
  expect(team.status()).toBe(200)
  const teamData = await team.json() as { inviteRoles: unknown[]; invitations: unknown[]; members: Array<{ canRemove: boolean; roleChoices: unknown[] }> }
  expect(teamData.inviteRoles).toEqual([])
  expect(teamData.invitations).toEqual([])
  expect(teamData.members.length).toBeGreaterThan(0)
  expect(teamData.members.every(member => !member.canRemove && !member.roleChoices.length)).toBe(true)
  const ownInviteForm = await page.request.get('/api/dashboard/members/invitations', { params: { org: restaurant.slug } })
  expect(ownInviteForm.status(), await ownInviteForm.text()).toBe(403)
  for (const key of ['legal', 'experience'] as const) {
    const foreignInviteForm = await page.request.get('/api/dashboard/members/invitations', { params: { org: seededTenant(key).slug } })
    expect(foreignInviteForm.status(), await foreignInviteForm.text()).toBe(404)
  }
  const reopened = await page.request.get('/api/auth/organization/get-invitation', { params: { id: invitationId } })
  expect(reopened.status()).toBe(400)
  await expect(reopened.json()).resolves.toMatchObject({ message: 'Invitation not found!' })
})

test('a cleaner sees assigned homes in Calendar and can reply to their guests', async ({ page, request, baseURL }, testInfo) => {
  const workspace = seededTenant('lodging')
  const cleaner = findE2eAuthFixture('user-e2e-lodging-invitee')
  const today = workspace.seedDay
  const calendarHome = `/dashboard/${workspace.slug}/calendar`
  const turnover = addLocalDays(today, 3)
  await loginAs(request, baseURL!)
  const invite = await request.post('/api/auth/organization/invite-member', {
    headers: authRequestHeaders(baseURL!),
    data: { organizationId: workspace.organizationId, email: cleaner.email, role: 'cleaner',
      listing_access: JSON.stringify([
        { listing_id: workspace.products['cabin-01']!.id, access: 'tasks' },
        { listing_id: workspace.products['cabin-42']!.id, access: 'tasks' },
      ]) },
  })
  expect(invite.status(), await invite.text()).toBe(200)
  const invitation = await invite.json() as { id: string }
  await loginAs(page.request, baseURL!, cleaner.id)
  const member = await acceptOrganizationInvitation(page.request, baseURL!, invitation.id)
  const signedOut = await page.request.post('/api/auth/sign-out', { headers: authRequestHeaders(baseURL!), data: {} })
  expect(signedOut.status(), await signedOut.text()).toBe(200)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(calendarHome)
  await expect(page).toHaveURL(url => url.pathname === '/login' && url.searchParams.get('redirect') === calendarHome)
  await waitForNuxtHydration(page)
  await page.getByLabel('Email', { exact: true }).fill(cleaner.email)
  await page.getByLabel('Password', { exact: true }).fill(E2E_PASSWORD)
  const landing = page.waitForResponse(response => response.request().isNavigationRequest() && new URL(response.url()).pathname === calendarHome)
  await page.getByRole('button', { name: /^Sign in with email/ }).click()
  expect((await landing).status()).toBe(200)
  await expect(page).toHaveURL(calendarHome)
  expect((await page.goto(`${calendarHome}?date=${addLocalDays(today, 1)}`))?.status()).toBe(200)

  const response = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'scope', org: workspace.slug } })
  expect(response.status(), await response.text()).toBe(200)
  const { all_homes: grid, all_homes_window: calendar } = homeCalendarScopeSchema.parse(await response.json())
  expect(calendar.homes.map(({ home }) => home.internal_name)).toEqual(['Cabin 01', 'Cabin 42'])
  expect(calendar.homes.map(({ home, night_editor }) => [home.base_price_minor, night_editor])).toEqual([[null, undefined], [null, undefined]])
  expect([...new Set(calendar.homes.flatMap(({ nights }) => nights.map(night => night.price_minor)))]).toEqual([null])
  expect(calendar.homes.map(({ home }) => home.min_nights)).toEqual([undefined, undefined])
  expect(calendar.homes.flatMap(({ nights }) => nights).filter(night => night.min_stay_arrival !== undefined || night.max_stay !== null || night.minimum_gap)).toEqual([])
  expect([grid.add_stay_to, grid.settings_to]).toEqual([undefined, undefined])
  const thread = expect.stringMatching(new RegExp(`^/dashboard/${workspace.slug}/messages/[^/]+$`))
  const leaving = calendar.bookings.filter(stay => stay.check_out_date === turnover), arriving = calendar.bookings.filter(stay => stay.check_in_date === turnover)
  expect(leaving).toEqual([expect.objectContaining({ product_id: workspace.products['cabin-01']!.id, label: 'Mali', guest_name: 'Mali', to: thread })])
  expect(arriving).toEqual([expect.objectContaining({ product_id: workspace.products['cabin-42']!.id, label: 'Arun', guest_name: 'Arun', to: thread })])
  for (const stay of [...leaving, ...arriving]) expect(stay).not.toHaveProperty('total_minor')

  const rows = page.getByTestId('all-homes-grid')
  await expect(rows.getByTestId(/^calendar-home-/)).toHaveText([/Cabin 01/, /Cabin 42/])
  await expect(rows.getByTestId(`stay-${leaving[0]!.booking_id}`)).toHaveAccessibleName(/^Cabin 01, .+, Mali$/)
  await expect(rows.getByTestId(`stay-${arriving[0]!.booking_id}`)).toHaveAccessibleName(/^Cabin 42, .+, Arun$/)
  await expect(rows).not.toContainText(/[$฿]|No price|Min \d|Complete steps to publish/)
  await expect(page.getByRole('link', { name: 'Add stay', exact: true }).or(page.getByRole('button', { name: 'Add stay', exact: true }))).toHaveCount(0)
  // A home's name opens nothing for a cleaner, so it is not a control.
  await expect(rows.getByRole('link', { name: 'Cabin 01', exact: true }).or(rows.getByRole('button', { name: 'Cabin 01', exact: true }))).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('calendar-cleaner.png') })
  const outboxReads: string[] = []
  page.on('request', outgoing => {
    if (new URL(outgoing.url()).pathname === '/api/dashboard/scheduled-guest-messages') outboxReads.push(outgoing.url())
  })
  await rows.getByTestId(`stay-${arriving[0]!.booking_id}`).click()
  const threadPath = arriving[0]!.to!
  await expect(page).toHaveURL(threadPath)
  const threadId = threadPath.split('/').at(-1)!
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(page.getByTestId('conversation-header')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sent and upcoming', exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`legal-walk-cleaner-thread-${width}.png`) })
  }
  expect(outboxReads).toEqual([])
  const outboxPath = new URLSearchParams({ path: `/dashboard/${workspace.slug}/messages/scheduled?${new URLSearchParams({ conversation_id: decodeURIComponent(threadId) })}` })
  const refusedOutbox = await page.request.get(`/api/dashboard/scheduled-guest-messages?${outboxPath}`)
  expect(refusedOutbox.status()).toBe(403)
  const ownerOutbox = await request.get(`/api/dashboard/scheduled-guest-messages?${outboxPath}`)
  expect(ownerOutbox.status()).toBe(200)
  const messages = await page.request.get(`/api/messages/${threadId}`)
  expect(messages.status(), await messages.text()).toBe(200)
  const transcript = await messages.json()
  expect(transcript.conversation).toMatchObject({ id: threadId, booking_id: null })
  expect(transcript.conversation.reservation).toBeUndefined()

  const reply = 'Cabin 42 is ready for your arrival.'
  const sent = await page.request.post(`/api/messages/${threadId}`, {
    headers: authRequestHeaders(baseURL!),
    data: { body: reply, idempotency_key: crypto.randomUUID() },
  })
  expect(sent.status(), await sent.text()).toBe(200)
  const readBack = await request.get(`/api/messages/${threadId}`)
  expect(readBack.status(), await readBack.text()).toBe(200)
  expect((await readBack.json()).entries).toContainEqual(expect.objectContaining({ body: reply }))

  const revoked = await request.put(`/api/messages/listings/${workspace.products['cabin-42']!.id}/participants`, {
    headers: authRequestHeaders(baseURL!),
    params: { organization_id: workspace.organizationId }, data: { member_id: member.id, access: null },
  })
  expect(revoked.status(), await revoked.text()).toBe(200)
  const noLongerAssigned = await page.request.get(`/api/messages/${threadId}`)
  expect(noLongerAssigned.status()).toBe(404)
  const remaining = await page.request.get('/api/dashboard/bookings/calendar', { params: { view: 'scope', org: workspace.slug } })
  expect(remaining.status(), await remaining.text()).toBe(200)
  expect(homeCalendarScopeSchema.parse(await remaining.json()).all_homes_window.homes.map(({ home }) => home.internal_name)).toEqual(['Cabin 01'])
})
