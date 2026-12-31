import { GUEST_MESSAGE_VARIABLE_GROUPS, guestMessageBookingJoinsSql, guestMessageBookingJsonSql, guestMessageVariables, messageHomesQuery, renderSocialReply, requireHomeVariables, type GuestMessageBooking, type MessageHomeRow, type GuestMessageVariable } from './guest-message-variables'
import { HTTPError } from 'nitro'
import { executeBatch, queryAll, queryAllPages, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import { BATCH_VIEWER, conversationBookingDetailsSql, type MemberAccessPrincipal } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { AIRBNB_SUPPORT_CONVERSATION_SQL, assertConversationAccess, conversationMemberSql, parseMessagePayload, type ConversationRow, type MessageRow } from '~/server/domain/conversations'
import { publicTenantVisibilitySql } from '~/server/utils/public-base'
import { resolvePublicPageIdentity } from '~/server/utils/pageview-tracking'
import type { CloudflareEnv } from '~/server/utils/auth'
import { organizationEventQuery } from '~/server/utils/organization-events'
import { BOOKING_RECORDS_SQL, bookedRecordWindow, type BookedRecord } from '~/server/domain/requests'
import { formatPostalAddress, parsePostalAddress } from '~/utils/postal-address'
import { getStay, readStayHome, stayAccessFor, type StayAccess } from '~/server/domain/stays'
import { isValidInstant, localNow } from '~/utils/timezone'
import { platformText } from '~/shared/platform-locales'
import { BOOKING_SCHEDULE_SQL, CHECK_IN_MESSAGE_TITLE, commentHasKeyword, INSTAGRAM_MESSAGE_BYTES, isScheduledCancellationCode, isSocialReplySchedule, scheduledCancellationReason, messageListPage, messageText, messagingError, parseGuestMessageSchedule, SCHEDULE_LIMITS, type BookingMessageSchedule, type GuestMessageSchedule, type MessageListQuery, type SocialReplyProvider } from './guest-message-schedule'
import { operationDedupeKey, sendScheduledGuestReply } from './guest-threads/operations'
import { isDeliverySent } from './guest-threads/deliveries'
import type { GuestThreadDeliveryStatus } from './guest-threads/types'
import { planTemplateMessages, planUnreachableStays, publishScheduledGuestMessageChange } from './scheduled-guest-messages'
import type { GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'

export interface MessageTemplateRow {
  id: string
  organization_id: string
  title: string
  body: string
  schedule_json: string | null
  schedule_enabled_at: string | null
  version: number
  created_at: string
  updated_at: string
}

export type MessageTemplateKind = 'automatic' | 'quick_reply'

export interface MessageTemplate {
  id: string
  organization_id: string
  title: string
  body: string
  kind: MessageTemplateKind
  schedule: GuestMessageSchedule | null
  version: number
  created_at: string
  updated_at: string
}

function manager(access: StayAccess): void {
  if (!access.manage) messagingError(403, 'MESSAGING_ROLE_REQUIRED', 'Only workspace managers can change quick replies', 'permissions.operations.update')
}

function messageTemplateNotFound(): never {
  messagingError(404, 'MESSAGE_TEMPLATE_NOT_FOUND', 'This message template does not exist in this workspace', 'template_id')
}

function expectedTemplateVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    messagingError(422, 'INVALID_MESSAGING_FIELD', 'version must be the current positive integer template version', 'version')
  }
  return value
}

function timestamp(value: unknown, field: string): asserts value is string {
  if (!isValidInstant(value) || new Date(value).toISOString() !== value) messagingError(500, 'INVALID_MESSAGING_DATA', `The stored ${field} timestamp is invalid`, field)
}

export function templateSchedule(row: MessageTemplateRow): GuestMessageSchedule | null {
  let value: unknown = null
  if (row.schedule_json !== null) {
    try { value = JSON.parse(row.schedule_json) }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      messagingError(500, 'INVALID_MESSAGE_TEMPLATE', 'The automatic message schedule is not valid JSON', 'schedule')
    }
  }
  const schedule = parseGuestMessageSchedule(value, true)
  if ((schedule === null) !== (row.schedule_enabled_at === null)) messagingError(500, 'INVALID_MESSAGE_TEMPLATE', 'The saved schedule has no matching activation timestamp', 'scheduleEnabledAt')
  if (row.schedule_enabled_at !== null) timestamp(row.schedule_enabled_at, 'scheduleEnabledAt')
  return schedule
}

/** A template the booking planner sends: a schedule around bookings, or none. An Instagram or Facebook reply is never planned. */
export function bookingSchedule(row: MessageTemplateRow): BookingMessageSchedule | null {
  const schedule = templateSchedule(row)
  if (schedule && isSocialReplySchedule(schedule)) messagingError(500, 'INVALID_MESSAGE_TEMPLATE', 'An Instagram or Facebook reply is not sent for bookings', 'schedule')
  return schedule
}

export function messageTemplate(row: MessageTemplateRow): MessageTemplate {
  const schedule = templateSchedule(row)
  if (!row.title.trim() || row.title.length > 100 || !row.body.trim() || row.body.length > 5000 || !Number.isSafeInteger(row.version) || row.version < 1) {
    messagingError(500, 'INVALID_MESSAGE_TEMPLATE', 'The automatic message has invalid text or version', 'template')
  }
  timestamp(row.created_at, 'created_at')
  timestamp(row.updated_at, 'updated_at')
  const { schedule_json: _storedSchedule, schedule_enabled_at: _activation, ...template } = row
  return { ...template, kind: schedule === null ? 'quick_reply' : 'automatic', schedule: schedule }
}

export function prepareMessageTemplates(organization: string | { sql: string }, page: MessageListQuery, productId?: string, kind?: MessageTemplateKind | 'booking') {
  const org = typeof organization === 'string' ? '?' : organization.sql
  const schedule = kind === 'booking' ? `AND ${BOOKING_SCHEDULE_SQL}` : kind === 'quick_reply' ? 'AND schedule_json IS NULL' : kind === 'automatic' ? 'AND schedule_json IS NOT NULL' : ''
  return {
    statement: {
      query: `SELECT * FROM message_templates WHERE organization_id = ${org} ${schedule}
        ${productId === undefined ? '' : "AND EXISTS (SELECT 1 FROM json_each(schedule_json, '$.product_ids') WHERE value = ?)"}
        ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
      params: [...(typeof organization === 'string' ? [organization] : []), ...(productId ? [productId] : []), page.limit + 1, page.offset],
    },
    read(rows: MessageTemplateRow[]) {
      const { items: templates, pagination } = messageListPage(rows.map(row => messageTemplate(row)), page)
      return { templates, pagination }
    },
  }
}

export async function listMessageTemplates(db: DbClient, access: StayAccess, query: MessageListQuery, productId?: string, kind?: MessageTemplateKind) {
  const plan = prepareMessageTemplates(access.organizationId, query, productId, kind)
  return plan.read(await queryAll<MessageTemplateRow>(db, plan.statement.query, plan.statement.params))
}

export function messageTemplateQuery(organization: string | { sql: string }, templateId: string) {
  return {
    query: `SELECT * FROM message_templates WHERE organization_id = ${typeof organization === 'string' ? '?' : organization.sql} AND id = ?`,
    params: [...(typeof organization === 'string' ? [organization] : []), templateId],
  }
}

export function requireMessageTemplate(row: MessageTemplateRow | null | undefined): MessageTemplateRow {
  if (!row) messageTemplateNotFound()
  return row
}

export async function getMessageTemplate(db: DbClient, organizationId: string, templateId: string): Promise<MessageTemplateRow> {
  const statement = messageTemplateQuery(organizationId, templateId)
  return requireMessageTemplate(await queryFirst<MessageTemplateRow>(db, statement.query, statement.params))
}

/**
 * What an automatic message can name: every product with booking settings — a
 * home, an experience, a consultation or a restaurant's tables. A home carries
 * its timezone; a session's is its own.
 */
export type MessageOfferingRow = { kind: 'stay' | 'experience' | 'service' | 'table'; id: string; name: string; timezone: string | null }
export function messageOfferingsQuery(organization: string | { sql: string }) {
  return { query: `SELECT p.kind, p.id, COALESCE(home.internal_name, p.name) AS name, l.timezone FROM product_booking_configs c
      JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
      LEFT JOIN product_stay_configs home ON home.organization_id = c.organization_id AND home.product_id = c.product_id
      LEFT JOIN business_locations l ON l.organization_id = home.organization_id AND l.id = home.location_id WHERE c.organization_id = ${typeof organization === 'string' ? '?' : organization.sql}
    ORDER BY name, p.id`, params: typeof organization === 'string' ? [organization] : [] }
}

/** How many homes, experiences or tables a message can be for. */
export const messageOfferingCountQuery = (organization: string): BatchQuery => ({ query: `SELECT count(*) AS count FROM product_booking_configs WHERE organization_id = ${organization}`, params: [] })

export function readMessageOfferings(offerings: MessageOfferingRow[]) {
  for (const offering of offerings) {
    if (!offering.name?.trim()) messagingError(500, 'INVALID_MESSAGE_OFFERING', `Offering ${offering.id} has no name`, 'offerings')
    if (!['stay', 'experience', 'service', 'table'].includes(offering.kind)) messagingError(500, 'INVALID_MESSAGE_OFFERING', `Offering ${offering.id} is a ${offering.kind}, which takes no bookings`, 'offerings')
  }
  return { offerings }
}

/** The whole-day offsets this workspace's messages hold at the booking's own time, past the hours an editor offers. */
export const storedMessageDaysQuery = (organization: string): BatchQuery => ({ query: `SELECT DISTINCT json_extract(schedule_json, '$.offset_days') AS days FROM message_templates
    WHERE organization_id = ${organization} AND json_extract(schedule_json, '$.local_time') IS NULL AND abs(json_extract(schedule_json, '$.offset_days')) * 24 > ?`, params: [SCHEDULE_LIMITS.hours] })

async function validateSocialReplyLinks(env: CloudflareEnv, db: DbClient, organizationId: string, messages: { field: string; body: string }[]) {
  const links = messages.flatMap(({ field, body }) => [...body.matchAll(/(?:https?:\/\/|\/\/)[^\s<>{}"“”]+|(?<![\p{L}\p{N}@._-])(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}(?::\d+)?(?:\/[^\s<>{}"“”]*)?/giu)]
    .map(([link]) => ({ field, link: link.replace(/^(?!https?:\/\/)(?:\/\/)?/i, 'https://') })))
  if (!links.length) return
  const domains = await queryAll<{ domain: string; live: number; theme_id: string | null; vertical: string | null }>(db, `
    SELECT d.domain, d.status = 'active' AND ${publicTenantVisibilitySql('o', false)} AS live, o.theme_id, o.vertical
    FROM organization_domains d JOIN organization o ON o.id = d.organization_id WHERE o.id = ?`, [organizationId])
  for (const { field, link } of links) {
    const trimmed = link.replace(/(?:(?![/%&#])[\p{Pe}\p{Pf}\p{Po}])+$/u, '')
    const target = URL.parse(trimmed)
    const site = target && domains.find(domain => domain.domain === target.hostname.replace(/\.$/, ''))
    if (!target || !site) continue
    const paths = new Set([URL.parse(link)?.pathname ?? target.pathname, target.pathname])
    let resolved = false
    for (const path of paths) {
      let pagePath: string
      try { pagePath = decodeURI(path) } catch (cause) {
        if (!(cause instanceof URIError)) throw cause
        messagingError(422, 'MESSAGE_PAGE_NOT_PUBLISHED', `The link to ${path} has an invalid URL path`, field)
      }
      if (site.live && await resolvePublicPageIdentity(env, db, { organizationId, pagePath, requestedLocale: null, themeId: site.theme_id, vertical: site.vertical })) {
        resolved = true
        break
      }
    }
    if (!resolved) messagingError(422, 'MESSAGE_PAGE_NOT_PUBLISHED', `Publish ${decodeURI(target.pathname)} on your website before linking to it`, field)
  }
}

/** A full write names the message's text and its schedule. */
export async function saveMessageTemplate(db: DbClient, env: CloudflareEnv & GuestInboxPublicationEnv, access: StayAccess, templateId: string | null, value: unknown, now = new Date().toISOString(), locale = 'en'): Promise<MessageTemplate> {
  manager(access)
  const current = templateId === null ? null : await getMessageTemplate(db, access.organizationId, templateId)
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['title', 'body', 'schedule', 'version'].includes(key))) {
    messagingError(422, 'INVALID_MESSAGING_FIELD', 'Provide title, body, schedule and the current version when editing an automatic message', 'template')
  }
  const input = value as Record<string, unknown>
  const title = messageText(input.title, 'title', 100), body = messageText(input.body, 'body', 5000)
  const variables = guestMessageVariables(body)
  const previous = current ? templateSchedule(current) : null
  const held = previous && !isSocialReplySchedule(previous) ? previous : null
  const supplied = input.schedule
  const scheduleInput = supplied && typeof supplied === 'object' && !Array.isArray(supplied) && 'trigger' in supplied
    && supplied.trigger !== 'comment' && supplied.trigger !== 'first_message'
    ? { ...(!Object.hasOwn(supplied, 'channels') && held?.channels ? { channels: held.channels } : {}),
        ...((supplied as Record<string, unknown>).trigger === 'check_in' && !Object.hasOwn(supplied, 'send_if_booked_late') && held?.send_if_booked_late ? { send_if_booked_late: true } : {}), ...supplied }
    : supplied
  const parsed = scheduleInput === null ? null : parseGuestMessageSchedule(scheduleInput)
  const social = parsed && isSocialReplySchedule(parsed) ? parsed : null
  const schedule = parsed && !isSocialReplySchedule(parsed) ? parsed : null
  if (social) {
    const names: readonly GuestMessageVariable[] = GUEST_MESSAGE_VARIABLE_GROUPS.guest
    const messages = [{ field: 'body', body }, ...(social.trigger === 'comment' && social.public_reply ? [{ field: 'schedule.public_reply', body: social.public_reply }] : [])]
    for (const message of messages) {
      const details = guestMessageVariables(message.body)
      if (details.some(variable => !names.includes(variable))) {
        messagingError(422, 'MESSAGE_VARIABLE_UNAVAILABLE', 'Instagram and Facebook replies can use the person’s name. Remove booking details from this reply.', message.field)
      }
      if (details.length) renderSocialReply(message.body, null)
    }
    if (social.provider === 'instagram' && new TextEncoder().encode(body).length > INSTAGRAM_MESSAGE_BYTES) {
      messagingError(422, 'INVALID_MESSAGING_FIELD', `Instagram sends a message of up to ${INSTAGRAM_MESSAGE_BYTES} bytes; shorten the message`, 'body')
    }
    await validateSocialReplyLinks(env, db, access.organizationId, messages)
  }
  if (parsed && title.trim() === CHECK_IN_MESSAGE_TITLE) messagingError(422, 'MESSAGE_TITLE_RESERVED', `“${CHECK_IN_MESSAGE_TITLE}” is the built-in message every stay is sent; choose another name`, 'title')
  if (current === null ? 'version' in input : expectedTemplateVersion(input.version) !== current.version) {
    messagingError(current === null ? 422 : 409, current === null ? 'INVALID_MESSAGING_FIELD' : 'MESSAGE_TEMPLATE_VERSION_CONFLICT', current === null ? 'A new automatic message has no version' : 'This automatic message changed; reload it before editing', 'version')
  }
  // Every named offering is bookable in this workspace (messageOfferingsQuery):
  // a product with booking settings. The write repeats the check.
  const stayScope = schedule?.send_if_booked_late ? " AND c.unit = 'nights'" : ''
  const offerings = social ? 'EXISTS (SELECT 1 FROM organization_integrations WHERE organization_id = ? AND provider = ? AND target_id = ?)'
    : schedule ? `? = (SELECT count(*) FROM json_each(?) named WHERE EXISTS (SELECT 1 FROM product_booking_configs c WHERE c.organization_id = ? AND c.product_id = named.value${stayScope}))` : '1'
  const offeringGuard = social ? [access.organizationId, social.provider, social.target_id]
    : schedule ? [schedule.product_ids.length, JSON.stringify(schedule.product_ids), access.organizationId] : []
  const [bookable, homes] = schedule ? await executeBatch(db, [{ query: `SELECT 1 WHERE ${offerings}`, params: offeringGuard }, messageHomesQuery(access.organizationId, schedule.product_ids)], { operation: 'Read message offerings' }) : []
  if (social && !(await queryFirst(db, `SELECT 1 WHERE ${offerings}`, offeringGuard))) {
    messagingError(404, 'SOCIAL_ACCOUNT_NOT_CONNECTED', 'Choose an Instagram account or Facebook Page connected to this workspace', 'schedule.target_id')
  }
  if (schedule && !bookable!.results.length) {
    messagingError(404, 'MESSAGE_OFFERING_NOT_FOUND', schedule.send_if_booked_late
      ? 'Late-booking delivery requires homes that can be booked in this workspace'
      : 'Every scheduled home, experience, consultation or table must be bookable in this workspace', 'schedule.product_ids')
  }
  if (homes) requireHomeVariables(variables, homes.results as MessageHomeRow[], locale)
  const sameSocialReply = social !== null && JSON.stringify(social) === JSON.stringify(previous)
  const sameReceivedScope = sameSocialReply || schedule?.trigger === 'booking_received' && previous?.trigger === 'booking_received'
    && [...schedule.product_ids].sort().join('\n') === [...previous.product_ids].sort().join('\n')
    && JSON.stringify(schedule.channels) === JSON.stringify(previous.channels)
  const enabledAt = parsed === null ? null : sameReceivedScope && current !== null ? current.schedule_enabled_at : now
  const storedSchedule = parsed === null ? null : JSON.stringify(parsed)
  const id = current === null ? crypto.randomUUID() : current.id
  const write = current === null ? {
    query: `INSERT INTO message_templates (id, organization_id, title, body, schedule_json, schedule_enabled_at, version, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, 1, ?, ? WHERE ${offerings} RETURNING *`,
    params: [id, access.organizationId, title, body, storedSchedule, enabledAt, now, now, ...offeringGuard],
  } : {
    query: `UPDATE message_templates SET title = ?, body = ?, schedule_json = ?, schedule_enabled_at = ?, version = version + 1, updated_at = ?
      WHERE organization_id = ? AND id = ? AND version = ? AND ${offerings} RETURNING *`,
    params: [title, body, storedSchedule, enabledAt, now, access.organizationId, id, current.version, ...offeringGuard],
  }
  const results = await executeBatch(db, [write, organizationEventQuery({ organizationId: access.organizationId, actorId: access.actorId,
    eventType: current === null ? 'message_template.created' : 'message_template.updated', entityType: 'message_template', entityId: id, onlyIfPreviousChangedOneRow: true }), ...(schedule === null ? [{
    query: `UPDATE scheduled_guest_messages SET status = 'cancelled', error_code = 'cancelled_by_manager', reason = NULL, updated_at = ?
      WHERE organization_id = ? AND template_id = ? AND status = 'pending'
      AND EXISTS (SELECT 1 FROM message_templates WHERE id = ? AND version = ? AND NOT (${BOOKING_SCHEDULE_SQL}))`,
    params: [now, access.organizationId, id, id, current === null ? 1 : current.version + 1],
  }] : [])], { operation: 'Save message template' })
  if (results[0]?.meta.changes !== 1) messagingError(409, 'MESSAGE_TEMPLATE_WRITE_CONFLICT', 'This automatic message or one of its offerings changed before saving; reload before editing', 'template')
  const saved = results[0]?.results[0] as MessageTemplateRow | undefined
  if (!saved || saved.id !== id || saved.organization_id !== access.organizationId || saved.version !== (current === null ? 1 : current.version + 1)) {
    messagingError(500, 'MESSAGE_TEMPLATE_READBACK_FAILED', 'The automatic message was saved but its value was not returned; reload before saving again', 'template')
  }
  if (social && !held) return messageTemplate(saved)
  if (schedule !== null) await planTemplateMessages(db, saved, now)
  await planUnreachableStays(db, access.organizationId, now)
  const messages = await queryAllPages<ScheduledGuestMessageRow>(db, `${SCHEDULED_MESSAGE_VIEW_SQL} WHERE m.organization_id = ? AND m.template_id = ? ORDER BY m.id`, [access.organizationId, saved.id])
  try {
    for (const message of messages) await publishScheduledGuestMessageChange(db, env, message)
  } catch (cause) {
    throw new HTTPError({ statusCode: 503, message: 'The automatic message was saved, but open apps could not be updated. Reload before editing it again.',
      data: { code: 'DASHBOARD_PUBLICATION_FAILED', field: 'realtime', committed: true, template_id: saved.id, version: saved.version }, cause })
  }
  return messageTemplate(saved)
}

export async function deleteMessageTemplate(db: DbClient, env: GuestInboxPublicationEnv, access: StayAccess, templateId: string, suppliedVersion: unknown, now = new Date().toISOString()): Promise<void> {
  manager(access)
  const current = await getMessageTemplate(db, access.organizationId, templateId)
  messageTemplate(current)
  const version = expectedTemplateVersion(suppliedVersion)
  if (version !== current.version) messagingError(409, 'MESSAGE_TEMPLATE_VERSION_CONFLICT', 'This automatic message changed; reload it before deleting', 'version')
  const results = await executeBatch(db, [{
    query: `UPDATE scheduled_guest_messages SET status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END,
      error_code = CASE WHEN status = 'pending' THEN 'template_deleted' ELSE error_code END,
      reason = CASE WHEN status = 'pending' THEN NULL ELSE reason END,
      template_id = NULL, updated_at = ? WHERE organization_id = ? AND template_id = ?
      AND EXISTS (SELECT 1 FROM message_templates WHERE id = ? AND organization_id = ? AND version = ?) RETURNING id`,
    params: [now, access.organizationId, templateId, templateId, access.organizationId, current.version],
  }, {
    query: `DELETE FROM message_templates WHERE organization_id = ? AND id = ? AND version = ?`, params: [access.organizationId, templateId, current.version],
  }, organizationEventQuery({ organizationId: access.organizationId, actorId: access.actorId, eventType: 'message_template.deleted', entityType: 'message_template', entityId: templateId, onlyIfPreviousChangedOneRow: true })], { operation: 'Delete message template' })
  if (results[1]?.meta.changes !== 1) messagingError(409, 'MESSAGE_TEMPLATE_VERSION_CONFLICT', 'This automatic message changed; reload it before deleting', 'version')
  await planUnreachableStays(db, access.organizationId, now)
  const ids = (results[0]?.results as Array<Pick<ScheduledGuestMessageRow, 'id'>>).map(({ id }) => id)
  try {
    const messages = ids.length ? await queryAll<ScheduledGuestMessageRow>(db, `${SCHEDULED_MESSAGE_VIEW_SQL} WHERE m.organization_id = ? AND m.id IN (SELECT value FROM json_each(?))`, [access.organizationId, d1JsonStringSet(ids)]) : []
    if (messages.length !== ids.length) messagingError(500, 'SCHEDULED_MESSAGE_NOT_FOUND', 'The saved scheduled message could not be read', 'scheduled_message_id')
    for (const message of messages) await publishScheduledGuestMessageChange(db, env, message)
  } catch (cause) {
    throw new HTTPError({ statusCode: 503, message: 'The automatic message was deleted, but open apps could not be updated. Reload to see its saved status.',
      data: { code: 'DASHBOARD_PUBLICATION_FAILED', field: 'realtime', committed: true, template_id: templateId }, cause })
  }
}

/** No provider ID, location guess, or historical guest contact substitutes for a home. */
export async function guestThreadMessagingContext(db: DbClient, principal: MemberAccessPrincipal, conversationId: string) {
  // A guest's conversation or a class date's; the team's own has no guest to answer.
  const conversation = await assertConversationAccess(db, principal, conversationId, true)
  const access = await stayAccessFor(principal)
  const [stay, channel] = await Promise.all([
    queryFirst<{ id: string; product_id: string }>(db, 'SELECT b.id, b.product_id FROM conversations c JOIN bookings b ON b.organization_id = c.organization_id AND b.id = c.booking_id WHERE c.organization_id = ? AND c.id = ? AND b.product_session_id IS NULL', [principal.organizationId, conversationId]),
    queryFirst<{ product_id: string }>(db, 'SELECT product_id FROM channel_threads WHERE organization_id = ? AND conversation_id = ?', [principal.organizationId, conversationId]),
  ])
  if (stay && channel && stay.product_id !== channel.product_id) messagingError(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The stay and provider conversation name different homes', 'productId')
  const productId = stay ? stay.product_id : channel ? channel.product_id : null
  return { conversation_id: conversationId, home: productId === null ? null : await readStayHome(db, access, productId), stay: stay ? await getStay(db, access, stay.id) : null,
    record: conversation.kind === 'session' ? await sessionRecord(db, conversation) : await conversationRecord(db, principal.organizationId, conversationId) }
}

/** A class or experience date, as its guests would read it: whether it is held, what and where, how many are booked, and its start and end. */
async function sessionRecord(db: DbClient, conversation: Pick<ConversationRow, 'organization_id' | 'product_session_id'>) {
  const session = await queryFirst<{ id: string; status: string; name: string; location: string | null; address: string | null; phone: string | null; timezone: string; starts_at: string; ends_at: string; party_size: number }>(db, `
    SELECT s.id, s.status, p.name, l.title AS location, l.address, l.phone, s.timezone, s.starts_at, s.ends_at,
      (SELECT COALESCE(SUM(b.party_size), 0) FROM bookings b WHERE b.organization_id = s.organization_id AND b.product_session_id = s.id AND b.status = 'confirmed') AS party_size
    FROM product_sessions s JOIN products p ON p.organization_id = s.organization_id AND p.id = s.product_id
    LEFT JOIN business_locations l ON l.organization_id = s.organization_id AND l.id = s.location_id
    WHERE s.organization_id = ? AND s.id = ?`, [conversation.organization_id, conversation.product_session_id])
  if (!session) messagingError(500, 'INVALID_SESSION_CONVERSATION', 'The class or experience date of this conversation is missing', 'product_session_id')
  const window = bookedRecordWindow(session)
  const local = (at: { date: string; instant: string | null }) => at.instant === null ? at.date : (({ date, time }) => `${date} ${time}`)(localNow(session.timezone, new Date(at.instant)))
  return { unit: 'slot' as const, status: session.status, name: session.name, location: session.location, address: session.address ? formatPostalAddress(parsePostalAddress(session.address)) : null,
    phone: session.phone, party_size: session.party_size, timezone: session.timezone, starts: local(window.start), ends: local(window.end) }
}

/**
 * The stay or booking (a table, class or consultation) a conversation is about, as its guest
 * would read it: what and where, for how many, and its start and end on its
 * own clock. Null for a conversation with no booked record (an inquiry).
 */
async function conversationRecord(db: DbClient, organizationId: string, conversationId: string) {
  const record = await queryFirst<BookedRecord & { location: string | null; address: string | null; phone: string | null }>(db, `
    SELECT br.*, l.title AS location, l.address, l.phone FROM ${BOOKING_RECORDS_SQL} br
      LEFT JOIN business_locations l ON l.organization_id = br.organization_id AND l.id = br.location_id
     WHERE br.organization_id = ? AND br.conversation_id = ?`, [organizationId, conversationId])
  if (!record) return null
  const window = bookedRecordWindow(record)
  const local = (at: { date: string; instant: string | null }) => at.instant === null ? at.date : (({ date, time }) => `${date} ${time}`)(localNow(record.timezone, new Date(at.instant)))
  return { unit: record.unit, status: record.status, name: record.product_name, location: record.location, address: record.address ? formatPostalAddress(parsePostalAddress(record.address)) : null,
    phone: record.phone, party_size: record.party_size, timezone: record.timezone, starts: local(window.start), ends: local(window.end) }
}

/**
 * One outbox row. author_user_id NULL is an automatic message about its booking
 * (product, booking, title, version and timezone are set); author_user_id set is
 * a member's own send-later reply in its conversation (they are all null).
 */
export interface ScheduledGuestMessageRow {
  id: string
  organization_id: string
  product_id: string | null
  booking_id: string | null
  conversation_id: string | null
  author_user_id: string | null
  template_id: string | null
  template_title: string | null
  template_version: number | null
  body: string
  due_at: string | null
  timezone: string | null
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled' | 'skipped'
  reason: string | null
  error_code: string | null
  error_field: string | null
  /** 1 when the message's booking is cancelled, read with the message. */
  booking_cancelled: number
  message_id: string | null
  started_at: string | null
  sent_at: string | null
  created_at: string
  updated_at: string
}

// Automatic messages inherit their booking's guest conversation. Replies are
// addressed to a conversation directly, including inquiries without a booking.
export const SCHEDULED_MESSAGE_CONVERSATION_SQL = "COALESCE(m.conversation_id, (SELECT c.id FROM conversations c WHERE c.organization_id = m.organization_id AND c.booking_id = m.booking_id AND c.kind = 'booking'))"
export const SCHEDULED_MESSAGE_VIEW_SQL = `SELECT m.id, m.organization_id, m.product_id, m.booking_id, ${SCHEDULED_MESSAGE_CONVERSATION_SQL} AS conversation_id,
    m.author_user_id, m.template_id, m.template_title, m.template_version, m.body, m.due_at, m.timezone, m.status,
    m.reason, m.error_code, m.error_field, COALESCE(mb.status = 'cancelled', 0) AS booking_cancelled, m.message_id, m.started_at, m.sent_at, m.created_at, m.updated_at
    FROM scheduled_guest_messages m LEFT JOIN bookings mb ON mb.organization_id = m.organization_id AND mb.id = m.booking_id`

export function scheduledGuestMessage(row: ScheduledGuestMessageRow, locale = 'en') {
  if (!row.body.trim()) messagingError(500, 'INVALID_SCHEDULED_MESSAGE', 'The scheduled message has no text', 'body')
  if (row.author_user_id === null && (!row.template_title?.trim() || (row.booking_id === null && row.conversation_id === null) || row.timezone === null)) messagingError(500, 'INVALID_SCHEDULED_MESSAGE', 'The automatic message has no template_title, booking or session, or timezone', 'template_title')
  if (row.author_user_id !== null && row.conversation_id === null) messagingError(500, 'INVALID_SCHEDULED_MESSAGE', 'The scheduled reply has no conversation', 'conversation_id')
  timestamp(row.created_at, 'created_at')
  timestamp(row.updated_at, 'updated_at')
  for (const [field, value] of [['due_at', row.due_at], ['started_at', row.started_at], ['sent_at', row.sent_at]] as const) if (value !== null) timestamp(value, field)
  if (row.due_at === null && row.status !== 'failed' && row.status !== 'skipped') messagingError(500, 'INVALID_SCHEDULED_MESSAGE', 'The scheduled message has no due time', 'due_at')
  if (row.status === 'failed' && (!row.reason?.trim() || !row.error_code?.trim() || !row.error_field?.trim())) messagingError(500, 'INVALID_SCHEDULED_MESSAGE', 'The failed message has incomplete error context', 'error_code')
  if (row.status === 'sent' && (row.sent_at === null || row.message_id === null)) messagingError(500, 'INVALID_SCHEDULED_MESSAGE', 'The sent message has no message or send time', 'message_id')
  const { error_code, booking_cancelled, ...message } = row
  if (row.status === 'cancelled' && isScheduledCancellationCode(error_code)) {
    return { ...message, error_code, reason: platformText(locale, `cms.${scheduledCancellationReason(error_code, booking_cancelled === 1)}`) }
  }
  return { ...message, error_code }
}

/** The outbox, newest first: every automatic message for managers, and each member's own send-later replies. */
export async function listScheduledGuestMessages(db: DbClient, principal: MemberAccessPrincipal, query: MessageListQuery, conversationId: string | null, productId: string | null = null, locale = 'en') {
  const access = await stayAccessFor(principal)
  if (conversationId !== null) await assertConversationAccess(db, principal, conversationId, true)
  const plan = prepareScheduledGuestMessageList(query, conversationId, productId, access)
  return plan.read(await queryAll<ScheduledGuestMessageRow>(db, plan.statement.query, plan.statement.params), locale)
}

/**
 * The outbox under the viewer's membership: every automatic message for a member who manages operations,
 * and each member's own send-later replies. A conversation named is checked by the caller.
 */
export function prepareScheduledGuestMessageList(query: MessageListQuery, conversationId: string | null, productId: string | null, access?: StayAccess) {
  const organization = access ? '?' : BATCH_VIEWER.organization
  const actor = access ? '?' : BATCH_VIEWER.user
  const manages = access ? '? = 1' : roleMatchesSql(BATCH_VIEWER.role, rolesAllowing({ operations: ['update'] }))
  const statement = {
    query: `${SCHEDULED_MESSAGE_VIEW_SQL}
      WHERE m.organization_id = ${organization} AND m.task_id IS NULL AND ((m.author_user_id IS NULL AND ${manages}) OR m.author_user_id = ${actor})
        ${conversationId === null ? '' : `AND ${SCHEDULED_MESSAGE_CONVERSATION_SQL} = ?`} ${productId === null ? '' : 'AND m.product_id = ?'}
      ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`,
    params: [...(access ? [access.organizationId, access.manage ? 1 : 0, access.actorId] : []),
      ...(conversationId === null ? [] : [conversationId]), ...(productId === null ? [] : [productId]), query.limit + 1, query.offset],
  }
  return {
    statement,
    read(rows: ScheduledGuestMessageRow[], locale: string) {
      const page = messageListPage(rows.map(row => scheduledGuestMessage(row, locale)), query)
      return { messages: page.items, pagination: page.pagination }
    },
  }
}

export function prepareScheduledGuestMessages(query: MessageListQuery, conversationId: string | null, productId: string | null) {
  const { statement } = prepareScheduledGuestMessageList(query, conversationId, productId)
  return {
    statement: { query: `SELECT scheduled.*, COALESCE(scheduled.timezone, b.timezone, ps.timezone, l.timezone, o.timezone) AS display_timezone,
      CASE WHEN c.kind = 'booking' AND c.booking_id = b.id AND NOT ${AIRBNB_SUPPORT_CONVERSATION_SQL('c')}
        AND ${conversationMemberSql('c', BATCH_VIEWER.user, 'booking')} AND ${conversationBookingDetailsSql('b', BATCH_VIEWER.member, BATCH_VIEWER.role)}
        THEN b.id END AS readable_booking_id,
      CASE WHEN scheduled.booking_id IS NULL THEN NULL ELSE ${guestMessageBookingJsonSql('b')} END AS booking, sent.body AS sent_body
    FROM (${statement.query}) scheduled
    LEFT JOIN conversations c ON c.organization_id = scheduled.organization_id AND c.id = scheduled.conversation_id
    LEFT JOIN bookings b ON b.organization_id = scheduled.organization_id AND b.id = COALESCE(scheduled.booking_id, c.booking_id)
    LEFT JOIN product_sessions ps ON ps.organization_id = scheduled.organization_id AND ps.id = COALESCE(b.product_session_id, c.product_session_id)
    LEFT JOIN business_locations l ON l.organization_id = scheduled.organization_id AND l.id = COALESCE(b.location_id, ps.location_id, c.location_id)
    LEFT JOIN organization o ON o.id = scheduled.organization_id
    ${guestMessageBookingJoinsSql('b')}
    LEFT JOIN messages sent ON sent.organization_id = scheduled.organization_id AND sent.id = scheduled.message_id
    ORDER BY scheduled.created_at DESC, scheduled.id DESC`, params: statement.params },
    read(result: D1Result) {
      const rows = result.results as unknown as (ScheduledGuestMessageRow & { display_timezone: string | null; booking: string | null; sent_body: string | null; readable_booking_id: string | null })[]
      const page = messageListPage(rows.map(row => {
        if (row.display_timezone === null) messagingError(500, 'INVALID_SCHEDULED_MESSAGE', 'The scheduled message has no time zone', 'timezone')
        const { booking, sent_body, readable_booking_id, ...message } = row
        return { ...scheduledGuestMessage(message), readable_booking_id, display_timezone: row.display_timezone, booking_cancelled: row.booking_cancelled === 1, booking: booking === null ? null : JSON.parse(booking) as GuestMessageBooking, sent_body }
      }), query)
      return { messages: page.items, pagination: page.pagination }
    },
  }
}

/** Cancel one pending outbox message: an automatic one by a manager, a send-later reply by its author only. */
export async function cancelScheduledGuestMessage(db: DbClient, env: GuestInboxPublicationEnv, access: StayAccess, messageId: string, now = new Date().toISOString()) {
  const found = await queryFirst<Pick<ScheduledGuestMessageRow, 'author_user_id'>>(db, 'SELECT author_user_id FROM scheduled_guest_messages WHERE organization_id = ? AND id = ?', [access.organizationId, messageId])
  // Another member's reply is not theirs to see: it is not found, as an absent one is.
  if (!found || (found.author_user_id !== null && found.author_user_id !== access.actorId)) messagingError(404, 'SCHEDULED_MESSAGE_NOT_FOUND', 'This scheduled message does not exist or is not yours', 'scheduled_message_id')
  if (found.author_user_id === null) manager(access)
  const code = found.author_user_id === null ? 'cancelled_by_manager' : 'cancelled_by_author'
  const results = await executeBatch(db, [{ query: `UPDATE scheduled_guest_messages SET status = 'cancelled', error_code = ?, reason = NULL, updated_at = ? WHERE id = ? AND organization_id = ? AND author_user_id IS ? AND status = 'pending'`, params: [code, now, messageId, access.organizationId, found.author_user_id] },
    organizationEventQuery({ organizationId: access.organizationId, actorId: access.actorId, eventType: 'scheduled_message.cancelled', entityType: 'scheduled_guest_message', entityId: messageId, onlyIfPreviousChangedOneRow: true })], { operation: 'Cancel scheduled message' })
  const current = await queryFirst<ScheduledGuestMessageRow>(db, `${SCHEDULED_MESSAGE_VIEW_SQL} WHERE m.organization_id = ? AND m.id = ?`, [access.organizationId, messageId])
  if (!current) messagingError(404, 'SCHEDULED_MESSAGE_NOT_FOUND', 'This scheduled message is not in the workspace', 'scheduled_message_id')
  if (results[0]?.meta.changes !== 1) messagingError(409, 'SCHEDULED_MESSAGE_NOT_PENDING', `The message is ${current.status}; only a pending message can be cancelled`, 'status')
  try {
    await publishScheduledGuestMessageChange(db, env, current)
  } catch (cause) {
    throw new HTTPError({ statusCode: 503, message: 'The scheduled message was cancelled, but open apps could not be updated. Reload to see its saved status.',
      data: { code: 'DASHBOARD_PUBLICATION_FAILED', field: 'realtime', committed: true, scheduled_message_id: current.id }, cause })
  }
  return scheduledGuestMessage(current)
}

/** An automatic reply to what a guest wrote on Instagram or Facebook. */
function socialReplySender(db: DbClient, env: Parameters<typeof sendScheduledGuestReply>[1]['env'], inbound: Pick<MessageRow, 'id' | 'organization_id' | 'conversation_id'> & Partial<MessageRow>) {
  const organizationId = inbound.organization_id, threadId = inbound.conversation_id
  return async (body: string, idempotencyKey: string, replyTo?: string, metaPublicReply?: string) => {
    const { outcome, messageId } = await sendScheduledGuestReply(db, { threadId, organizationId, body, idempotencyKey, env, replyTo, metaInbound: inbound as MessageRow, metaPublicReply })
    // A send Meta refused is stored on the reply with its reason; anything else stored no reply.
    if (!outcome.ok && (outcome.reason !== 'delivery_failed' || messageId === null)) {
      throw new HTTPError({ statusCode: outcome.status, message: 'message' in outcome && outcome.message ? outcome.message : outcome.reason,
        data: { code: 'AUTOMATIC_REPLY_NOT_SENT', field: 'message_id', message_id: inbound.id } })
    }
    if (!outcome.ok && messageId !== null) {
      const { notifyMessageNotDelivered } = await import('~/server/utils/notifications')
      await notifyMessageNotDelivered(env, db, organizationId, { messageId })
    }
    return outcome
  }
}

/** The public comment reply an automatic private reply carries, sent once that private reply has been. */
async function sendSocialPublicReply(send: ReturnType<typeof socialReplySender>, privateReply: MessageRow, commentEntryId: string): Promise<boolean> {
  const publicReply = parseMessagePayload(privateReply).meta_public_reply
  if (typeof publicReply !== 'string') return false
  await send(publicReply, `automatic-reply:${commentEntryId}:public`, commentEntryId)
  return true
}

/** After a person sends a failed automatic reply again: what the original send would have sent after it. */
export async function finishSocialAutomaticReply(db: DbClient, env: Parameters<typeof sendScheduledGuestReply>[1]['env'], sent: MessageRow): Promise<boolean> {
  const prefix = operationDedupeKey({ threadId: sent.conversation_id, idempotencyKey: 'automatic-reply:' })
  if (!sent.dedupe_key.startsWith(prefix) || sent.dedupe_key.endsWith(':public')) return false
  const inbound = await queryFirst<MessageRow>(db, 'SELECT * FROM messages WHERE organization_id = ? AND conversation_id = ? AND id = ?',
    [sent.organization_id, sent.conversation_id, sent.dedupe_key.slice(prefix.length)])
  if (!inbound) throw new Error('The comment this automatic reply answers could not be read')
  return await sendSocialPublicReply(socialReplySender(db, env, inbound), sent, inbound.id)
}

export async function sendSocialAutomaticReply(db: DbClient, env: Parameters<typeof sendScheduledGuestReply>[1]['env'], input: {
  provider: SocialReplyProvider; target_id: string; kind: 'comment' | 'message'; entry: MessageRow; guestName: string | null
}): Promise<void> {
  const { entry } = input
  const organizationId = entry.organization_id, threadId = entry.conversation_id
  const trigger = input.kind === 'comment' ? 'comment' : 'first_message'
  const key = `automatic-reply:${entry.id}`
  const send = socialReplySender(db, env, entry)

  // The private reply keeps the optional public text. A redelivery can finish the second send using the same text and its own delivery receipt.
  const dedupeKey = operationDedupeKey({ threadId, idempotencyKey: key })
  const [recorded, matching] = await executeBatch(db, [{ query: `SELECT m.*, d.status AS delivery_status FROM messages m
    LEFT JOIN guest_thread_deliveries d ON d.message_id = m.id AND d.provider = 'meta' AND d.purpose = 'scheduled_message'
    WHERE m.dedupe_key = ?`, params: [dedupeKey] }, {
    query: `SELECT t.* FROM message_templates t WHERE t.organization_id = ? AND json_extract(t.schedule_json, '$.trigger') = ?
      AND json_extract(t.schedule_json, '$.provider') = ? AND json_extract(t.schedule_json, '$.target_id') = ? AND t.schedule_enabled_at <= ?
      AND NOT EXISTS (SELECT 1 FROM messages WHERE dedupe_key = ?)
      AND (? = 'comment' OR NOT EXISTS (SELECT 1 FROM messages WHERE conversation_id = ? AND sequence < ?))
      ORDER BY t.created_at, t.id`, params: [organizationId, trigger, input.provider, input.target_id, entry.created_at, dedupeKey, trigger, threadId, entry.sequence],
  }], { operation: 'Read automatic reply for a Meta conversation' })
  const privateReply = recorded!.results[0] as (MessageRow & { delivery_status: GuestThreadDeliveryStatus | null }) | undefined
  if (privateReply) {
    if (privateReply.delivery_status === null) throw new Error('The automatic reply has no matching delivery receipt')
    if (!isDeliverySent({ status: privateReply.delivery_status })) {
      // A redelivery completes a failure alert the first delivery did not record.
      if (privateReply.delivery_status === 'failed') {
        const { notifyMessageNotDelivered } = await import('~/server/utils/notifications')
        await notifyMessageNotDelivered(env, db, organizationId, { messageId: privateReply.id })
      }
      return
    }
  }
  let saved: MessageRow | undefined = privateReply
  if (!saved) {
    const template = (matching!.results as MessageTemplateRow[]).map(messageTemplate).find(({ schedule }) => schedule?.trigger === 'first_message'
      || (schedule?.trigger === 'comment' && entry.body !== null && commentHasKeyword(entry.body, schedule.keywords)))
    if (!template) return
    const publicText = template.schedule?.trigger === 'comment' ? template.schedule.public_reply : undefined
    const outcome = await send(renderSocialReply(template.body, input.guestName), key, undefined, publicText ? renderSocialReply(publicText, input.guestName) : undefined)
    if (!outcome.ok) return
    saved = outcome.message
  }
  await sendSocialPublicReply(send, saved, entry.id)
}
