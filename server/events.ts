import type { BusinessWakeKind } from '~/server/cloudflare/guest-inbox-events'
import type { CloudflareEnv } from '~/server/utils/auth'
import type { VoucherSubject } from '~/server/domain/gift-vouchers'
import type { ChannelStayTerms } from '~/server/domain/stays'
import type { PaymentFinancialEvent } from '~/server/domain/payments/notifications'
import type { McpToolCallEvent } from '~/server/utils/mcp-telemetry'
import { isRecord } from '~/server/utils/type-guards'

/*
  What happened, said once by the write that did it. The write sends one
  message to Cloudflare's queue and answers; Cloudflare delivers the message to
  this Worker within seconds, retries a delivery that fails and keeps one that
  never succeeds in the dead-letter queue. Nothing here runs on a timer, and no
  write waits on what reacts to it.
*/
export type DomainEvent =
  | { type: 'booking.created'; organization_id: string; conversation_id: string }
  /** A business finished setup. `visitor` is the analytics identity of the request that finished it. */
  | { type: 'business.created'; organization_id: string; visitor: Record<string, string> | null }
  | { type: 'booking.status_changed'; organization_id: string; conversation_id: string; message_id: string; delivery_id: string }
  | { type: 'booking.change'; organization_id: string; conversation_id: string; entry_id: string; proposal_id: string }
  /** A booking given to another member at `version`; `from_name` is who held it, read before a departure removed them. */
  | { type: 'booking.handover'; organization_id: string; booking_id: string; version: number; from_member_id: string | null; from_name: string | null; to_member_id: string }
  | { type: 'business.wake'; organization_id: string; kind: Exclude<BusinessWakeKind, 'calendar'>; due_at: number }
  | { type: 'domain.check_requested'; organization_id: string; domains: Array<{ id: string; cloudflare_hostname_id: string | null }>; actor?: { id: string; type: 'owner' | 'admin' } }
  | { type: 'deployment.adopt_pending_work' }
  | { type: 'site.cache_changed'; organization_id: string; invalidation_id: string | null }
  | { type: 'calendar.changed'; organization_id: string; booking_id: string | null }
  | { type: 'calendar.cleanup'; organization_id: string }
  /** Already-redacted operational telemetry and the related MCP usage. */
  | { type: 'mcp.telemetry'; record: McpToolCallEvent }
  /** A job was created, given out, moved or closed in this business: its conversation, its post and its reminders follow. */
  | { type: 'jobs.changed'; organization_id: string; task_ids: string[]; /** Post without alerting anyone: the jobs are not news (an import, or work that already existed). */ quiet?: boolean; /** The member whose write changed the jobs has read their notices; absent when a guest, channel or Blawby made it. */ actor_user_id?: string }
  /** A saved stay's guest messages, nights and dashboard publication. */
  | {
      type: 'stay.changed'
      organization_id: string
      booking_id: string
      product_id: string
      location_id: string
      version: number
      nights_changed: boolean
      review_due_at?: number | null
      push_ranges: ReadonlyArray<readonly [string, string]>
      prior_homes?: ReadonlyArray<{ product_id: string; location_id: string }>
      /** The member whose write changed the stay; absent when a guest, channel or Blawby made it. */
      actor_user_id?: string
      quiet: boolean
      task_ids: string[]
      guest_cancellation_refund_minor?: number
      checkout_expires_at?: string
      checkout_saved?: true
    }
  | { type: 'stay.checkout_expired'; organization_id: string; kind: 'request'; id: string }
  | { type: 'stay.channel_revision'; organization_id: string; booking_id: string; revision_id: string; previous: ChannelStayTerms | null; terms: ChannelStayTerms }
  | { type: 'stay.guide_changed'; organization_id: string; product_id: string }
  | { type: 'payment.financial'; organization_id: string; payment_id: string; notice?: PaymentFinancialEvent }
  | { type: 'payment.checkout_started'; organization_id: string; payment_id: string; saved_cards_offered: number | null }
  | {
      type: 'payment.captured'; organization_id: string; payment_id: string
      /** What Stripe captured; null when a voucher paid the whole purchase. */
      notice: PaymentFinancialEvent | null
      intent_created: number; saved_method_id: string | null
      booking: { unit: 'nights'; id: string } | { unit: 'slot'; conversation_id: string } | { unit: 'order'; id: string } | null
    }
  /** A voucher paid for a booking or order, or got its value back: Stripe Tax's record follows. */
  | { type: 'voucher.tax'; organization_id: string; subject: VoucherSubject }
  /** A paid order was shipped or collected: the buyer is told. */
  | { type: 'order.fulfilled'; organization_id: string; order_id: string }
  | { type: 'order.cancelled'; organization_id: string; order_id: string }
  /** An automatic message failed while it was planned, so no send will report it. */
  | { type: 'message.not_delivered'; organization_id: string; scheduled_message_id: string }

type EventDeliveryOptions = { delaySeconds: number }
/** A request's env carries its `waitUntil`; a queue consumer or cron run has none and awaits each send. */
export interface EventsEnv { DB?: D1Database; EVENTS?: { send(_event: DomainEvent, _options?: EventDeliveryOptions): Promise<void> }; waitUntil?: (_promise: Promise<unknown>) => void }

/**
 * What the AIRBNB_SYNC queue carries, consumed one delivery at a time
 * (server/integrations/channex/airbnb-sync.ts): one step of a listing's job,
 * or one step of disconnecting the account.
 */
export type AirbnbSyncMessage =
  | { type: 'airbnb.sync_step'; organization_id: string; job_id: string }
  | { type: 'airbnb.disconnect'; organization_id: string; user_id: string; channel_id: string }

export interface AirbnbSyncEnv { AIRBNB_SYNC?: {
  send(_message: AirbnbSyncMessage, _options?: { delaySeconds: number }): Promise<void>
  sendBatch(_messages: Array<{ body: AirbnbSyncMessage }>): Promise<void>
} }

export function isAirbnbSyncMessage(value: unknown): value is AirbnbSyncMessage {
  return typeof value === 'object' && value !== null && 'type' in value && (value.type === 'airbnb.sync_step' || value.type === 'airbnb.disconnect')
}

export async function publishAirbnbSync(env: AirbnbSyncEnv, message: AirbnbSyncMessage, options?: { delaySeconds: number }): Promise<void> {
  if (!env.AIRBNB_SYNC) throw new Error('The AIRBNB_SYNC queue is not bound: an Airbnb sync step could not be queued')
  await env.AIRBNB_SYNC.send(message, options)
}

/** The most messages one Queues `sendBatch` call takes (developers.cloudflare.com/queues/platform/limits); a hundred of these small messages stay far under its 256 KB. */
const MAX_QUEUE_BATCH = 100

/** Queue many steps, a call for each hundred; a refused call is thrown. */
export async function publishAirbnbSyncs(env: AirbnbSyncEnv, messages: AirbnbSyncMessage[]): Promise<void> {
  if (!env.AIRBNB_SYNC) throw new Error('The AIRBNB_SYNC queue is not bound: an Airbnb sync step could not be queued')
  for (let start = 0; start < messages.length; start += MAX_QUEUE_BATCH) {
    await env.AIRBNB_SYNC.sendBatch(messages.slice(start, start + MAX_QUEUE_BATCH).map(body => ({ body })))
  }
}

/**
 * Announce what a write did. The write's own batch has already committed. In a
 * request the send runs after the response (owner decision: a save answers once
 * D1 commits, and its queued side effects are sent after); a rejected send is
 * the runtime's to record. Outside a request the caller awaits it.
 */
export async function publishEvent(env: EventsEnv, event: DomainEvent, options?: EventDeliveryOptions): Promise<void> {
  if (!env.EVENTS) throw new Error('The EVENTS queue is not bound: a write could not announce what it did')
  const sent = env.EVENTS.send(event, options)
  if (env.waitUntil) env.waitUntil(sent)
  else await sent
}

/** Task mutations return their IDs in the same batch that writes them. */
export function changedTaskIds(batch: readonly D1Result[]): string[] {
  return [...new Set(batch.flatMap(result => result.results.flatMap(row =>
    isRecord(row) && typeof row.changed_task_id === 'string' ? [row.changed_task_id] : [])))]
}

export async function publishChangedJobs(env: EventsEnv, organizationId: string, taskIds: string[], actorUserId?: string): Promise<void> {
  if (taskIds.length) await publishEvent(env, { type: 'jobs.changed', organization_id: organizationId, task_ids: taskIds, ...actorUserId && { actor_user_id: actorUserId } })
}

/** React to one event. A throw is the delivery's failure: Cloudflare retries it. */
export async function consumeEvent(env: CloudflareEnv, event: DomainEvent): Promise<void> {
  if (event.type === 'booking.change') {
    const { deliverBookingChange } = await import('~/server/domain/guest-threads/booking-changes')
    await deliverBookingChange(env, event)
    return
  }
  if (event.type === 'booking.handover') {
    const { deliverBookingHandover } = await import('~/server/domain/guest-threads/booking-changes')
    await deliverBookingHandover(env, event)
    return
  }
  if (event.type === 'booking.created') {
    const { notifyProductBookingCreated } = await import('~/server/domain/product-bookings')
    await notifyProductBookingCreated(env, env.DB, event.organization_id, event.conversation_id)
    return
  }
  if (event.type === 'business.created') {
    const { completeOnboarding } = await import('~/server/utils/organization-provisioning')
    await completeOnboarding(env, env.DB, event)
    return
  }
  if (event.type === 'calendar.changed' || event.type === 'calendar.cleanup') {
    const calendar = await import('~/server/utils/google-calendar')
    if (event.type === 'calendar.changed') {
      if (event.booking_id !== null) {
        const { enqueueReservationWebhooks } = await import('~/server/domain/reservation-webhooks')
        await enqueueReservationWebhooks(env, event.organization_id)
      }
      await calendar.drainCalendarChange(env, event.organization_id, event.booking_id)
    } else await calendar.drainCalendarCleanup(env, event.organization_id)
    return
  }
  if (event.type === 'business.wake') {
    const { scheduleBusinessWake } = await import('~/server/cloudflare/guest-inbox-events')
    await scheduleBusinessWake(env, event.organization_id, event.kind, event.due_at)
    return
  }
  if (event.type === 'deployment.adopt_pending_work') {
    const { enqueueOutstandingWork } = await import('~/server/domain/due-business-work')
    const { reconcileZarazAnalytics } = await import('~/server/utils/zaraz-analytics')
    await enqueueOutstandingWork(env)
    // Domain migrations run before the Worker and do not dispatch dashboard domain events.
    await reconcileZarazAnalytics(env, env.DB)
    return
  }
  if (event.type === 'domain.check_requested') {
    const { reconcileRequestedDomains } = await import('~/server/utils/domain-dashboard-actions')
    await reconcileRequestedDomains(env, event)
    return
  }
  if (event.type === 'site.cache_changed') {
    const { drainOrganizationSocialCardRefresh } = await import('~/server/utils/social-card')
    await drainOrganizationSocialCardRefresh(env.DB, env, event.organization_id, event.invalidation_id)
    return
  }
  if (event.type === 'mcp.telemetry') {
    const { logMcpToolCallEvent, MCP_AUDIT_RETENTION_DAYS, MCP_DIAGNOSTIC_RETENTION_DAYS } = await import('~/server/utils/mcp-telemetry')
    const { RETENTION_HUB, retentionWakeAt } = await import('~/server/domain/due-business-work')
    const { scheduleBusinessWake } = await import('~/server/cloudflare/guest-inbox-events')
    await logMcpToolCallEvent(env.DB, event.record)
    const diagnostic = event.record.arguments_summary_json?.startsWith('{"_diagnostic":true,')
    const days = diagnostic ? MCP_DIAGNOSTIC_RETENTION_DAYS : MCP_AUDIT_RETENTION_DAYS
    await scheduleBusinessWake(env, RETENTION_HUB, 'retention', retentionWakeAt(Date.parse(event.record.created_at) + days * 86_400_000))
    return
  }
  if (event.type === 'booking.status_changed') {
    const { deliverBookingStatusUpdate } = await import('~/server/domain/guest-threads/operations')
    await deliverBookingStatusUpdate(env, event)
    return
  }
  if (event.type === 'stay.channel_revision') {
    const { notifyChannelStay } = await import('~/server/utils/notifications')
    await notifyChannelStay(env, env.DB, event.organization_id, { stayId: event.booking_id, revisionId: event.revision_id, previous: event.previous, terms: event.terms })
    return
  }
  if (event.type === 'stay.guide_changed') {
    const { planStayCheckInMessages } = await import('~/server/domain/scheduled-guest-messages')
    const { scheduleBusinessWake } = await import('~/server/cloudflare/guest-inbox-events')
    await planStayCheckInMessages(env.DB, event.organization_id, event.product_id)
    await scheduleBusinessWake(env, event.organization_id, 'outbox', Date.now())
    return
  }
  if (event.type === 'payment.checkout_started') {
    const { recordCheckoutStarted } = await import('~/server/domain/booking-analytics')
    await recordCheckoutStarted(env.DB, event)
    return
  }
  if (event.type === 'payment.financial' || event.type === 'payment.captured') {
    const { notifyRecordedPayment } = await import('~/server/domain/payments/events')
    await notifyRecordedPayment(env, event)
    return
  }
  if (event.type === 'voucher.tax') {
    const { recordVoucherTax } = await import('~/server/domain/payments/tax')
    await recordVoucherTax(env, event)
    return
  }
  if (event.type === 'order.fulfilled') {
    const { notifyOrderFulfilled } = await import('~/server/utils/notifications')
    await notifyOrderFulfilled(env, env.DB, event.organization_id, event.order_id)
    return
  }
  if (event.type === 'message.not_delivered') {
    const { notifyMessageNotDelivered } = await import('~/server/utils/notifications')
    await notifyMessageNotDelivered(env, env.DB, event.organization_id, { scheduledMessageId: event.scheduled_message_id })
    return
  }
  if (event.type === 'order.cancelled') {
    const { notifyOrderCancelled } = await import('~/server/utils/notifications')
    await notifyOrderCancelled(env, env.DB, event.organization_id, event.order_id)
    return
  }
  if (event.type === 'stay.checkout_expired') {
    const { expireStayRequest } = await import('~/server/domain/stays')
    await expireStayRequest(env.DB, env, event.organization_id, event.id)
    return
  }
  if (event.type === 'stay.changed' && event.checkout_expires_at) {
    const { scheduleBusinessWake } = await import('~/server/cloudflare/guest-inbox-events')
    await scheduleBusinessWake(env, event.organization_id, 'checkout', Date.parse(event.checkout_expires_at))
  }
  if (event.type === 'stay.changed' || event.type === 'jobs.changed') {
    const alertFailures: AggregateError[] = []
    const deferAlertFailure = (failure: AggregateError) => { alertFailures.push(failure) }
    try {
      if (event.task_ids.length) {
        const { postJobs } = await import('~/server/domain/cleaner-jobs')
        await postJobs(env, env.DB, event.organization_id, event.task_ids, event.quiet === true, event.actor_user_id ?? null, deferAlertFailure)
      }
      if (event.type === 'jobs.changed') {
        const { publishBusinessInvalidation } = await import('~/server/cloudflare/guest-inbox-events')
        await publishBusinessInvalidation(env, event.organization_id)
      } else {
        if (event.review_due_at != null) {
          const { scheduleBusinessWake } = await import('~/server/cloudflare/guest-inbox-events')
          await scheduleBusinessWake(env, event.organization_id, 'reviews', event.review_due_at)
        }
        await publishEvent(env, { type: 'calendar.changed', organization_id: event.organization_id, booking_id: event.booking_id })
        const { reactToStayChange } = await import('~/server/domain/stays')
        await reactToStayChange(env, event, deferAlertFailure)
      }
    } catch (error) {
      if (!alertFailures.length) throw error
      throw new AggregateError([...alertFailures, error], 'The assignment alerts and event completion failed', { cause: error })
    }
    if (alertFailures.length === 1) throw alertFailures[0]
    if (alertFailures.length > 1) throw new AggregateError(alertFailures, 'Assignment alerts failed')
    return
  }
  throw new Error(`Unknown event ${JSON.stringify(event)}`)
}
