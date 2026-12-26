import { expect, test, type APIRequestContext, type WebSocket } from '@playwright/test'
import { findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { openTenantPage } from './helpers'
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
  let organizationId: string | undefined
  try {
    await loginAs(owner, origin)
    await loginAs(reader, origin, fixture.id)
    const workspace = await owner.post('/api/auth/organization/create', {
      headers, data: { name: slug, slug, default_currency: 'THB', timezone: 'Asia/Bangkok', keepCurrentActiveOrganization: true },
    })
    expect(workspace.status(), await workspace.text()).toBe(200)
    organizationId = (await workspace.json() as { id: string }).id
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

    const storageState = await reader.storageState()
    const readerPageOptions = { baseURL: origin, storageState, viewport: { width: 1280, height: 900 } }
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
      const socketReady = page.waitForEvent('websocket', workspaceSocket)
      await openTenantPage(page, origin + threadPath, {})
      const socket = await socketReady
      await socket.waitForEvent('framereceived', { predicate: frame => frame.payload === 'pong', timeout: 25_000 })
      const listRow = page.getByTestId(rowId)
      await expect(listRow).toContainText(message)
      await page.screenshot({ path: testInfo.outputPath('inbox-desktop.png') })
      const offlineClosed = socket.waitForEvent('close')
      await page.context().setOffline(true)
      await offlineClosed
      await expect(page.getByTestId('dashboard-status-banner')).toHaveCount(0)
      const missed = await owner.post(`/api/messages/${conversationId}`, {
        headers, data: { body: missedMessage, idempotency_key: crypto.randomUUID() },
      })
      expect(missed.status(), await missed.text()).toBe(200)
      const reconnected = page.waitForEvent('websocket', workspaceSocket)
      await page.context().setOffline(false)
      const activeSocket = await reconnected
      await expect(listRow).toContainText(missedMessage)
      await expect(page.getByTestId('dashboard-status-banner')).toHaveCount(0)
      const nav = page.getByTestId('dashboard-top-nav')
      await nav.getByRole('link', { name: 'Calendar', exact: true }).click()
      await expect(listRow).toHaveCount(0)

      await offlineReader.bringToFront()
      const offlineSocketReady = offlineReader.waitForEvent('websocket', workspaceSocket)
      await offlineReader.goto(threadPath)
      const offlineSocket = await offlineSocketReady
      await expect(offlineReader.getByTestId(rowId)).toContainText(missedMessage)
      const offlineSocketClosed = offlineSocket.waitForEvent('close')
      await offlineReader.context().setOffline(true)
      await offlineSocketClosed
      // Exercise a return after the document's short-lived startup scope has expired.
      // Keep the reader's actual Better Auth session and all its other cookies.
      await offlineReader.context().clearCookies({ name: `dashboard-socket-${slug}` })
      await expect(offlineReader.getByTestId('offline-bar')).toBeVisible()
      await page.bringToFront()

      const closed = activeSocket.waitForEvent('close')
      let retries = 0
      page.on('websocket', socket => { if (workspaceSocket(socket)) retries++ })
      const revoked = await owner.post('/api/auth/organization/remove-member', { headers, data: { organizationId, memberIdOrEmail: member.id } })
      expect(revoked.status(), await revoked.text()).toBe(200)
      await closed
      await expect(nav.getByTestId('dashboard-nav-unread-unavailable')).toBeVisible()

      // Use the existing shell to exercise the Inbox read before any online refresh.
      const listUrl = (url: URL) => url.pathname === '/api/messages' && url.searchParams.get('view') === 'screen' && url.searchParams.get('org') === slug
      const releaseDenied = Promise.withResolvers<undefined>()
      await page.route(listUrl, async route => {
        await releaseDenied.promise
        await route.continue()
      }, { times: 1 })
      try {
        const pending = page.waitForRequest(request => request.method() === 'GET' && listUrl(new URL(request.url())))
        await nav.getByRole('link', { name: 'Messages', exact: true }).click()
        await pending
        await expect.soft(listRow).toHaveCount(0, { timeout: 1500 })
        const denied = page.waitForResponse(response => response.request().method() === 'GET' && listUrl(new URL(response.url())))
        releaseDenied.resolve(undefined)
        expect((await denied).status()).toBe(404)
        await expect(listRow).toHaveCount(0)
      } finally {
        releaseDenied.resolve(undefined)
      }

      // This reader missed the revocation. Playwright reports a socket when Chromium
      // sends the upgrade, including the first refused one that prompts the membership read.
      const attempts: WebSocket[] = []
      offlineReader.on('websocket', socket => { if (workspaceSocket(socket)) attempts.push(socket) })
      const membership = offlineReader.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/account/organizations')
      await offlineReader.bringToFront()
      await offlineReader.context().setOffline(false)
      const workspaces = await membership
      expect(workspaces.status()).toBe(200)
      const { organizations } = await workspaces.json() as { organizations: Array<{ slug: string }> }
      expect(organizations.some(workspace => workspace.slug === slug)).toBe(false)
      await expect(offlineReader.getByTestId('dashboard-context-error')).toContainText('Organization not found')
      await expect(offlineReader.getByTestId(rowId)).toHaveCount(0)
      expect(attempts).toHaveLength(1)
      expect(attempts[0]!.isClosed()).toBe(true)
      await offlineReader.screenshot({ path: testInfo.outputPath('access-ended.png') })
      await offlineReader.context().setOffline(true)
      await expect(offlineReader.getByTestId('offline-bar')).toBeVisible()
      const refreshed = offlineReader.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/context')
      await offlineReader.context().setOffline(false)
      expect((await refreshed).status()).toBe(404)
      expect(attempts).toHaveLength(1)
      expect(retries).toBe(0)
    } finally {
      await Promise.all([page.close(), offlineReader.close()])
    }
    const removed = await inbox(reader)
    expect(removed.status(), await removed.text()).toBe(404)
    expect(await removed.json()).toMatchObject({ data: { code: 'ORGANIZATION_NOT_FOUND', field: 'organizationId' } })
    const stillSignedIn = await reader.get('/api/auth/get-session')
    expect(stillSignedIn.status(), await stillSignedIn.text()).toBe(200)
    expect(await stillSignedIn.json()).toMatchObject({ session: { id: sessionId }, user: { id: fixture.id } })
    const retained = await inbox(owner)
    expect(retained.status(), await retained.text()).toBe(200)
    expect(await retained.json()).toMatchObject({ threads: [{ id: conversationId, preview: missedMessage }] })
    const ownerPage = await browser.newPage({ baseURL: origin, storageState: await owner.storageState() })
    try {
      const connected = ownerPage.waitForEvent('websocket', { predicate: socket => new URL(socket.url()).pathname === '/api/dashboard/guest-inbox/socket' })
      await ownerPage.goto(`/dashboard/${slug}/messages/${conversationId}`)
      const ownerSocket = await connected
      const ownerRow = ownerPage.getByTestId(`inbox-open:${conversationId}`)
      await expect(ownerRow).toContainText(missedMessage)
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
