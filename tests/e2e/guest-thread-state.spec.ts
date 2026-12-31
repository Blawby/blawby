import { BROWSER_ERROR_PATH } from '../../shared/error-telemetry'
import { expect, test, type APIRequestContext, type APIResponse } from '@playwright/test'
import type {
  InboxRow,
} from '../../server/domain/guest-threads/types'
import { authRequestHeaders, loginAs } from './helpers/auth'
import { seed, seededTenant } from './seed/manifest'
import { devLoginHeaders, seededSiteHeaders, testBaseUrl } from './test-env'
import { HELP_FORM_SOURCE, type ConversationEntry, type ConversationHeader, type ConversationPage } from '../../shared/messages-contract'

interface DeliveryView {
  id: string
  conversation_id: string
  message_id: string
  purpose: string
  status: string
}

interface DeliveryList {
  deliveries: DeliveryView[]
}

const baseURL = testBaseUrl()
// Contact threads run on the seeded experience business.
const organizationId = () => seededTenant('experience').organizationId
const ownerId = 'user-e2e-pottery-owner'
const secondOwnerId = 'user-e2e-pottery-location-owner'
const foreignOwnerId = 'user-e2e-kikuzuki-owner'
const writable = ['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)

async function expectStatus(response: APIResponse, status: number) {
  expect(response.status(), await response.text()).toBe(status)
}

// The one conversation list, narrowed to the tenant's contact conversations; the guest under test is picked out of it.
async function loadThreadList(request: APIRequestContext, guestName: string) {
  const response = await request.get('/api/messages', {
    params: { organization_id: organizationId(), type: 'contact', q: guestName },
  })
  await expectStatus(response, 200)
  const { threads } = await response.json() as { threads: InboxRow[] }
  return { threads: threads.filter(thread => thread.title === guestName) }
}

async function loadThreadDetail(
  request: APIRequestContext,
  threadId: string,
  targetOrganizationId = organizationId(),
) {
  const response = await request.get(`/api/messages/${threadId}`)
  await expectStatus(response, 200)
  const { conversation, entries } = await response.json() as ConversationPage
  expect(conversation.organization_id).toBe(targetOrganizationId)
  if (conversation.kind === 'team') throw new Error(`Expected a guest conversation for ${threadId}`)
  return { ...conversation, stream: entries }
}

type StreamMessage = Extract<ConversationEntry, { type: 'message' }>
const streamMessages = (thread: ConversationHeader & { stream: ConversationEntry[] }) => thread.stream.filter((item): item is StreamMessage => item.type === 'message')

/** Opening a conversation reads it through to the newest message shown; the GET that showed it wrote nothing. */
async function readThrough(request: APIRequestContext, thread: ConversationHeader & { stream: ConversationEntry[] }) {
  const newest = thread.stream.filter(item => item.type !== 'day').at(-1)!.id
  const response = await request.post(`/api/messages/${thread.id}/read`, { headers: authRequestHeaders(baseURL), data: { message_id: newest } })
  await expectStatus(response, 200)
  expect(await response.json()).toEqual({ read: true, last_read_message_id: newest })
}

test('guest thread state stays source-owned, per-user, tenant-isolated, and idempotent', async ({ playwright }) => {
  test.skip(!writable, 'Guest-thread writes require disposable local or preview data')

  const owner = await playwright.request.newContext({ baseURL })
  const guest = await playwright.request.newContext({ baseURL })
  const secondOwner = await playwright.request.newContext({ baseURL })
  const foreignOwner = await playwright.request.newContext({ baseURL })

  try {
    await Promise.all([
      loginAs(owner, baseURL, ownerId),
      loginAs(secondOwner, baseURL, secondOwnerId),
      loginAs(foreignOwner, baseURL, foreignOwnerId),
    ])

    const nonce = Date.now()
    const guestName = `Thread${nonce} Proof`
    const guestEmail = `guest-thread-${nonce}@playwright.example`
    const subject = 'partnerships'
    const message = `Canonical source detail proof ${nonce}`
    const startedAt = new Date().toISOString()
    const submission = await guest.post(`/api/public/contact`, {
      headers: seededSiteHeaders('experience'),
      data: { name: guestName, email: guestEmail, subject, message, location_id: seededTenant('experience').locations['ao-nang']!.id },
    })
    await expectStatus(submission, 201)

    const [ownerListBefore, secondOwnerListBefore] = await Promise.all([
      loadThreadList(owner, guestName),
      loadThreadList(secondOwner, guestName),
    ])
    expect(ownerListBefore.threads).toHaveLength(1)
    expect(secondOwnerListBefore.threads).toHaveLength(1)
    const threadId = ownerListBefore.threads[0]!.id
    expect([403, 404]).toContain((await foreignOwner.get('/api/messages', {
      params: { organization_id: organizationId(), type: 'contact' },
    })).status())
    expect(secondOwnerListBefore.threads[0]!.id).toBe(threadId)
    // The row is the guest's own words, from them, on the business's own channel.
    const guestFirstName = guestName.split(' ')[0]!
    expect(ownerListBefore.threads[0]).toMatchObject({ title: guestName, kind: 'guest', channel: 'direct', preview: message, preview_from: guestFirstName, unread: true })
    expect(secondOwnerListBefore.threads[0]).toMatchObject({ title: guestName, kind: 'guest', channel: 'direct', preview: message, preview_from: guestFirstName, unread: true })

    const detail = await loadThreadDetail(owner, threadId)
    // A contact has no record behind it, and a reply goes to the email the guest left.
    expect(detail).toMatchObject({
      id: threadId,
      kind: 'guest',
      title: guestName,
      booking_id: null,
    })
    expect(detail.composer).toEqual({ channel: 'email' })
    // The guest's own words open the conversation, once, as their message.
    expect(streamMessages(detail)).toMatchObject([{ side: 'guest', author: guestName, body: message, photos: [] }])
    // Showing the conversation wrote nothing; reading it through is this owner's alone.
    expect((await loadThreadList(owner, guestName)).threads[0]).toMatchObject({ id: threadId, unread: true })
    await readThrough(owner, detail)
    const [ownerListAfterRead, secondOwnerListStillUnread] = await Promise.all([
      loadThreadList(owner, guestName),
      loadThreadList(secondOwner, guestName),
    ])
    expect(ownerListAfterRead.threads[0]).toMatchObject({ id: threadId, unread: false })
    expect(secondOwnerListStillUnread.threads[0]).toMatchObject({ id: threadId, unread: true })

    await readThrough(secondOwner, await loadThreadDetail(secondOwner, threadId))
    expect((await loadThreadList(secondOwner, guestName)).threads[0]).toMatchObject({ id: threadId, unread: false })
    // Another business's owner cannot move this conversation's read position.
    expect([403, 404]).toContain((await foreignOwner.post(`/api/messages/${threadId}/unread`, { headers: authRequestHeaders(baseURL) })).status())

    const foreignRead = await foreignOwner.get(`/api/messages/${threadId}`)
    expect([403, 404]).toContain(foreignRead.status())
    const foreignMutation = await foreignOwner.post(`/api/messages/${threadId}`, {
      headers: authRequestHeaders(baseURL), data: { body: `Foreign reply ${nonce}`, idempotency_key: `foreign-reply-${nonce}` },
    })
    expect([403, 404]).toContain(foreignMutation.status())

    const replyBody = `Idempotent owner reply ${nonce}`
    const idempotencyKey = `guest-thread-reply-${nonce}`
    const replyUrl = `/api/messages/${threadId}`
    const sendReply = () => owner.post(replyUrl, {
      headers: authRequestHeaders(baseURL),
      data: { body: replyBody, idempotency_key: idempotencyKey },
    })
    const concurrentReplies = await Promise.all([sendReply(), sendReply()])
    const concurrentReplyStatuses = concurrentReplies.map(response => response.status())
    expect(concurrentReplyStatuses).toContain(200)
    expect(concurrentReplyStatuses.every(status => status === 200 || status === 202)).toBe(true)
    await expectStatus(await sendReply(), 200)

    // Three sends under one key are one message on the business's side; "You" is the
    // server's word for a message the reading member wrote, so it is the owner's.
    const afterReplies = await loadThreadDetail(owner, threadId)
    const replyEntries = streamMessages(afterReplies).filter(item => item.body === replyBody)
    expect(replyEntries).toMatchObject([{ side: 'business', author: 'You', receipt: null }])
    const deliveryResponse = await owner.get('/api/dev/notifications', {
      headers: devLoginHeaders(),
      params: { organization_id: organizationId(), since: startedAt },
    })
    await expectStatus(deliveryResponse, 200)
    const deliveries = (await deliveryResponse.json() as DeliveryList).deliveries.filter(row =>
      row.conversation_id === threadId && row.purpose === 'member_reply',
    )
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]!.message_id).toBe(replyEntries[0]!.id)

    // The owner's own reply is not news to them, and the second owner has not read it yet.
    const [ownerListAfterReply, secondOwnerListAfterReply] = await Promise.all([
      loadThreadList(owner, guestName),
      loadThreadList(secondOwner, guestName),
    ])
    expect(secondOwnerListAfterReply.threads[0]).toMatchObject({ id: threadId, unread: true })
    expect(ownerListAfterReply.threads[0]).toMatchObject({
      id: threadId,
      preview: replyBody,
      preview_from: 'You',
      unread: false,
    })
  } finally {
    await Promise.all([owner.dispose(), guest.dispose(), secondOwner.dispose(), foreignOwner.dispose()])
  }
})


test('a case sent from the help page is under Support, and its sender reads the reply in their own Messages', async ({ playwright }) => {
  test.skip(!writable, 'Guest-thread writes require disposable local or preview data')
  const owner = await playwright.request.newContext({ baseURL })
  const guest = await playwright.request.newContext({ baseURL })
  // The host of another business, asking for help while signed in.
  const host = await playwright.request.newContext({ baseURL })
  try {
    await Promise.all([loginAs(owner, baseURL), loginAs(host, baseURL, foreignOwnerId)])
    const nonce = crypto.randomUUID().slice(0, 8)
    const send = async (from: APIRequestContext, name: string, path: string) => {
      const sent = await from.post(path, { data: { name, email: `support-${nonce}@playwright.example`, topic: 'Calendar', message: `Support filter proof ${nonce}`, source: HELP_FORM_SOURCE } })
      await expectStatus(sent, 201)
      return (await sent.json() as { conversation_id: string }).conversation_id
    }
    const helped = await send(host, `Hana ${nonce}`, '/api/public/help/contact')
    // The website's contact form is the guests', whatever source its sender names.
    const asked = await send(guest, `Gus ${nonce}`, '/api/public/contact')
    const listed = async (request: APIRequestContext, params: Record<string, string>) => {
      const response = await request.get('/api/messages', { params })
      await expectStatus(response, 200)
      return (await response.json() as { threads: InboxRow[] }).threads.filter(thread => [helped, asked].includes(thread.id)).map(thread => [thread.id, thread.title, thread.kind])
    }
    const inbox = (kind: string) => listed(owner, { organization_id: seed().platformOrganizationId, kind, q: nonce })
    // This is the installed apps' list and conversation, which title every support case Airbnb Support: there it is its sender's, named as Blawby's own workspace names a person. The web's own conversation says Support.
    expect(await inbox('support')).toEqual([[helped, `Hana ${nonce}`, 'guest']])
    const heading = async (query: string) => {
      const read = await owner.get(`/api/messages/${helped}${query}`)
      await expectStatus(read, 200)
      const { conversation } = await read.json() as ConversationPage
      return [conversation.kind, conversation.title, conversation.composer.channel, conversation.participants.filter(person => person.role === 'guest').map(person => [person.name, person.title])]
    }
    expect(await heading('')).toEqual(['guest', `Hana ${nonce}`, 'email', [[`Hana ${nonce}`, 'Person']]])
    expect(await heading('?view=thread')).toEqual(['support', `Hana ${nonce}`, 'email', [[`Hana ${nonce}`, 'Support']]])
    expect(await inbox('guests')).toEqual([[asked, `Gus ${nonce}`, 'guest']])
    // A person sent it, who can be blocked as any contact can.
    const details = await owner.get(`/api/messages/${helped}/details`)
    await expectStatus(details, 200)
    expect((await details.json()).actions).toMatchObject({ report: true, block: true })

    const body = `Your calendar is connected again ${nonce}`
    await expectStatus(await owner.post(`/api/messages/${helped}`, { headers: authRequestHeaders(baseURL), data: { body, idempotency_key: crypto.randomUUID() } }), 200)
    expect((await listed(host, { limit: '100' })).map(([id]) => id)).toEqual([helped])
    expect(streamMessages(await loadThreadDetail(host, helped, seed().platformOrganizationId)).map(entry => [entry.side, entry.body])).toEqual([['guest', `Support filter proof ${nonce}`], ['business', body]])
  } finally {
    await Promise.all([owner.dispose(), guest.dispose(), host.dispose()])
  }
})

test('an older-messages read can fail and retry without losing the draft reply', async ({ page, request }, testInfo) => {
  test.skip(!writable, 'Message history writes require disposable local or preview data')
  const tenant = seededTenant('experience')
  const nonce = crypto.randomUUID()
  const name = `History ${nonce.slice(0, 8)}`
  const firstMessage = 'The first message in the conversation asks about studio availability next month, group sizes, accessible facilities, and how to get there using public transport.'
  const submitted = await request.post('/api/public/contact', {
    headers: seededSiteHeaders('experience'),
    data: { name, email: `thread-history-${nonce}@playwright.example`, subject: 'partnerships', message: firstMessage, location_id: tenant.locations['ao-nang']!.id },
  })
  await expectStatus(submitted, 201)
  await loginAs(page.request, baseURL, ownerId, tenant.organizationId)
  const { threads } = await loadThreadList(page.request, name)
  expect(threads).toHaveLength(1)
  const conversation = threads[0]!.id
  const transcript = `/api/messages/${conversation}`

  const viewport = page.viewportSize()!
  await page.setViewportSize({ width: 375, height: 812 })
  // A number is also read as a job title's party size, which makes the longest search statement; D1 refuses one over 100 KB.
  expect((await page.goto(`/dashboard/${tenant.slug}/messages?q=2`))?.status()).toBe(200)
  expect((await page.goto(`/dashboard/${tenant.slug}/messages?q=${encodeURIComponent(name)}`))?.status()).toBe(200)
  const preview = page.getByTestId(`inbox-preview:${conversation}`)
  await expect(preview).toContainText(firstMessage)
  await expect(preview).toHaveCSS('-webkit-line-clamp', '2')
  await page.screenshot({ path: testInfo.outputPath('stay-host-parity-experience-preview-375.png') })
  await page.setViewportSize(viewport)
  for (let index = 0; index < 40; index++) {
    await expectStatus(await page.request.post(transcript, {
      headers: authRequestHeaders(baseURL), data: { body: `A reply in the conversation history ${index}`, idempotency_key: crypto.randomUUID() },
    }), 200)
  }

  expect((await page.goto(`/dashboard/${tenant.slug}/messages/${conversation}`))?.status()).toBe(200)
  const composer = page.getByRole('textbox', { name: 'Write a message' })
  await composer.fill('Keep my unsent reply')
  await expect(page.getByText(firstMessage, { exact: true })).toHaveCount(0)
  const older = (url: URL) => url.pathname === transcript && url.searchParams.has('before')
  await page.route(older, route => route.fulfill({ status: 503, json: { message: 'Transcript storage diagnostic' } }), { times: 1 })
  const reported = page.waitForResponse(response => new URL(response.url()).pathname === BROWSER_ERROR_PATH &&
    response.request().postDataJSON().context === 'Dashboard background refresh')

  await page.getByRole('button', { name: 'Earlier messages', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Older messages could not be loaded' })).toHaveText('Older messages could not be loaded')
  await expect(composer).toHaveValue('Keep my unsent reply')
  await expect(page.getByText('Transcript storage diagnostic')).toHaveCount(0)
  expect((await reported).status()).toBe(200)
  await page.screenshot({ path: testInfo.outputPath('older-messages-draft.png') })

  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByText(firstMessage, { exact: true })).toBeVisible()
  await expect(composer).toHaveValue('Keep my unsent reply')

  // Muting from In this conversation flips the row in place: the thread keeps its header and title, and the sheet does not move.
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  const sheet = page.getByTestId('conversation-sheet')
  await expect(sheet.getByRole('button', { name: 'Mark as unread', exact: true })).toBeVisible()
  await expect(page).toHaveTitle(new RegExp(name))
  const before = (await sheet.boundingBox())!
  await sheet.getByRole('button', { name: 'Mute this conversation', exact: true }).click()
  await expect(sheet.getByRole('button', { name: 'Unmute this conversation', exact: true })).toBeVisible()
  await expect(page).toHaveTitle(new RegExp(name))
  expect((await sheet.boundingBox())!.y).toBe(before.y)
  // Read back through the list: the conversation is muted.
  const listed = await page.request.get('/api/messages', { params: { organization_id: tenant.organizationId, q: name } })
  await expectStatus(listed, 200)
  expect((await listed.json() as { threads: Array<{ id: string; muted_at: string | null }> }).threads.map(({ id, muted_at }) => ({ id, muted_at }))).toEqual([{ id: conversation, muted_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/) }])
  await sheet.getByRole('button', { name: 'Unmute this conversation', exact: true }).click()
  await expect(sheet.getByRole('button', { name: 'Mute this conversation', exact: true })).toBeVisible()
  await expect(page).toHaveTitle(new RegExp(name))
})
