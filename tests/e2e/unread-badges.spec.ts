import { errors, expect, test, type APIRequestContext, type WebSocket } from '@playwright/test'
import { findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen'
import { resolveDashboardRoute } from '../../shared/dashboard-route'
import { acceptOrganizationInvitation, authRequestHeaders, loginAs, sendOrganizationInvitation } from './helpers/auth'

test('a signed-in reader sees an empty inbox until a message arrives and loses workspace inbox access when removed', async ({ browser, playwright, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  test.skip(!['localhost', '127.0.0.1'].includes(new URL(baseURL!).hostname), 'Creates and removes an isolated local workspace')
  const origin = baseURL!
  const headers = authRequestHeaders(origin)
  const fixture = findE2eAuthFixture('user-e2e-demo-role-owner')
  const owner = await playwright.request.newContext({ baseURL: origin })
  const reader = await playwright.request.newContext({ baseURL: origin })
  // Better Auth accepts case-sensitive organization slugs; realtime must use
  // the same saved identity as the dashboard and membership lookup.
  const slug = `e2e-inbox-Access-${crypto.randomUUID().slice(0, 8)}`
  // Released clients distinguish a failed upgrade from loss of access on an open socket.
  const handshake = () => reader.get('/api/dashboard/guest-inbox/socket', {
    params: { org: slug },
    headers: {
      ...headers, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
      'sec-websocket-key': Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64'),
    },
  })
  let organizationId: string | undefined
  try {
    const signedOut = await handshake()
    expect(signedOut.status(), await signedOut.text()).toBe(401)
    expect(await signedOut.json()).toMatchObject({ data: { code: 'UNAUTHORIZED', field: 'session' } })
    await loginAs(owner, origin)
    await loginAs(reader, origin, fixture.id)
    const workspace = await owner.post('/api/auth/organization/create', {
      headers, data: { name: slug, slug, default_currency: 'THB', timezone: 'Asia/Bangkok', keepCurrentActiveOrganization: true },
    })
    expect(workspace.status(), await workspace.text()).toBe(200)
    organizationId = (await workspace.json() as { id: string }).id
    const provisioned = await owner.post('/api/organizations', {
      headers, data: { organization_id: organizationId, name: slug, subdomain: slug, vertical: 'restaurant', source_locale: 'en' },
    })
    expect(provisioned.status(), await provisioned.text()).toBe(200)
    const invitationId = await sendOrganizationInvitation(owner, origin, organizationId, fixture.email, 'member')
    const member = await acceptOrganizationInvitation(reader, origin, invitationId)
    const workspaceParams = { organization_id: organizationId }
    const inbox = (request: APIRequestContext) => request.get('/api/messages', { params: { ...workspaceParams, mailbox: 'current' } })
    const guestInbox = await reader.get('/api/messages', { params: { mailbox: 'current', limit: 1 } })
    expect(guestInbox.status(), await guestInbox.text()).toBe(200)
    const empty = await inbox(reader)
    expect(empty.status(), await empty.text()).toBe(200)
    expect(await empty.json()).toMatchObject({ threads: [], has_unread: false })

    const conversation = await owner.post('/api/dashboard/team/threads', { params: { org: slug }, headers, data: { member_user_ids: [fixture.id] } })
    expect(conversation.status(), await conversation.text()).toBe(201)
    const { conversation_id: conversationId } = await conversation.json() as { conversation_id: string }
    const message = 'The member can read this before removal.'
    const missedMessage = 'This message arrived while the reader was offline.'
    const sent = await owner.post(`/api/messages/${conversationId}`, { headers, data: { body: message, idempotency_key: crypto.randomUUID() } })
    expect(sent.status(), await sent.text()).toBe(200)
    const seeded = await inbox(reader)
    expect(seeded.status(), await seeded.text()).toBe(200)
    expect(await seeded.json()).toMatchObject({ threads: [{ id: conversationId, preview: message, unread: true }], has_unread: true })
    const session = await reader.get('/api/auth/get-session')
    expect(session.status(), await session.text()).toBe(200)
    const { session: { id: sessionId } } = await session.json() as { session: { id: string } }

    const readerPageOptions = { baseURL: origin, storageState: await reader.storageState(), viewport: { width: 1280, height: 900 } }
    const threadPath = `/dashboard/${slug}/messages/${conversationId}`
    const rowId = `inbox-open:${conversationId}`
    const workspaceSocket = (socket: WebSocket) => {
      const url = new URL(socket.url())
      return url.pathname === '/api/dashboard/guest-inbox/socket' && url.searchParams.get('org') === slug
    }
    const page = await browser.newPage(readerPageOptions)
    const offlineReader = await browser.newPage(readerPageOptions)
    try {
      await page.bringToFront()
      // On a wide screen, changing the filter opens no conversation, so it reads none and Unread keeps it.
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(`/dashboard/${slug}/messages?kind=support`)
      await expect(page.getByTestId('inbox-filter-support')).toHaveAttribute('aria-selected', 'true')
      await page.getByTestId('inbox-filter-all').click()
      await expect(page.getByTestId(rowId)).toContainText(message)
      await page.getByTestId('inbox-unread').click()
      await expect(page.getByTestId('inbox-unread')).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByTestId(rowId)).toContainText(message)
      await page.screenshot({ path: testInfo.outputPath('stay-host-parity-unread-filter-1440.png') })
      await expect(page).toHaveURL(`/dashboard/${slug}/messages?unread=1`)
      const stillUnread = await reader.get('/api/messages', { params: { ...workspaceParams, unread: '1' } })
      expect((await stillUnread.json()).threads).toMatchObject([{ id: conversationId }])
      await page.setViewportSize({ width: 375, height: 812 })
      await page.goto(`/dashboard/${slug}/messages?unread=1`)
      await expect(page.getByTestId(`inbox-open:${conversationId}`)).toContainText(message)
      await page.getByTestId(`inbox-open:${conversationId}`).click()
      await expect(page.getByText(message, { exact: true }).last()).toBeVisible()
      await expect.poll(async () => {
        const result = await reader.get('/api/messages', { params: { ...workspaceParams, unread: '1' } })
        expect(result.status()).toBe(200)
        return (await result.json()).threads
      }).toEqual([])
      await page.goto(`/dashboard/${slug}/messages`)
      // A member who is no owner or admin opens on every conversation.
      await expect(page.getByTestId('inbox-filter-all')).toHaveAttribute('aria-selected', 'true')
      await page.getByTestId('inbox-unread').click()
      await expect(page.getByText('No unread messages', { exact: true })).toBeVisible()
      await expect(page.locator('[data-testid^="inbox-open:"]')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('stay-host-parity-unread-empty-375.png') })
      await page.setViewportSize({ width: 1280, height: 900 })
      const socketReady = page.waitForEvent('websocket', workspaceSocket)
      expect((await page.goto(threadPath))?.status()).toBe(200)
      const socket = await socketReady
      await socket.waitForEvent('framereceived', { predicate: frame => frame.payload === 'pong', timeout: 25_000 })
      const listRow = page.getByTestId(rowId)
      await expect(listRow).toContainText(message)
      await page.screenshot({ path: testInfo.outputPath('inbox-desktop.png') })
      const composer = page.getByRole('textbox', { name: 'Message your team' })
      await composer.fill('An unsent draft')
      const offline = page.getByTestId('dashboard-offline-state')
      const offlineClosed = socket.waitForEvent('close')
      await page.context().setOffline(true)
      await offlineClosed
      await expect(offline).toBeVisible()
      await expect(composer).toBeHidden()
      await expect(page.getByTestId('dashboard-nav')).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('inbox-offline.png') })
      await expect(page.getByTestId('dashboard-status-banner')).toHaveCount(0)
      const missed = await owner.post(`/api/messages/${conversationId}`, {
        headers, data: { body: missedMessage, idempotency_key: crypto.randomUUID() },
      })
      expect(missed.status(), await missed.text()).toBe(200)
      const reconnected = page.waitForEvent('websocket', workspaceSocket)
      await page.context().setOffline(false)
      const activeSocket = await reconnected
      await expect(listRow).toContainText(missedMessage)
      await expect(offline).toBeHidden()
      await expect(composer).toHaveValue('An unsent draft')
      await page.screenshot({ path: testInfo.outputPath('inbox-reconnected.png') })
      await expect(page.getByTestId('dashboard-status-banner')).toHaveCount(0)

      await page.setViewportSize({ width: 390, height: 844 })
      await page.emulateMedia({ colorScheme: 'dark' })
      await composer.fill('An unsent mobile draft')
      const mobileClosed = activeSocket.waitForEvent('close')
      await page.context().setOffline(true)
      await mobileClosed
      await expect(offline).toBeVisible()
      await expect(composer).toBeHidden()
      await expect(page.getByTestId('dashboard-nav')).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('inbox-offline-mobile.png') })
      const mobileReconnected = page.waitForEvent('websocket', workspaceSocket)
      await page.context().setOffline(false)
      const resumedSocket = await mobileReconnected
      await expect(offline).toBeHidden()
      await expect(composer).toHaveValue('An unsent mobile draft')
      await page.screenshot({ path: testInfo.outputPath('inbox-reconnected-mobile.png') })
      await page.emulateMedia({ colorScheme: null })
      await page.setViewportSize({ width: 1280, height: 900 })

      const nav = page.getByTestId('dashboard-nav')
      const calendar = nav.getByRole('link', { name: 'Calendar', exact: true })
      const messages = nav.getByRole('link', { name: 'Messages', exact: true })
      const listUrl = (url: URL) => url.pathname === '/api/messages' && url.searchParams.get('view') === 'screen'
        && url.searchParams.get('org') === slug && !url.searchParams.has('conversation_id')
      await calendar.click()
      await expect(listRow).toHaveCount(0)
      // The Messages link visits the plain Inbox before desktop auto-opens the thread.
      await Promise.all([
        page.waitForURL(`/dashboard/${slug}/messages`, { waitUntil: 'commit' }),
        messages.click(),
      ])
      await expect(page).toHaveURL(threadPath)
      await expect(listRow).toContainText(missedMessage)
      await calendar.click()
      await expect(listRow).toHaveCount(0)

      await offlineReader.bringToFront()
      // Keep browser idle work from warming Calendar before testing keyboard focus.
      await offlineReader.addInitScript(() => { window.requestIdleCallback = () => 0 })
      const offlineSocketReady = offlineReader.waitForEvent('websocket', workspaceSocket)
      await offlineReader.goto(threadPath)
      const offlineSocket = await offlineSocketReady
      const offlineRow = offlineReader.getByTestId(rowId)
      await expect(offlineRow).toContainText(missedMessage)
      // The thread can render before the socket opens. Disconnect a live reader before revoking access.
      await offlineSocket.waitForEvent('framereceived', { predicate: frame => frame.payload === 'pong', timeout: 25_000 })
      const calendarTab = offlineReader.getByTestId('dashboard-nav').getByRole('link', { name: 'Calendar', exact: true })
      const calendarDocument = resolveDashboardRoute((await calendarTab.getAttribute('href'))!)!.documentPath
      const [calendarRead] = await Promise.all([
        offlineReader.waitForResponse(response => response.request().method() === 'GET' && response.url() === origin + calendarDocument),
        calendarTab.focus(),
      ])
      expect(calendarRead.status()).toBe(200)
      expect(catalogScreenDocumentSchema.parse(await calendarRead.json()).business_calendar?.organization_id).toBe(organizationId)
      await expect(offlineReader).toHaveURL(threadPath)
      const offlineSocketClosed = offlineSocket.waitForEvent('close')
      await offlineReader.context().setOffline(true)
      await offlineSocketClosed
      const offlineState = offlineReader.getByTestId('dashboard-offline-state')
      await expect(offlineState).toBeVisible()
      // Exercise reconnect after the startup cookie expires, using the reader's existing session.
      await offlineReader.context().clearCookies({ name: `dashboard-socket-${slug}` })
      await page.bringToFront()

      const closed = resumedSocket.waitForEvent('close')
      let retries = 0
      page.on('websocket', socket => { if (workspaceSocket(socket)) retries++ })
      // The access event can start the Inbox read ahead of the click. Hold Calendar
      // until the Inbox answers, so its 404 cannot dismiss the workspace first.
      const releaseCalendar = Promise.withResolvers<undefined>()
      const releaseDenied = Promise.withResolvers<undefined>()
      await page.route(url => url.pathname === '/api/dashboard/bookings/calendar', async route => {
        await releaseCalendar.promise
        await route.continue()
      })
      await page.route(listUrl, async route => {
        await releaseDenied.promise
        await route.continue()
      })
      try {
        const pending = page.waitForRequest(request => request.method() === 'GET' && listUrl(new URL(request.url())))
        const revoked = await owner.post('/api/auth/organization/remove-member', { headers, data: { organizationId, memberIdOrEmail: member.id } })
        expect(revoked.status(), await revoked.text()).toBe(200)
        await closed
        await expect(nav.getByTestId('dashboard-nav-unread-unavailable')).toBeVisible()
        await messages.click()
        await pending
        await expect(page.locator('#dashboard-panel-organization-messages')).toBeVisible()
        await expect(listRow).toHaveCount(0)
        const denied = page.waitForResponse(response => response.request().method() === 'GET' && listUrl(new URL(response.url())))
        releaseDenied.resolve(undefined)
        expect((await denied).status()).toBe(404)
      } finally {
        releaseDenied.resolve(undefined)
        releaseCalendar.resolve(undefined)
      }

      const unavailable = page.getByTestId('dashboard-not-found')
      await expect(unavailable.getByRole('heading')).toHaveText('Page not found')
      await expect(unavailable.getByRole('button', { name: 'Your businesses', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
      await expect(page.getByTestId('dashboard-nav')).toBeVisible()
      await expect(messages).toHaveCount(0)
      await expect(listRow).toHaveCount(0)

      // The offline browser missed the access event. Its refused upgrade prompts a fresh membership read.
      const attempts: WebSocket[] = []
      const refusals: string[] = []
      offlineReader.on('websocket', socket => {
        if (!workspaceSocket(socket)) return
        attempts.push(socket)
        socket.once('socketerror', error => refusals.push(error))
      })
      const membership = offlineReader.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/account/organizations')
      await offlineReader.bringToFront()
      await offlineReader.context().setOffline(false)
      // Playwright rejects a close waiter when the upgrade itself is refused.
      await expect.poll(() => refusals[0]).toMatch(/: 404$/)
      const workspaces = await membership
      expect(workspaces.status()).toBe(200)
      const { organizations } = await workspaces.json() as { organizations: Array<{ slug: string }> }
      expect(organizations.some(workspace => workspace.slug === slug)).toBe(false)
      const offlineUnavailable = offlineReader.getByTestId('dashboard-not-found').filter({
        has: offlineReader.getByRole('button', { name: 'Your businesses', exact: true }),
      })
      await expect(offlineUnavailable.getByRole('heading')).toHaveText('Page not found')
      await expect(offlineUnavailable.getByRole('button', { name: 'Your businesses', exact: true })).toBeVisible()
      await expect(offlineRow).toHaveCount(0)
      expect(attempts).toHaveLength(1)
      await expect.poll(() => attempts[0]!.isClosed()).toBe(true)

      // A denied workspace stays disconnected through both a retry interval and a new online event.
      const noUpgrade = () => expect(offlineReader.waitForEvent('websocket', { predicate: workspaceSocket, timeout: 1100 })).rejects.toThrow(errors.TimeoutError)
      await noUpgrade()
      await offlineReader.context().setOffline(true)
      await offlineReader.waitForFunction(() => !navigator.onLine)
      await offlineReader.context().setOffline(false)
      await offlineReader.waitForFunction(() => navigator.onLine)
      await noUpgrade()
      await expect(offlineUnavailable).toBeVisible()
      expect(attempts).toHaveLength(1)
      expect(retries).toBe(0)
    } finally {
      await Promise.all([page.close(), offlineReader.close()])
    }
    const removed = await inbox(reader)
    expect(removed.status(), await removed.text()).toBe(404)
    expect(await removed.json()).toMatchObject({ data: { code: 'ORGANIZATION_NOT_FOUND', field: 'organizationId' } })
    const noMembership = await handshake()
    expect(noMembership.status(), await noMembership.text()).toBe(404)
    expect(await noMembership.json()).toMatchObject({ data: { code: 'ORGANIZATION_NOT_FOUND', field: 'org' } })
    const stillSignedIn = await reader.get('/api/auth/get-session')
    expect(stillSignedIn.status(), await stillSignedIn.text()).toBe(200)
    expect(await stillSignedIn.json()).toMatchObject({ session: { id: sessionId }, user: { id: fixture.id } })
    const retained = await inbox(owner)
    expect(retained.status(), await retained.text()).toBe(200)
    expect(await retained.json()).toMatchObject({ threads: [{ id: conversationId, preview: missedMessage }] })
    const ownerPage = await browser.newPage({ baseURL: origin, storageState: await owner.storageState(), viewport: { width: 1280, height: 900 } })
    try {
      const connected = ownerPage.waitForEvent('websocket', { predicate: socket => new URL(socket.url()).pathname === '/api/dashboard/guest-inbox/socket' })
      await ownerPage.goto(`/dashboard/${slug}/messages/${conversationId}`)
      const ownerSocket = await connected
      const ownerRow = ownerPage.getByTestId(`inbox-open:${conversationId}`)
      await expect(ownerRow).toContainText(missedMessage)
      // Opened by its address, the conversation is in the list beside it, under its own kind.
      await expect(ownerPage.getByTestId('inbox-filter-team')).toHaveAttribute('aria-selected', 'true')
      // Every business has the same filters.
      await expect(ownerPage.locator('[data-testid^="inbox-filter-"], [data-testid="inbox-unread"]')).toHaveText(['All', 'Unread', 'Guests', 'Support', 'Team', 'Jobs'])
      await ownerPage.screenshot({ path: testInfo.outputPath('messages-opened-by-address-1280.png') })
      const disconnected = ownerSocket.waitForEvent('close')
      const deleted = await owner.post('/api/auth/organization/delete', { headers, data: { organizationId } })
      expect(deleted.status(), await deleted.text()).toBe(200)
      organizationId = undefined
      await disconnected
      await expect(ownerRow).toHaveCount(0)
    } finally {
      await ownerPage.close()
    }
  } finally {
    try {
      if (organizationId) {
        const deleted = await owner.post('/api/auth/organization/delete', { headers, data: { organizationId } })
        expect(deleted.status(), await deleted.text()).toBe(200)
      }
    } finally {
      await Promise.all([owner.dispose(), reader.dispose()])
    }
  }
})
