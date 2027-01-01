import { DurableObject } from 'cloudflare:workers'
import { HTTPError } from 'nitro'
import { isDashboardInvalidation, type DashboardInvalidation } from '../../../shared/dashboard-invalidations'
import { queryAll, queryFirst, type BatchQuery } from '~/server/db'
import type { ResolvedMembership } from '~/server/utils/member-access'
import type { ConversationEntriesPage } from '~/shared/messages-contract'
import type { CloudflareEnv } from '~/server/utils/auth'
import { BUSINESS_WAKE_KINDS, BusinessWakeFailure, guestInboxTarget, publishBusinessInvalidation, SCHEDULED_AUTHOR_HEADER, type BusinessWakeKind } from '~/server/cloudflare/guest-inbox-events'
import { describeFailure } from '~/server/scheduled-tasks'
import { isRecord } from '~/server/utils/type-guards'

// Every isolate evaluates this module at startup because the Worker exports its class (exports.cloudflare.ts). The hub's domain modules load when it
// first serves a socket, a broadcast or a wake, so they are not part of the startup Cloudflare caps.
const memberAccess = () => import('~/server/utils/member-access')
const conversations = () => import('~/server/domain/conversations')

/** The business whose outbox this hub wakes for, using the existing alarm's storage key. */
const BUSINESS_ORGANIZATION = 'jobs:organization'

const BUSINESS_WAKES = 'outbox:wakes'
const ALARM_MAX_RETRIES = 6
// Keep the failed deadline and any new request for the same kind until Cloudflare's retries finish.
type Wake = { at: number; revision: string; requested_at?: number | null }
type BusinessWakes = Partial<Record<BusinessWakeKind, Wake | null>>

type GuestInboxHubEnv = CloudflareEnv

interface InboxSocketAttachment {
  organizationId: string | null
  userId: string
  sessionId: string
  /** Better Auth's opaque session credential, private across hibernation. */
  sessionToken: string
}

function isSocketAttachment(value: unknown): value is InboxSocketAttachment {
  return isRecord(value)
    && (value.organizationId === null || typeof value.organizationId === 'string')
    && value.scope === undefined
    && typeof value.userId === 'string'
    && typeof value.sessionId === 'string'
    && typeof value.sessionToken === 'string' && Boolean(value.sessionToken)
}

function failure(status: number, code: string, message: string, field: string): Response {
  return Response.json({ error: message, code, field }, { status })
}

async function socketSession(env: GuestInboxHubEnv, attachment: InboxSocketAttachment) {
  const headers = new Headers({ authorization: `Bearer ${attachment.sessionToken}` })
  // The open socket must not extend a revoked or expired session through the
  // browser's cookie cache. Better Auth remains the session authority.
  const { createAuth } = await import('~/server/utils/auth')
  const session = await createAuth(env).api.getSession({ headers, query: { disableCookieCache: true, disableRefresh: true } })
  if (!session || session.user.id !== attachment.userId || session.session.id !== attachment.sessionId) return null
  return session
}

async function canReceive(env: GuestInboxHubEnv, membership: ResolvedMembership, event: DashboardInvalidation): Promise<boolean> {
  // Scope changes carry no resource or person identity. Former assignees must
  // learn to re-read too, even though resource events no longer reach them.
  if (event.type === 'access.changed' || event.type === 'business.changed') return true
  // A read position or archive moved: the reader's own apps alone.
  if (event.type === 'MESSAGE_ACK') return true
  const { assignedMemberSql, memberAccessPrincipal, roleAllows } = await memberAccess()
  if (event.type === 'CONVERSATION_LEAVE') {
    // An old keyed retry must not evict someone who has since been added again.
    return !await queryFirst(env.DB, 'SELECT 1 FROM conversation_participants WHERE organization_id = ? AND conversation_id = ? AND user_id = ?',
      [membership.organizationId, event.conversation_id, membership.userId])
  }
  if (event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') {
    // Only current conversation participants can receive its message events.
    try {
      const { assertConversationAccess } = await conversations()
      await assertConversationAccess(env.DB, memberAccessPrincipal(membership, { env }), event.conversation_id)
      return true
    } catch (error) {
      if (error instanceof HTTPError && error.status === 404) return false
      throw error
    }
  }
  if (event.type !== 'stay.changed' && event.type !== 'nights.changed') throw new Error(`Dashboard event ${event.type} has no audience rule`)
  if (await roleAllows({ ...membership, permissions: { operations: ['read'] } })) return true
  // What remains is a home's stay or nights change: the home's responsible members.
  return Boolean(await queryFirst(env.DB, `SELECT c.product_id FROM product_stay_configs s JOIN product_booking_configs c ON c.organization_id = s.organization_id AND c.product_id = s.product_id
      WHERE c.organization_id = ? AND c.product_id = ? AND (${assignedMemberSql('c')})`,
    [membership.organizationId, event.product_id, membership.userId]))
}

/**
 * The end of one recipient's transcript through a written message: the same
 * read as their transcript request, so its words, names and receipts are
 * theirs. Three messages give the written one and its predecessor their run
 * and day marks. A recipient who cannot read it this way receives the event alone.
 */
async function writtenMessageTail(env: GuestInboxHubEnv, event: DashboardInvalidation, viewer: { userId: string; organizationId?: string }): Promise<ConversationEntriesPage | undefined> {
  if (event.type !== 'MESSAGE_CREATE' || !event.message) return undefined
  const written = event.message
  try {
    const { loadConversationPage } = await import('~/server/domain/conversation-history')
    const tail = await loadConversationPage(env.DB, env, { conversationId: event.conversation_id, ...viewer }, { before: written.sequence + 1, limit: 3 })
    return tail.entries.some(entry => entry.type !== 'day' && entry.id === written.id) ? tail : undefined
  } catch (error) {
    if (error instanceof HTTPError && error.status === 404) return undefined
    throw error
  }
}

/** The conversation's guests (`conversationGuestUsersQuery`) and the same visibility rule as its history. */
async function guestAudience(env: GuestInboxHubEnv, event: DashboardInvalidation): Promise<string[]> {
  if (!('conversation_id' in event)) return []
  const { conversationGuestUsersQuery, guestVisibleSql } = await conversations()
  const guests = conversationGuestUsersQuery(event.organization_id, event.conversation_id)
  if (event.type === 'CONVERSATION_LEAVE') {
    // The committed removal names a former recipient. A retry must not remove
    // a traveler who is a guest again in the meantime.
    const removed = await queryFirst(env.DB, `SELECT 1 FROM conversations c WHERE c.organization_id = ? AND c.id = ? AND c.kind <> 'team'
      AND NOT EXISTS (SELECT 1 FROM (${guests.query}) guest WHERE guest.user_id = ?)`,
    [event.organization_id, event.conversation_id, ...guests.params!, event.user_id])
    return removed ? [event.user_id] : []
  }
  const message = 'message' in event ? event.message : undefined
  const rows = await queryAll<{ user_id: string }>(env.DB, `SELECT guest.user_id FROM (${guests.query}) guest
    WHERE ${event.type === 'MESSAGE_ACK' ? 'guest.user_id = ?' : '1'}
    ${message ? `AND EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ? AND ${guestVisibleSql('m', 'c.user_id = guest.user_id')})` : ''}`,
  [...guests.params!, ...(event.type === 'MESSAGE_ACK' ? [event.user_id] : []), ...(message ? [message.id] : [])])
  return rows.map(row => row.user_id)
}

export class GuestInboxHubObject extends DurableObject<GuestInboxHubEnv> {
  private readonly activeWakes = new Map<BusinessWakeKind, string>()
  constructor(ctx: DurableObjectState, env: GuestInboxHubEnv) {
    super(ctx, env)
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  override async fetch(request: Request): Promise<Response> {
    if (!this.env.DB || !this.env.BETTER_AUTH_SECRET) return failure(503, 'REALTIME_CONFIGURATION_REQUIRED', 'Dashboard realtime configuration is incomplete', 'realtime')
    return await this.handleRequest(request)
  }

  async savePostSchedule(organizationId: string, input: import('~/server/domain/scheduled-publications').PostScheduleInput) {
    const { savePostPublicationSchedule } = await import('~/server/domain/scheduled-publications')
    return await this.writeArmed(organizationId, () => savePostPublicationSchedule(this.env.DB, organizationId, input))
  }

  async savePublicationPreparation(organizationId: string, write: BatchQuery) {
    return await this.writeArmed(organizationId, () => queryFirst<Record<string, string | null>>(this.env.DB, write.query, write.params))
  }

  private async writeArmed<T>(organizationId: string, write: () => Promise<T>): Promise<T> {
    // The alarm must be armed before the write and must see the committed row when it runs. A callback that throws resets the
    // object (https://developers.cloudflare.com/durable-objects/api/state/#blockconcurrencywhile), so the D1 write's failure is
    // carried out and thrown to the caller here.
    const [written] = await this.ctx.blockConcurrencyWhile(async () => {
      await this.scheduleWake(organizationId, 'publications', Date.now())
      return Promise.allSettled([write()])
    })
    if (written.status === 'rejected') throw written.reason
    return written.value
  }

  private async handleRequest(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/broadcast' && request.method === 'POST') {
      return await this.handleBroadcast(request)
    }

    if (url.pathname === '/wake' && request.method === 'POST') {
      const organizationId = request.headers.get('x-blawby-organization-id')
      const body: unknown = await request.json()
      const kind = isRecord(body) ? BUSINESS_WAKE_KINDS.find(value => value === body.kind) : undefined
      if (!organizationId || !kind || !isRecord(body) || typeof body.due_at !== 'number' || !Number.isSafeInteger(body.due_at)) {
        return failure(400, 'INVALID_BUSINESS_DEADLINE', 'A business wake needs an organization, purpose and deadline', 'due_at')
      }
      await this.scheduleWake(organizationId, kind, body.due_at)
      return new Response(null, { status: 204 })
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return failure(426, 'WEBSOCKET_UPGRADE_REQUIRED', 'Expected WebSocket upgrade', 'Upgrade')
    }

    // The public Worker verifies the session and scope before creating these
    // headers for the private binding. No client headers are forwarded.
    const attachment = {
      organizationId: request.headers.get('x-blawby-organization-id'),
      userId: request.headers.get('x-blawby-user-id'),
      sessionId: request.headers.get('x-blawby-session-id'),
      sessionToken: request.headers.get('x-blawby-session-token'),
    }
    if (!isSocketAttachment(attachment)) return failure(401, 'UNAUTHORIZED', 'Authentication required', 'session')
    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]
    if (!client || !server) return failure(500, 'WEBSOCKET_UNAVAILABLE', 'WebSocket pair unavailable', 'realtime')
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment(attachment)
    return new Response(null, { status: 101, webSocket: client })
  }

  private async scheduleWake(organizationId: string, kind: BusinessWakeKind, at: number): Promise<void> {
    await this.ctx.storage.transaction(async (storage) => {
      const wakes = await storage.get<BusinessWakes>(BUSINESS_WAKES) ?? {}
      const previous = wakes[kind]
      if (previous && (previous.revision === this.activeWakes.get(kind) || previous.requested_at !== undefined)) {
        wakes[kind] = { ...previous, requested_at: Math.min(previous.requested_at ?? Infinity, at) }
      } else if (!previous || at < previous.at) {
        wakes[kind] = { at, revision: crypto.randomUUID() }
      }
      if (wakes[kind] !== previous) {
        await storage.put(BUSINESS_WAKES, wakes)
      }
      await storage.put(BUSINESS_ORGANIZATION, organizationId)
      // A newer alarm replaces Cloudflare's retry. The running alarm will see these saved wakes when it finishes.
      if (this.activeWakes.size) return
      const scheduled = await storage.getAlarm()
      if (scheduled !== null && previous?.requested_at !== undefined) return
      const pendingTimes = BUSINESS_WAKE_KINDS.flatMap(purpose => {
        const wake = wakes[purpose]
        return wake ? [wake.at] : []
      })
      const earliest = Math.min(...pendingTimes)
      if (Number.isFinite(earliest) && (scheduled === null || earliest < scheduled)) await storage.setAlarm(earliest)
    })
  }

  private async runWake(organizationId: string, kind: BusinessWakeKind, now: number, retry: boolean): Promise<number | null> {
    if (kind === 'outbox') {
      const { sendDueOutbox } = await import('~/server/domain/scheduled-guest-messages')
      const { next } = await sendDueOutbox(this.env.DB, this.env, organizationId, new Date(now).toISOString())
      return next === null ? null : Date.parse(next)
    }
    if (kind === 'publications') {
      const { runScheduledPublications } = await import('~/server/domain/scheduled-publications')
      return runScheduledPublications(this.env, organizationId, now, retry)
    }
    if (kind === 'rent' || kind === 'delivery_expiry') {
      let next: string | null
      let changed: boolean
      let failures: Error[] = []
      const instant = new Date(now).toISOString()
      if (kind === 'rent') {
        const { maintainOngoingRent } = await import('~/server/domain/rent-reminders')
        const result = await maintainOngoingRent(this.env.DB, this.env, organizationId, instant)
        next = result.next
        failures = result.failures
        changed = next !== null
      } else {
        const { expireDueTasks } = await import('~/server/domain/tasks')
        const result = await expireDueTasks(this.env.DB, organizationId, instant)
        next = result.next
        changed = result.changed
      }
      const deadline = next === null ? null : Date.parse(next)
      if (changed || retry) {
        try {
          if (kind === 'rent') await this.scheduleWake(organizationId, 'outbox', now)
          await publishBusinessInvalidation(this.env, organizationId)
        } catch (cause) {
          failures.push(new Error(`${kind} changes could not be announced`, { cause }))
        }
      }
      if (failures.length) throw new BusinessWakeFailure(failures, `${kind}: ${failures.map(failure => describeFailure(failure)).join('; ')}`, deadline)
      return deadline
    }
    if (kind === 'checkout') {
      const { dispatchStayCheckoutDeadlines } = await import('~/server/domain/stays')
      return dispatchStayCheckoutDeadlines(this.env, organizationId, now)
    }
    if (kind === 'calendar') {
      const { publishEvent } = await import('~/server/events')
      await publishEvent(this.env, { type: 'calendar.changed', organization_id: organizationId, booking_id: null })
      return null
    }
    if (kind === 'busy_calendars') {
      const { syncBusyCalendars } = await import('~/server/domain/member-scheduling')
      return syncBusyCalendars(this.env, organizationId, now)
    }
    if (kind === 'channex_ari') {
      const { deliverPendingChannelNights } = await import('~/server/domain/stays')
      return deliverPendingChannelNights(this.env, organizationId, now)
    }
    const { runDueBusinessWork } = await import('~/server/domain/due-business-work')
    if (kind === 'reviews' || kind === 'retention' || kind === 'ad_spend') return (await runDueBusinessWork(this.env, organizationId, kind, now)).next
    throw new Error(`Business wake ${kind} has no processor`)
  }

  override async alarm(info?: AlarmInvocationInfo): Promise<void> {
    const organizationId = await this.ctx.storage.get<string>(BUSINESS_ORGANIZATION)
    if (!organizationId) throw new Error('The alarm fired for a hub that holds no organization')
    const now = Date.now()
    const wakes = await this.ctx.storage.transaction(async storage => {
      const saved = await storage.get<BusinessWakes>(BUSINESS_WAKES)
      if (saved) return saved
      // The previous outbox alarm could store only its organization.
      const outbox: BusinessWakes = { outbox: { at: now, revision: crypto.randomUUID() } }
      await storage.put(BUSINESS_WAKES, outbox)
      return outbox
    })
    const due = BUSINESS_WAKE_KINDS.flatMap(kind => {
      const wake = wakes[kind]
      return wake && wake.at <= now ? [{ kind, wake }] : []
    })
    for (const { kind, wake } of due) this.activeWakes.set(kind, wake.revision)
    const exhausted = info?.retryCount === ALARM_MAX_RETRIES
    const retained = new Map<BusinessWakeKind, string>()
    const results = await Promise.allSettled(due.map(async ({ kind, wake }) => {
      let next: number | null
      let failure: Error | null = null
      try {
        next = await this.runWake(organizationId, kind, now, info?.isRetry === true)
      } catch (cause) {
        failure = new Error(`${kind} wake for ${organizationId}`, { cause })
        next = cause instanceof BusinessWakeFailure ? cause.next : null
      }
      await this.ctx.storage.transaction(async storage => {
        const pending = await storage.get<BusinessWakes>(BUSINESS_WAKES)
        if (!pending) throw new Error('The business alarm lost its scheduled work')
        const current = pending[kind]
        const requestedAt = current && current.revision !== wake.revision ? current.at : current?.requested_at
        const nextAt = Math.min(requestedAt ?? Infinity, next === null || failure && next <= now ? Infinity : next)
        if (failure) {
          if (exhausted && Number.isFinite(nextAt)) {
            pending[kind] = { at: nextAt, revision: crypto.randomUUID() }
          } else {
            retained.set(kind, wake.revision)
            pending[kind] = { ...wake, requested_at: exhausted ? undefined : requestedAt ?? null }
          }
        } else {
          pending[kind] = Number.isFinite(nextAt) ? { at: nextAt, revision: crypto.randomUUID() } : null
        }
        await storage.put(BUSINESS_WAKES, pending)
      })
      return failure
    }))
    this.activeWakes.clear()
    const failures = results.flatMap((result, index) => {
      if (result.status === 'fulfilled') return result.value ? [result.value] : []
      const { kind, wake } = due[index]!
      retained.set(kind, wake.revision)
      return [new Error(`Could not persist the ${kind} wake for ${organizationId}`, { cause: result.reason })]
    })
    // Let Cloudflare retry failed alarms. Give other deadlines their own alarm once its retries are exhausted.
    if (!failures.length || exhausted) await this.ctx.storage.transaction(async storage => {
      const pending = await storage.get<BusinessWakes>(BUSINESS_WAKES)
      if (!pending) throw new Error('The business alarm lost its scheduled work')
      const times = BUSINESS_WAKE_KINDS.flatMap(kind => {
        const wake = pending[kind]
        return wake && wake.revision !== retained.get(kind) ? [wake.at] : []
      })
      if (times.length) await storage.setAlarm(Math.min(...times))
    })
    if (failures.length) throw new AggregateError(failures, `[NITRO_SERVER_ERROR] ${failures.map(error => describeFailure(error)).join(' | ')}`)
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (message === 'ping' || (typeof message === 'string' && message === 'ping')) {
      socket.send('pong')
    }
  }

  override webSocketError(socket: WebSocket, error: unknown): void {
    console.error('Dashboard WebSocket error', error)
    socket.close(1011, 'Guest inbox connection error')
  }

  private async handleBroadcast(request: Request): Promise<Response> {
    let event: unknown
    try {
      event = await request.json()
    } catch {
      return failure(400, 'INVALID_JSON', 'Dashboard invalidation must be valid JSON', 'body')
    }
    const organizationId = request.headers.get('x-blawby-organization-id')
    if (!organizationId || !isDashboardInvalidation(event) || event.organization_id !== organizationId) {
      return failure(400, 'INVALID_DASHBOARD_INVALIDATION', 'Invalid dashboard invalidation', 'body')
    }
    // Each recipient's transcript tail is read here; a publication cannot supply one.
    if ('tail' in event) return failure(400, 'INVALID_DASHBOARD_INVALIDATION', 'A publication cannot carry transcript entries', 'tail')
    const accountUserId = request.headers.get('x-blawby-account-user-id')
    if (accountUserId !== null) {
      if (!accountUserId || !('conversation_id' in event) || ('scheduled' in event && event.scheduled) || ('team' in event && event.team)
        || ('user_id' in event && event.user_id !== accountUserId)) {
        return failure(400, 'INVALID_DASHBOARD_INVALIDATION', 'Invalid account conversation event', 'body')
      }
      return this.broadcastToSockets(event, accountUserId)
    }
    const scheduledAuthor = request.headers.get(SCHEDULED_AUTHOR_HEADER)
    const scheduleOnly = event.type === 'MESSAGE_UPDATE' && event.scheduled === true
    const scheduledSend = event.type === 'MESSAGE_CREATE' && !event.team && scheduledAuthor !== null
    if (scheduleOnly ? scheduledAuthor === null : scheduledAuthor !== null && !scheduledSend) {
      return failure(400, 'INVALID_DASHBOARD_INVALIDATION', 'Invalid scheduled message audience', SCHEDULED_AUTHOR_HEADER)
    }
    // Arm committed work before broadcasting, so a failed socket cannot lose its deadline.
    const wakesOutbox = event.type === 'stay.changed' || event.type === 'business.changed' || event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE'
    const now = Date.now()
    await Promise.all([
      wakesOutbox && this.scheduleWake(organizationId, 'outbox', now),
      event.type === 'stay.changed' && event.booking_id && this.scheduleWake(organizationId, 'delivery_expiry', now),
    ])
    return this.deliver(event, organizationId, scheduleOnly, scheduledAuthor)
  }

  private async deliver(event: DashboardInvalidation, organizationId: string, scheduleOnly: boolean, scheduledAuthor: string | null): Promise<Response> {
    const accounts = !scheduleOnly && !('team' in event && event.team) ? await guestAudience(this.env, event) : []
    const namespace = this.env.GUEST_INBOX_HUBS
    if (accounts.length && !namespace) return failure(503, 'REALTIME_CONFIGURATION_REQUIRED', 'Guest inbox binding is not configured', 'realtime')
    const guestEvent = event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE' ? { ...event, location_id: null } : event
    const responses = await Promise.all([
      this.broadcastToSockets(event, null, scheduledAuthor),
      ...accounts.map(userId => {
        const binding = namespace!
        const recipient = binding.get(binding.idFromName(guestInboxTarget(null, userId)))
        return recipient.fetch('https://guest-inbox.internal/broadcast', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-blawby-organization-id': organizationId, 'x-blawby-account-user-id': userId },
          body: JSON.stringify(guestEvent),
        })
      }),
    ])
    return responses.find(response => !response.ok) ?? new Response(null, { status: 204 })
  }

  private async broadcastToSockets(event: DashboardInvalidation, accountUserId: string | null, scheduledAuthor: string | null = null): Promise<Response> {
    const organizationId = event.organization_id
    const scheduleOnly = event.type === 'MESSAGE_UPDATE' && event.scheduled === true
    const scheduledSend = event.type === 'MESSAGE_CREATE' && !event.team && scheduledAuthor !== null
    // Every eligible dashboard must receive the event. A socket whose send
    // throws is closed so its client reconnects and reconciles, and the
    // publication fails with its code so the committed write's caller sees it
    // and the idempotent retry repairs it.
    const encoded = JSON.stringify(event)
    const scheduledChange = scheduleOnly || scheduledSend
      ? JSON.stringify({ ...event, type: 'MESSAGE_UPDATE', scheduled: true, message: undefined, location_id: null })
      : encoded
    const scheduleTaskChange = scheduleOnly && scheduledAuthor === '' ? JSON.stringify({
      type: 'business.changed', event_id: event.event_id, organization_id: organizationId, occurred_at: event.occurred_at,
    } satisfies DashboardInvalidation) : null
    let eligible = 0
    const failures: string[] = []
    const sessions = new Map<string, Awaited<ReturnType<typeof socketSession>>>()
    const memberships = new Map<string, ResolvedMembership | null>()
    const deliveries = new Map<string, string | null>()
    const { resolveMembership, roleAllows } = await memberAccess()
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue
      const attachment: unknown = socket.deserializeAttachment()
      if (!isSocketAttachment(attachment)) {
        socket.close(1011, 'Guest inbox connection error')
        continue
      }
      if (accountUserId === null ? attachment.organizationId !== organizationId : attachment.organizationId !== null || attachment.userId !== accountUserId) continue
      if ((event.type === 'CONVERSATION_LEAVE' || event.type === 'MESSAGE_ACK') && event.user_id !== attachment.userId) continue
      const sessionKey = JSON.stringify([attachment.userId, attachment.sessionId, attachment.sessionToken])
      if (!sessions.has(sessionKey)) sessions.set(sessionKey, await socketSession(this.env, attachment))
      const session = sessions.get(sessionKey)
      if (session && accountUserId === null && !memberships.has(attachment.userId)) {
        memberships.set(attachment.userId, await resolveMembership(this.env, { organizationId, userId: attachment.userId }))
      }
      const membership = session ? memberships.get(attachment.userId) : null
      let eventToSend = encoded
      const revoke = !session || (accountUserId === null && !membership)
      if (membership) {
        if (!deliveries.has(attachment.userId)) {
          const [seesConversation, tail] = await Promise.all([
            !scheduleOnly || scheduleTaskChange ? canReceive(this.env, membership, event) : false,
            writtenMessageTail(this.env, event, { userId: attachment.userId, organizationId }),
          ])
          const seesSchedule = (scheduleOnly || !seesConversation) && (scheduledAuthor === ''
            ? await roleAllows({ ...membership, permissions: { operations: ['update'] } }) : scheduledAuthor === attachment.userId)
          deliveries.set(attachment.userId, !scheduleOnly && seesConversation ? tail ? JSON.stringify({ ...event, tail }) : encoded
            : seesSchedule ? scheduledChange : seesConversation ? scheduleTaskChange : null)
        }
        const delivery = deliveries.get(attachment.userId)
        if (!delivery) continue
        eventToSend = delivery
      } else if (session && accountUserId !== null) {
        // The guest audience already named this account for this message.
        if (!deliveries.has(accountUserId)) {
          const tail = await writtenMessageTail(this.env, event, { userId: accountUserId })
          deliveries.set(accountUserId, tail ? JSON.stringify({ ...event, tail }) : encoded)
        }
        eventToSend = deliveries.get(accountUserId)!
      }
      if (socket.readyState !== WebSocket.OPEN) continue
      eligible += 1
      try {
        if (revoke) {
          if (event.type === 'access.changed') socket.send(encoded)
          socket.close(1008, 'Session or conversation access ended')
        } else socket.send(eventToSend)
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error))
        socket.close(1011, 'Dashboard update delivery failed')
      }
    }
    if (failures.length > 0) {
      return Response.json({
        error: `Dashboard invalidation failed for ${failures.length} of ${eligible} connected dashboards: ${failures.join('; ')}`,
        code: 'DASHBOARD_DELIVERY_FAILED',
        field: 'realtime',
        eligible,
        failed: failures.length,
      }, { status: 502 })
    }

    return new Response(null, { status: 204 })
  }
}
