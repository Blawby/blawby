import { expect, test, type APIRequestContext } from '@playwright/test'
import { findE2eAuthFixture } from '../../config/development-auth-fixtures'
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

    const page = await browser.newPage({ baseURL: origin, storageState: await reader.storageState(), viewport: { width: 1280, height: 900 } })
    try {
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
      const socketReady = page.waitForEvent('websocket', { predicate: socket => new URL(socket.url()).pathname === '/api/dashboard/guest-inbox/socket' })
      expect((await page.goto(`${origin}/dashboard/${slug}/messages/${conversationId}`))?.status()).toBe(200)
      const socket = await socketReady
      await socket.waitForEvent('framereceived', { predicate: frame => frame.payload === 'pong', timeout: 25_000 })
      const listRow = page.getByTestId(`inbox-open:${conversationId}`)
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
      const reconnected = page.waitForEvent('websocket', { predicate: socket => new URL(socket.url()).pathname === '/api/dashboard/guest-inbox/socket' })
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
      const mobileReconnected = page.waitForEvent('websocket', { predicate: socket => new URL(socket.url()).pathname === '/api/dashboard/guest-inbox/socket' })
      await page.context().setOffline(false)
      const resumedSocket = await mobileReconnected
      await expect(offline).toBeHidden()
      await expect(composer).toHaveValue('An unsent mobile draft')
      await page.screenshot({ path: testInfo.outputPath('inbox-reconnected-mobile.png') })
      await page.emulateMedia({ colorScheme: null })
      await page.setViewportSize({ width: 1280, height: 900 })

      const nav = page.getByTestId('dashboard-nav')
      const calendar = nav.getByRole('link', { name: 'Calendar', exact: true })
      // Tabbing onto a tab reads its document ahead; once the idle read of every tab has gone stale, a focus reads it again.
      await expect.poll(async () => {
        await calendar.blur()
        const read = page.waitForRequest(request => request.url().includes('pagination=grid'), { timeout: 1_000 }).then(() => true, () => false)
        await calendar.focus()
        return read
      }, { timeout: 20_000 }).toBe(true)
      await calendar.click()
      await expect(listRow).toHaveCount(0)
      const closed = resumedSocket.waitForEvent('close')
      const revoked = await owner.post('/api/auth/organization/remove-member', { headers, data: { organizationId, memberIdOrEmail: member.id } })
      expect(revoked.status(), await revoked.text()).toBe(200)
      await closed

      // The open screen's next read is refused: the business it belonged to can't be opened, with the way to the reader's businesses.
      await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
      const unavailable = page.getByTestId('dashboard-not-found')
      await expect(unavailable.getByRole('heading')).toHaveText('Page not found')
      await expect(unavailable.getByRole('button', { name: 'Your businesses', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
      await expect(page.getByTestId('dashboard-nav')).toBeVisible()
      await expect(listRow).toHaveCount(0)
    } finally {
      await page.close()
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
