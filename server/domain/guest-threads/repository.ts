import { platformText } from '~/shared/platform-locales'
import type { ProductKind } from '~/shared/product-details'
import { isPlatformMessageAuthor } from '~/shared/messages-contract'
import { HTTPError } from 'nitro'
import { jobAssigneeSql, sessionPrepTaskQueries } from '~/server/domain/tasks'
import { BOOKING_ENDS_SQL, BOOKING_RECORDS_SQL, bookingDay, parseGuestRequest, stayRequestPayBySql, stayRequestRespondBySql } from '~/server/domain/requests'
import {
  MEMBER_REPLY_EVENT, MIRRORED_EVENT, OPENING_EVENT, SUPPORT_CONVERSATION_SQL,
  archiveQuery, seatFlagQuery, isEventMessage, conversationAccessDenied, participantGuard, guestVisibleSql, listUnreadIds, messageHasContentSql, unreadSql, type ConversationGuard, type MessageRow,
} from '~/server/domain/conversations'
import { messagePreview } from './attachments'
import { conversationGuestName } from './inbox'
import { executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import type { GuestThreadSubmissionType, InboxRow, ListGuestThreadsOptions } from './types'
import { calendarDate, clockTime, conversationEventActor, conversationEventText, firstName, initial, listTime, localDateKey, providerInstant, stayWhen } from './presentation'
import { formatCalendarRange } from '~/utils/timezone'
import { productCoverPlacementIdSql } from '~/server/utils/media-asset-manager'
import { pastByRuleSql, pastSql, resolveGuestThreadMailbox, type GuestThreadMailbox } from './mailbox'
import { searchIndexMatch, searchMatchSql } from '~/server/domain/search'

const REPLY_CHANNEL_SQL = "COALESCE((SELECT CASE ct.provider WHEN 'channex' THEN 'airbnb' ELSE ct.provider END FROM channel_threads ct WHERE ct.conversation_id = gt.id AND ct.organization_id = gt.organization_id), CASE WHEN EXISTS (SELECT 1 FROM bookings st WHERE st.id = gt.booking_id AND st.organization_id = gt.organization_id AND st.owner = 'channel') THEN 'airbnb' ELSE 'email' END)"

/**
 * A business response is visible on the web or evidenced by the guest's real
 * delivery, or is the host's own message on Airbnb. Blawby's replies sent
 * through Airbnb are not mirrored back (channel-messages.ts), so a mirrored
 * host message is one typed on Airbnb.
 */
function successfulBusinessReplySql(reply: string): string {
  return `(${reply}.author_kind = 'member' AND ${messageHasContentSql(reply)} AND (
    (${reply}.event_name = '${MEMBER_REPLY_EVENT}' AND (${reply}.channel = 'web' OR EXISTS (
      SELECT 1 FROM guest_thread_deliveries delivery
      WHERE delivery.message_id = ${reply}.id AND delivery.purpose = 'member_reply'
        AND delivery.provider <> 'log_only' AND NULLIF(TRIM(delivery.provider_message_id), '') IS NOT NULL
        AND delivery.status IN ('accepted', 'sent', 'delivered', 'read')
    ))) OR (${reply}.event_name = '${MIRRORED_EVENT}' AND ${reply}.channel = 'airbnb'
      AND NULLIF(TRIM(json_extract(${reply}.payload_json, '$.provider_message_id')), '') IS NOT NULL)
  ))`
}

/**
 * The booking a conversation is about.
 *
 * A conversation carries no time, party size or status of its own, so lists
 * read them from the booking it names. `ends_at` is the end SQL compares (a
 * nights booking's end stored as a day reads as that day's last moment
 * anywhere); `stored_starts_at`/`stored_ends_at` are as stored, read in
 * `timezone`. A conversation with no booking yields NULLs, and the surface
 * says it has no booking rather than printing a fabricated slot.
 */
/** Built when read: requests.ts reaches this module through payments and notifications (the app badge). */
/** A session's conversation is about its session (`ps`) and every booking in it, so it names no booking. */
const operationalRecordSql = () => `
  LEFT JOIN bookings op ON op.id = gt.booking_id AND op.organization_id = gt.organization_id
  LEFT JOIN product_sessions ps ON gt.kind = 'session' AND ps.organization_id = gt.organization_id AND ps.id = gt.product_session_id`
const RECORD_UNIT_SQL = "CASE WHEN ps.id IS NOT NULL THEN 'slot' WHEN op.id IS NULL THEN NULL WHEN op.product_session_id IS NULL THEN 'nights' ELSE 'slot' END"

/** Business inbox labels use the home's private identity; buyer labels keep the location's public title. */
function threadLocationTitleSql(buyerAudience = false): string {
  if (buyerAudience) return 'bl.title'
  return `CASE WHEN (${RECORD_UNIT_SQL}) = 'nights' OR EXISTS (SELECT 1 FROM channel_threads channel WHERE channel.organization_id = gt.organization_id AND channel.conversation_id = gt.id AND channel.product_id IS NOT NULL)
    THEN (SELECT home.internal_name FROM product_stay_configs home WHERE home.organization_id = gt.organization_id AND home.product_id = COALESCE(op.product_id,
      (SELECT channel.product_id FROM channel_threads channel WHERE channel.organization_id = gt.organization_id AND channel.conversation_id = gt.id))) ELSE bl.title END`
}

/**
 * The mailbox filter, `resolveGuestThreadMailbox` said to the database
 * (mailbox.ts `pastSql`) for the viewer `me`. A blocked guest's conversation
 * is in Blocked only, and a list with no mailbox leaves it out. A guest's own
 * inbox has no archive and reads the same quiet rule.
 */
function mailboxWhere(mailbox: GuestThreadMailbox | null, now: string, buyerAudience = false): { sql: string; params: string[] } {
  if (buyerAudience) {
    if (mailbox === null) return { sql: '', params: [] }
    const rule = pastByRuleSql(now)
    return { sql: ` AND ${mailbox === 'current' ? 'NOT ' : ''}${rule.sql}`, params: rule.params }
  }
  if (mailbox === 'blocked') return { sql: ' AND gt.blocked_at IS NOT NULL', params: [] }
  if (mailbox === null) return { sql: ' AND gt.blocked_at IS NULL', params: [] }
  const past = pastSql(now)
  return { sql: ` AND gt.blocked_at IS NULL AND ${mailbox === 'current' ? 'NOT ' : ''}${past.sql}`, params: past.params }
}

/** A stay's conversation: its booking is a home's nights, or it is an Airbnb conversation whose guest has not booked yet (an inquiry). Never NULL, so an Instagram or Facebook conversation, which has no booking, is listed with bookings rather than in neither. */
const STAY_CONVERSATION_SQL = `(gt.kind = 'booking' AND (COALESCE((${RECORD_UNIT_SQL}) = 'nights', 0) OR ((${RECORD_UNIT_SQL}) IS NULL AND EXISTS (SELECT 1 FROM channel_threads stay_channel WHERE stay_channel.conversation_id = gt.id AND stay_channel.provider = 'channex'))))`

/**
 * Every booking is a conversation in the inbox from the moment it is made, a stay's as much as any other, as Airbnb lists every reservation.
 * A checkout's conversation waits on the guest: it is a conversation once payment has created its booking.
 */
const HAS_CONVERSATION_SQL = `(gt.kind = 'team' OR json_extract(gt.payload_json, '$.provenance.creation_kind') IS NOT 'checkout' OR gt.booking_id IS NOT NULL)`
/** The name a session guest's message is from: the booking it came from by email, or the booking whose guest wrote it. */
export const SESSION_AUTHOR_NAME_SQL = (conversation: string, message: string) => `SELECT NULLIF(TRIM(json_extract(bc.payload_json, '$.guest.name')), '')
  FROM bookings sb JOIN conversations bc ON bc.organization_id = sb.organization_id AND bc.booking_id = sb.id AND bc.kind = 'booking'
  WHERE sb.organization_id = ${conversation}.organization_id AND sb.product_session_id = ${conversation}.product_session_id
    AND (sb.id = json_extract(${message}.payload_json, '$.booking_id') OR bc.user_id = ${message}.author_user_id)
  ORDER BY sb.id = json_extract(${message}.payload_json, '$.booking_id') DESC, sb.status = 'confirmed' DESC LIMIT 1`
/** A session's conversation is listed once someone has written in it; until then the session itself is where it is opened. */
const SESSION_WRITTEN_SQL = `(gt.kind <> 'session' OR EXISTS (SELECT 1 FROM messages written WHERE written.conversation_id = gt.id))`

/** A conversation's type as the inbox filters it: a contact, a stay's, or any other booking's. */
function threadTypeWhere(type: GuestThreadSubmissionType): string {
  if (type === 'contact') return " AND gt.kind = 'contact'"
  if (type === 'stay') return ` AND gt.kind = 'booking' AND ${STAY_CONVERSATION_SQL}`
  return ` AND (gt.kind = 'session' OR (gt.kind = 'booking' AND NOT ${STAY_CONVERSATION_SQL}))`
}

/** The list kinds: a guest's conversation, an Airbnb Support case, or the team's own. */
function kindWhere(kind: NonNullable<ListGuestThreadsOptions['kind']>): string {
  if (kind === 'team') return " AND gt.kind = 'team'"
  return ` AND gt.kind IN ('contact', 'booking', 'session') AND ${kind === 'support' ? '' : 'NOT '}${SUPPORT_CONVERSATION_SQL('gt')}`
}

/**
 * The scope every list read shares: whose conversations, which location,
 * which mailbox, which kind, what was searched, joined to the viewer's own
 * participant row `me`. Params run in SQL order: the `me` join, then the WHERE.
 */
function inboxScope(organizationId: string | { sql: string } | null, opts: Omit<ListGuestThreadsOptions, 'userId'> & { userId: string | { sql: string } }, now: string) {
  if (!organizationId && !opts.buyerAudience) throw new Error('Conversation list requires organization scope')
  if (!opts.userId) throw new Error('Conversation list requires the viewer')
  const user = typeof opts.userId === 'string' ? '?' : opts.userId.sql
  const params: Array<string | number> = typeof opts.userId === 'string' ? [opts.userId] : []

  const access = participantGuard('gt', opts.userId, opts.buyerAudience ? 'guest' : 'member')
  let where = access.sql
  params.push(...access.params)
  if (typeof organizationId === 'string') { where += ' AND gt.organization_id = ?'; params.push(organizationId) }
  else if (organizationId) where += ` AND gt.organization_id = ${organizationId.sql}`
  if (opts.conversationIds) {
    where += " AND gt.id IN (SELECT value FROM json_each(?))"
    params.push(d1JsonStringSet(opts.conversationIds))
  }
  if (opts.locationId) { where += ' AND gt.location_id = ?'; params.push(opts.locationId) }
  if (opts.assignedMemberId) { where += ' AND EXISTS (SELECT 1 FROM product_booking_configs config WHERE config.organization_id = gt.organization_id AND config.product_id = op.product_id AND config.assigned_member_id = ?)' ; params.push(opts.assignedMemberId) }
  if (opts.type) where += threadTypeWhere(opts.type)
  if (opts.kind) where += kindWhere(opts.kind)
  if (opts.starredOnly) where += ' AND me.starred_at IS NOT NULL'
  // Search covers Current and Past (#2103): the mailbox narrows only a list nobody is searching. Blocked stays out of search.
  const searchUser = typeof opts.userId === 'string' ? `'${opts.userId.replaceAll("'", "''")}'` : opts.userId.sql
  const search = opts.q ? searchMatchSql(opts.q, hits => {
    const access = participantGuard('thread', { sql: searchUser }, opts.buyerAudience ? 'guest' : 'member').sql
    const found = [
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('conversations', 'thread', 'hit')} AND ${access}${opts.buyerAudience ? ` AND thread.user_id = ${searchUser}` : ''}`,
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN messages entry CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('messages', 'entry', 'hit')} AND thread.id = entry.conversation_id AND ${access}
          ${opts.buyerAudience ? `AND ${guestVisibleSql('entry', `thread.user_id = ${searchUser}`)}` : ''}`,
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN business_locations place CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('business_locations', 'place', 'hit')} AND thread.organization_id = place.organization_id AND thread.location_id = place.id AND ${access}`,
    ]
    if (!opts.buyerAudience) found.push(
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN product_stay_configs home CROSS JOIN bookings booking CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('product_stay_configs', 'home', 'hit')} AND booking.organization_id = home.organization_id AND booking.product_id = home.product_id
          AND thread.organization_id = booking.organization_id AND thread.booking_id = booking.id AND ${access}`,
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN product_stay_configs home CROSS JOIN channel_threads channel CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('product_stay_configs', 'home', 'hit')} AND channel.organization_id = home.organization_id AND channel.product_id = home.product_id
          AND thread.organization_id = channel.organization_id AND thread.id = channel.conversation_id AND ${access}`,
    )
    return found.join(' UNION ALL ')
  }, { sources: opts.buyerAudience ? ['conversations', 'messages', 'business_locations'] : ['conversations', 'messages', 'business_locations', 'product_stay_configs'], organization: organizationId }) : null
  if (search) { where += ' AND gt.rowid = found.id'; params.unshift(...search.params) }
  where += ` AND (${HAS_CONVERSATION_SQL}${opts.buyerAudience ? ' OR gt.user_id IS NOT me.user_id' : ''}) AND ${SESSION_WRITTEN_SQL}`
  // Starred lists every conversation the viewer starred, archived ones too, as search does.
  const mailbox = mailboxWhere(search || opts.starredOnly ? null : opts.mailbox ?? null, now, opts.buyerAudience)
  where += mailbox.sql
  params.push(...mailbox.params)
  const from = `${search ? `(${search.sql}) found CROSS JOIN ` : ''}conversations gt${operationalRecordSql()}
    LEFT JOIN conversation_participants me ON me.conversation_id = gt.id AND me.user_id = ${user}`
  return { from, where, params }
}

type ListRow = {
  id: string
  kind: 'contact' | 'booking' | 'team' | 'session'
  user_id: string | null
  name: string | null
  created_at: string
  last_message_at: string
  reply_channel: 'email' | 'airbnb' | 'instagram' | 'facebook'
  support: number
  organization_name: string
  location_title: string | null
  time_zone: string
  record_unit: 'slot' | 'nights' | null
  record_starts_at: string | null
  blocked_at: string | null
  viewer_archived_at: string | null
  viewer_muted_at: string | null
  viewer_starred_at: string | null
  record_stored_ends_at: string | null
  record_timezone: string | null
  record_title: string | null
  order_number: number | null
  product_kind: ProductKind | null
  vertical: string | null
  record_image_url: string | null
  latest_message_id: string | null
  unread: number
  latest_author_kind: MessageRow['author_kind'] | null
  latest_author_user_id: string | null
  latest_actor_name: string | null
  latest_event_name: string | null
  latest_body: string | null
  latest_payload_json: string
  latest_provider_inserted_at: string | null
  latest_occurred_at: string | null
  latest_photos: number
  /** A team conversation's members, in seat order, as JSON. */
  team_people: string | null
}

/**
 * The one list of conversations (inbox-parity.md, "The list"), as `InboxRow`s
 * for the business's inbox (guests, Airbnb Support and the team's own), a
 * guest's own inbox, the iOS Messages tab and MCP: the person first, the dates
 * and home, the last message and its time, newest first. A stay nobody has
 * written about is not listed.
 */
export async function listConversations(
  db: DbClient,
  organizationId: string | null,
  opts: ListGuestThreadsOptions,
  now = new Date(),
): Promise<InboxRow[]> {
  const { query, params } = conversationListQuery(organizationId, opts, now)
  return presentConversationList(await queryAll<ListRow>(db, query, params), opts, now)
}

const LIST_ORDER = 'gt.last_message_at DESC, gt.id'

/** The list's first conversation and its booking, by the list's own scope and order: the row a wide screen opens beside the list. */
function firstListedConversationQuery(organizationId: Parameters<typeof conversationListQuery>[0], opts: Parameters<typeof conversationListQuery>[1], now: Date): BatchQuery {
  const scope = inboxScope(organizationId, opts, now.toISOString())
  const unread = unreadSql('gt', opts.userId)
  return { query: `SELECT gt.id, gt.booking_id FROM ${scope.from} WHERE ${scope.where}${opts.unreadOnly ? ` AND ${unread.sql}` : ''} ORDER BY ${LIST_ORDER} LIMIT 1 OFFSET ?`,
    params: [...scope.params, ...(opts.unreadOnly ? unread.params : []), opts.offset ?? 0] }
}

export function conversationListQuery(organizationId: string | { sql: string } | null, opts: Omit<ListGuestThreadsOptions, 'userId'> & { userId: string | { sql: string } }, now: Date): BatchQuery {
  const scope = inboxScope(organizationId, opts, now.toISOString())
  const visible = opts.buyerAudience ? ` AND ${guestVisibleSql('e', 'page.viewer_is_buyer')}` : ''
  const unread = unreadSql('gt', opts.userId)
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 200))
  // Page the eligible conversations before reading previews, artwork and unread state for the retained rows.
  return { query: `
    WITH page AS MATERIALIZED (
      SELECT gt.rowid AS thread_rowid, me.archived_at AS viewer_archived_at, me.muted_at AS viewer_muted_at, me.starred_at AS viewer_starred_at${opts.buyerAudience ? ', gt.user_id = me.user_id AS viewer_is_buyer' : ''}
      FROM ${scope.from}
      JOIN organization o ON o.id = gt.organization_id
      WHERE ${scope.where}${opts.unreadOnly ? ` AND ${unread.sql}` : ''}
      ORDER BY ${LIST_ORDER}
      LIMIT ? OFFSET ?
    ), listed AS (
    SELECT gt.*, page.viewer_archived_at, page.viewer_muted_at, page.viewer_starred_at, ${REPLY_CHANNEL_SQL} AS reply_channel, ${SUPPORT_CONVERSATION_SQL('gt')} AS support,
      o.name AS organization_name, ${threadLocationTitleSql(opts.buyerAudience)} AS location_title, COALESCE(bl.timezone, o.timezone) AS time_zone,
      ${RECORD_UNIT_SQL} AS record_unit, COALESCE(op.starts_at, ps.starts_at) AS record_starts_at, COALESCE(op.ends_at, ps.ends_at) AS record_stored_ends_at,
      COALESCE(op.timezone, ps.timezone) AS record_timezone,
      (SELECT COALESCE(sc.internal_name, p.name) FROM products p LEFT JOIN product_stay_configs sc ON sc.organization_id = p.organization_id AND sc.product_id = p.id
        WHERE p.organization_id = gt.organization_id AND p.id = COALESCE(op.product_id, ps.product_id)) AS record_title,
      -- A buyer's order conversation is about its order, not the branch it ships from.
      (SELECT ord.number FROM orders ord WHERE ord.organization_id = gt.organization_id AND ord.conversation_id = gt.id) AS order_number,
      booked_product.kind AS product_kind, o.vertical,
      -- The listing's cover, as Airbnb's inbox shows it beside each conversation.
      (SELECT CASE ma.kind WHEN 'video' THEN ma.thumbnail_url ELSE ma.public_url END FROM media_placements mp
        JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id
        WHERE mp.id = ${productCoverPlacementIdSql('gt.organization_id', `COALESCE(op.product_id, ps.product_id,
          (SELECT channel.product_id FROM channel_threads channel WHERE channel.organization_id = gt.organization_id AND channel.conversation_id = gt.id))`)}) AS record_image_url,
      (SELECT e.id FROM messages e WHERE e.conversation_id = gt.id${visible} AND ${messageHasContentSql('e')} ORDER BY e.sequence DESC LIMIT 1) AS latest_message_id,
      ${unread.sql} AS unread
    FROM page CROSS JOIN conversations gt ON gt.rowid = page.thread_rowid${operationalRecordSql()}
    JOIN organization o ON o.id = gt.organization_id
    LEFT JOIN business_locations bl ON bl.id = gt.location_id
    LEFT JOIN products booked_product ON booked_product.organization_id = gt.organization_id AND booked_product.id = COALESCE(op.product_id, ps.product_id)
    )
    SELECT listed.*, e.author_kind AS latest_author_kind, e.author_user_id AS latest_author_user_id,
      -- A host message typed on Airbnb names its sender in the provider's meta.
      -- A session's guest is named as they booked; one who replied by email may have no account.
      COALESCE(CASE WHEN listed.kind = 'session' AND e.author_kind = 'guest' THEN (${SESSION_AUTHOR_NAME_SQL('listed', 'e')}) END,
        u.name, CASE WHEN e.event_name = '${MIRRORED_EVENT}' AND json_type(e.payload_json, '$.meta.name') = 'text'
        THEN NULLIF(trim(json_extract(e.payload_json, '$.meta.name')), '') END) AS latest_actor_name,
      e.event_name AS latest_event_name, e.body AS latest_body, e.payload_json AS latest_payload_json,
      json_extract(e.payload_json, '$.provider_inserted_at') AS latest_provider_inserted_at, e.occurred_at AS latest_occurred_at,
      (SELECT COUNT(*) FROM media_placements mp WHERE mp.owner_type = 'message' AND mp.owner_id = e.id AND mp.slot = 'attachments' AND mp.status = 'active') AS latest_photos,
      CASE WHEN listed.kind = 'team' THEN (SELECT json_group_array(json_object('user_id', person.user_id, 'name', person.name))
        FROM (SELECT p.user_id, pu.name FROM conversation_participants p
          JOIN member m ON m.organizationId = p.organization_id AND m.userId = p.user_id
          JOIN user pu ON pu.id = p.user_id
          WHERE p.role = 'member' AND p.conversation_id = listed.id ORDER BY p.created_at, p.user_id) person) END AS team_people
    FROM listed
    LEFT JOIN messages e ON e.id = listed.latest_message_id
    LEFT JOIN user u ON u.id = e.author_user_id
    ORDER BY listed.last_message_at DESC, listed.id
  `, params: [...scope.params, ...(opts.unreadOnly ? unread.params : []), limit, opts.offset ?? 0, ...unread.params] }
}

function presentConversationList(rows: ListRow[], opts: ListGuestThreadsOptions, now: Date): InboxRow[] {
  const locale = opts.locale ?? 'en'
  return rows.map(row => {
    if (row.latest_message_id && (row.latest_author_kind === null || row.latest_occurred_at === null)) throw new Error(`The latest message of conversation ${row.id} could not be read`)
    const message: LatestMessage | undefined = row.latest_author_kind !== null && row.latest_occurred_at !== null ? {
      authorKind: row.latest_author_kind, actorUserId: row.latest_author_user_id, actorName: row.latest_actor_name, eventName: row.latest_event_name,
      text: row.latest_body,
      photos: row.latest_photos,
      sentAt: row.latest_provider_inserted_at ? providerInstant(row.latest_provider_inserted_at) : row.latest_occurred_at,
    } : undefined
    const canRestore = (opts.mailbox === 'past' || opts.starredOnly) && !opts.q && !opts.buyerAudience && row.viewer_archived_at !== null && resolveGuestThreadMailbox(
      { blocked_at: row.blocked_at, archived_at: row.viewer_archived_at },
      row.record_stored_ends_at ? { ends_at: row.record_stored_ends_at } : null,
      now.toISOString(), { lastMessageAt: row.last_message_at },
    ).canUnarchive
    // The viewer's own Mute and Star, read by members; a guest's seat has neither.
    const seat = opts.buyerAudience ? {} : { muted_at: row.viewer_muted_at, starred_at: row.viewer_starred_at }
    const request = row.kind === 'team' || row.kind === 'session' ? null : parseGuestRequest(row)
    const support = row.support === 1
    const guestName = request ? conversationGuestName(request, support, row.reply_channel === 'airbnb') : platformText(locale, 'cms_metadata.messages.guests')
    if (message && isEventMessage({ author_kind: message.authorKind, event_name: message.eventName })) {
      const mine = message.actorUserId === opts.userId
      const actor = conversationEventActor({ author_kind: message.authorKind, author_user_id: message.actorUserId, event_name: message.eventName }, { userId: opts.userId, primaryGuestId: row.user_id, buyer: Boolean(opts.buyerAudience), name: message.actorName, guestName, organizationName: row.organization_name, locale })
      message.text = conversationEventText({ id: row.latest_message_id!, event_name: message.eventName, body: row.latest_body, payload_json: row.latest_payload_json }, actor, guestName, Boolean(opts.buyerAudience), row.reply_channel === 'airbnb', locale, row.product_kind, row.vertical, row.order_number, mine ? undefined : { userId: opts.userId, booker: Boolean(opts.buyerAudience) && row.user_id === opts.userId })
    }
    const when = row.record_unit === 'nights' && row.record_starts_at && row.record_stored_ends_at && row.record_timezone
      ? stayWhen(bookingDay(row.record_starts_at, row.record_timezone), bookingDay(row.record_stored_ends_at, row.record_timezone), now, row.time_zone, locale)
      : row.record_starts_at ? `${calendarDate(localDateKey(row.record_starts_at, row.time_zone), locale)}, ${clockTime(row.record_starts_at, row.time_zone, locale)}` : null
    const time = listTime(message ? message.sentAt : row.created_at, row.time_zone, now, locale)
    if (row.kind === 'team') {
      if (row.team_people === null) throw new Error(`The members of team conversation ${row.id} could not be read`)
      const others = (JSON.parse(row.team_people) as { user_id: string; name: string }[]).filter(person => person.user_id !== opts.userId).map(person => person.name)
      const title = row.name ?? row.record_title ?? (others.length ? new Intl.ListFormat(locale, { type: 'conjunction' }).format(others) : platformText(locale, 'cms.you_08b041'))
      return {
        id: row.id, ...opts.includeSortKey && { last_message_at: row.last_message_at }, kind: 'team', title, avatar_initial: initial(title), image_url: row.record_image_url, channel: 'direct',
        home: row.record_unit === 'nights' ? row.record_title : row.location_title, when,
        preview: message ? messagePreview(message.text, message.photos, locale) : '',
        preview_from: message ? message.actorUserId === opts.userId ? platformText(locale, 'cms.you_08b041') : message.actorName ? firstName(message.actorName) : 'Blawby' : null,
        time, unread: row.unread === 1, ...seat, ...(canRestore && { can_restore: true }),
      } satisfies InboxRow
    }
    if (row.kind === 'session') {
      // A class or experience date is headed by itself, for its hosts and its guests alike.
      const title = row.record_title ?? row.organization_name
      const from = !message ? null
        : message.actorUserId === opts.userId ? platformText(locale, 'cms.you_08b041')
          : message.authorKind === 'guest' ? message.actorName ? firstName(message.actorName) : platformText(locale, 'cms.guest')
            : opts.buyerAudience ? row.organization_name
              : message.authorKind === 'member' && message.actorName ? firstName(message.actorName) : 'Blawby'
      return {
        id: row.id, ...opts.includeSortKey && { last_message_at: row.last_message_at }, kind: 'guest', title, avatar_initial: initial(title), image_url: row.record_image_url,
        channel: 'direct', home: title, when, preview: message ? messagePreview(message.text, message.photos, locale) : '', preview_from: from, time, unread: row.unread === 1, ...seat, ...(canRestore && { can_restore: true }),
      } satisfies InboxRow
    }
    const shownName = opts.buyerAudience ? row.organization_name : guestName
    const traveler = opts.buyerAudience && row.user_id !== opts.userId
    const inquiry = request?.kind === 'booking' ? request.payload.inquiry : undefined
    return {
      id: row.id,
      ...opts.includeSortKey && { last_message_at: row.last_message_at },
      kind: support ? 'support' : 'guest',
      title: shownName,
      avatar_initial: initial(shownName),
      image_url: support ? null : row.record_image_url,
      channel: row.reply_channel === 'email' ? 'direct' : row.reply_channel,
      home: row.order_number === null ? row.location_title : platformText(locale, 'cms.order_value_1', { value_1: row.order_number }),
      when: support || traveler ? null : when ?? (inquiry ? formatCalendarRange(inquiry.check_in_date, inquiry.check_out_date, locale) : null),
      preview: message ? messagePreview(message.text, message.photos, locale) : '',
      preview_from: message ? previewFrom(message, { guestName: row.reply_channel === 'airbnb' ? guestName : firstName(guestName), viewerId: opts.userId, primaryGuestId: row.user_id, buyer: Boolean(opts.buyerAudience), business: row.organization_name, locale }) : null,
      time,
      unread: row.unread === 1, ...seat, ...(canRestore && { can_restore: true }),
    } satisfies InboxRow
  })
}

type LatestMessage = { authorKind: MessageRow['author_kind']; actorUserId: string | null; actorName: string | null; eventName: string | null; text: string | null; photos: number; sentAt: string }

/** "You", or the sender's first name, before the preview. */
function previewFrom(message: LatestMessage, context: { guestName: string; viewerId: string; primaryGuestId: string | null; buyer: boolean; business: string; locale: string }): string {
  // The booking's own opening message is the guest's, as the conversation draws it.
  if (message.authorKind === 'guest' || message.eventName === OPENING_EVENT) {
    if (message.actorUserId === context.viewerId || (context.buyer && context.primaryGuestId === context.viewerId && message.actorUserId === null)) return platformText(context.locale, 'cms.you_08b041')
    if (message.actorUserId && message.actorUserId !== context.primaryGuestId && message.actorName) return firstName(message.actorName)
    return context.guestName
  }
  if (isPlatformMessageAuthor(message.authorKind) && message.eventName === MIRRORED_EVENT) return 'Airbnb Support'
  if (context.buyer) return context.business
  if (message.authorKind === 'member' && message.actorUserId === context.viewerId) return platformText(context.locale, 'cms.you_08b041')
  if (message.authorKind === 'member' && message.actorUserId) {
    if (!message.actorName) throw new Error('A team reply has no author name')
    return firstName(message.actorName)
  }
  // Typed on Airbnb by whoever hosts there; older mirrors carry no sender name.
  if (message.authorKind === 'member' && message.eventName === MIRRORED_EVENT) return message.actorName ?? context.business
  return isPlatformMessageAuthor(message.authorKind) ? 'Blawby' : platformText(context.locale, 'cms_metadata.messages.deleted_account')
}

/**
 * Whether the reader's whole Current mailbox holds an unread conversation, for
 * the nav's dot: the list's access scope and the one unread statement, without
 * the page's filters.
 */
function currentUnreadScope(organizationId: string | { sql: string } | null | undefined, userId: string | { sql: string }, now: Date) {
  const scope = inboxScope(organizationId === undefined ? { sql: 'gt.organization_id' } : organizationId, { userId, buyerAudience: organizationId === null, mailbox: 'current' }, now.toISOString())
  const unread = unreadSql('gt', userId)
  return { from: scope.from, where: `${scope.where} AND ${unread.sql}`, params: [...scope.params, ...unread.params] }
}

export function hasUnreadQuery(organizationId: string | { sql: string } | null, userId: string | { sql: string }, now: Date): BatchQuery {
  const scope = currentUnreadScope(organizationId, userId, now)
  return { query: `SELECT EXISTS (SELECT 1 FROM ${scope.from} WHERE ${scope.where}) AS has_unread`, params: scope.params }
}

export function presentHasUnread(result: D1Result | undefined): boolean {
  const row = result?.results[0] as { has_unread: number } | undefined
  if (!row) throw new Error('Unread conversations could not be read')
  return row.has_unread === 1
}

/** The Better Auth member row distinguishes an empty inbox from a workspace the user cannot read. */
function workspaceMembershipQuery(organizationId: string, userId: string): BatchQuery {
  return { query: 'SELECT id FROM member WHERE userId = ? AND organizationId = ?', params: [userId, organizationId] }
}

function requireInboxMembership(result: D1Result | undefined) {
  if (!result?.results[0]) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied', data: { code: 'ORGANIZATION_NOT_FOUND', field: 'organizationId' } })
}

/** Share the precise list and unread scope between a standalone inbox read and a signed screen's membership batch. */
export function prepareInboxRead(organization: string | { sql: string } | null, options: Omit<ListGuestThreadsOptions, 'userId'>, user: string | { sql: string }, now = new Date()) {
  const scope = { ...options, buyerAudience: organization === null }
  return {
    queries: [conversationListQuery(organization, { ...scope, userId: user }, now), hasUnreadQuery(organization, user, now)],
    first: firstListedConversationQuery(organization, { ...scope, userId: user }, now),
    read([list, unread]: D1Result[], userId: string) {
      if (!list) throw new Error('Conversation list could not be read')
      return { threads: presentConversationList(list.results as ListRow[], { ...scope, userId }, now), has_unread: presentHasUnread(unread) }
    },
  }
}

export async function readWorkspaceInbox(db: DbClient, organizationId: string, opts: ListGuestThreadsOptions, now = new Date()) {
  const plan = prepareInboxRead(organizationId, opts, opts.userId, now)
  const [membership, ...rows] = await executeBatch(db, [workspaceMembershipQuery(organizationId, opts.userId), ...plan.queries], { operation: 'Read workspace inbox' })
  requireInboxMembership(membership)
  return plan.read(rows, opts.userId)
}

/** The count contract used by older iOS builds, scoped to the same Current mailbox as the inbox dot. */
export async function readWorkspaceUnreadCounts(db: DbClient, organizationId: string, userId: string) {
  type CountRow = { kind: 'guests' | 'support' | 'team'; count: number }
  const scope = currentUnreadScope(organizationId, userId, new Date())
  const [membership, counts] = await executeBatch(db, [
    workspaceMembershipQuery(organizationId, userId),
    { query: `
      SELECT CASE WHEN gt.kind = 'team' THEN 'team' WHEN ${SUPPORT_CONVERSATION_SQL('gt')} THEN 'support' ELSE 'guests' END AS kind,
             count(*) AS count FROM ${scope.from} WHERE ${scope.where} GROUP BY 1`, params: scope.params },
  ], { operation: 'Read workspace unread counts' })
  requireInboxMembership(membership)
  if (!counts) throw new Error('Workspace unread counts could not be read')
  const unread = { all: 0, guests: 0, support: 0, team: 0 }
  for (const row of counts.results as CountRow[]) {
    unread[row.kind] = row.count
    unread.all += row.count
  }
  return unread
}

export async function readGuestUnreadCount(db: DbClient, userId: string): Promise<number> {
  const scope = currentUnreadScope(null, userId, new Date())
  const row = await queryFirst<{ count: number }>(db, `SELECT count(*) AS count FROM ${scope.from} WHERE ${scope.where}`, scope.params)
  if (!row) throw new Error('Guest unread count could not be read')
  return row.count
}

/** A guest's own inbox: their conversations with every business, and whether its Current mailbox holds an unread one. */
export async function readGuestInbox(db: DbClient, opts: ListGuestThreadsOptions, now = new Date()) {
  const plan = prepareInboxRead(null, opts, opts.userId, now)
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read guest inbox' }), opts.userId)
}

/** The unread count used by notifications and the app's cross-workspace badge. */
export function unreadBadgeQuery(userId: string | { sql: string }, now = new Date()): BatchQuery {
  const guest = currentUnreadScope(null, userId, now)
  const members = currentUnreadScope(undefined, userId, now)
  return { query: `SELECT (SELECT COUNT(*) FROM ${guest.from} WHERE ${guest.where})
      + (SELECT COUNT(*) FROM ${members.from} WHERE ${members.where}) AS count`,
    params: [...guest.params, ...members.params] }
}

function unreadBadgeFrom(result: D1Result | undefined): number {
  const row = result?.results[0] as { count: number } | undefined
  if (!row || !Number.isSafeInteger(row.count) || row.count < 0) throw new Error('Unread conversations for the app badge could not be counted')
  return row.count
}

export async function unreadBadge(db: DbClient, userId: string): Promise<number> {
  const [result] = await executeBatch(db, [unreadBadgeQuery(userId)])
  return unreadBadgeFrom(result)
}

/** The account and every current membership use the same unread scope, with no per-workspace requests. */
export function prepareUnreadMailboxes(now = new Date()) {
  const userId = { sql: 'badge_viewer.user_id' }
  const guest = currentUnreadScope(null, userId, now)
  const workspace = currentUnreadScope(undefined, userId, now)
  // A member's unread conversations are always in a workspace they belong to, so the badge is the guest count plus every row's count.
  return { queries: [{ query: `SELECT (SELECT COUNT(*) FROM ${guest.from} WHERE ${guest.where}) AS count FROM viewer badge_viewer`, params: guest.params }, {
    query: `WITH unread_workspaces AS MATERIALIZED (
        SELECT gt.organization_id, COUNT(*) AS unread_count FROM viewer badge_viewer CROSS JOIN ${workspace.from} WHERE ${workspace.where} GROUP BY gt.organization_id
      ) SELECT mailbox_member.organizationId AS organization_id, COALESCE(unread_workspaces.unread_count, 0) AS unread_count
      FROM member mailbox_member CROSS JOIN viewer badge_viewer LEFT JOIN unread_workspaces ON unread_workspaces.organization_id=mailbox_member.organizationId
      WHERE mailbox_member.userId=${userId.sql} ORDER BY mailbox_member.organizationId`, params: workspace.params,
  }], read([guestRows, organizationRows]: D1Result[]) {
    const guestCount = unreadBadgeFrom(guestRows)
    const organizations = organizationRows!.results as { organization_id: string; unread_count: number }[]
    return { account_has_unread: guestCount > 0,
      organizations: organizations.map(row => ({ organization_id: row.organization_id, has_unread: row.unread_count > 0 })),
      badge_count: organizations.reduce((sum, row) => sum + row.unread_count, guestCount),
    }
  } }
}

/** Which of these conversations the viewer has unread, by the one statement. */
export { listUnreadIds }

// The follow-up belongs to the guest's booking and moves with it; it is its host's, else the owner's.
function bookingFollowUpQueries(conversation: BatchQuery, now: string): BatchQuery[] {
  const dueAt = "strftime('%Y-%m-%dT%H:%M:%fZ', br.ends_at, '+1 day')"
  return [{
    query: `UPDATE tasks SET status = 'cancelled', closed_at = ?, closed_by_user_id = NULL, version = tasks.version + 1, updated_at = ?
      FROM ${BOOKING_RECORDS_SQL} br WHERE br.conversation_id = ${conversation.query} AND br.unit = 'slot' AND br.status <> 'confirmed' AND tasks.status = 'open'
        AND tasks.subject_type = 'booking' AND tasks.subject_id = br.id AND tasks.kind = 'consultation_follow_up' RETURNING id AS changed_task_id`,
    params: [now, now, ...conversation.params ?? []],
  }, {
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, assigned_member_id, starts_at, due_at, timezone, status, dedupe_key, version, created_at, updated_at)
      SELECT ?, br.organization_id, 'consultation_follow_up', 'booking', br.id, br.product_id, br.location_id, ${jobAssigneeSql('br.organization_id', 'br.assigned_member_id')}, ${dueAt}, ${dueAt}, br.timezone, 'open', 'consultation_follow_up:' || br.id, 1, ?, ?
        FROM ${BOOKING_RECORDS_SQL} br
       WHERE br.conversation_id = ${conversation.query} AND br.unit = 'slot' AND br.status = 'confirmed' AND ${dueAt} > ?
      ON CONFLICT (dedupe_key) DO UPDATE SET status = CASE WHEN tasks.status = 'cancelled' THEN 'open' ELSE tasks.status END, closed_at = CASE WHEN tasks.status = 'cancelled' THEN NULL ELSE tasks.closed_at END,
        product_id = excluded.product_id, location_id = excluded.location_id, timezone = excluded.timezone,
        starts_at = excluded.starts_at, due_at = excluded.due_at, assigned_member_id = excluded.assigned_member_id, version = tasks.version + 1, updated_at = excluded.updated_at
        WHERE tasks.status = 'cancelled' OR (tasks.status = 'open' AND (tasks.starts_at IS NOT excluded.starts_at
          OR tasks.assigned_member_id IS NOT excluded.assigned_member_id OR tasks.product_id IS NOT excluded.product_id
          OR tasks.location_id IS NOT excluded.location_id OR tasks.timezone IS NOT excluded.timezone)) RETURNING id AS changed_task_id`,
    params: [crypto.randomUUID(), now, now, ...conversation.params ?? [], now],
  }]
}

/** A successful manual reply can resolve a failed scheduled delivery for the same booking. */
export function resolveScheduledDeliveryFailure(message: BatchQuery, now: string): BatchQuery {
  return {
    query: `UPDATE tasks SET status = 'done', closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ?
      WHERE kind = 'message_delivery' AND status = 'open' AND subject_type = 'scheduled_guest_message' AND subject_id IN (
        SELECT m.id FROM messages reply JOIN conversations c ON c.id = reply.conversation_id AND c.kind = 'booking'
        JOIN scheduled_guest_messages m ON m.booking_id = c.booking_id AND m.organization_id = c.organization_id
        WHERE reply.id = (${message.query}) AND ${successfulBusinessReplySql('reply')} AND reply.occurred_at > m.updated_at)`,
    params: [now, now, ...(message.params ?? [])],
  }
}

/** Booking mutations also reconcile approval, follow-ups, session prep and change requests. */
export function conversationTaskQueries(conversationId: string | BatchQuery, now: string, previousSessionId: string | null = null): BatchQuery[] {
  const conversation = typeof conversationId === 'string' ? { query: '?', params: [conversationId] } : conversationId
  const conversationParams = conversation.params ?? []
  return [{
    // A booking waiting for the business's approval is work until it is approved, declined or cancelled.
    query: `UPDATE tasks SET status = CASE WHEN b.status = 'cancelled' THEN 'cancelled' ELSE 'done' END, closed_at = ?, version = tasks.version + 1, updated_at = ?,
        closed_by_user_id = (SELECT e.author_user_id FROM messages e WHERE e.conversation_id = c.id AND e.event_name IN ('booking.confirm', 'booking.reject', 'booking.cancel') ORDER BY e.sequence DESC LIMIT 1)
      FROM conversations c JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id
      WHERE c.id = ${conversation.query} AND tasks.dedupe_key = 'booking_review:' || b.id AND tasks.status = 'open'
        AND (b.status <> 'pending' OR ${stayRequestPayBySql('c.id')} IS NOT NULL)`,
    params: [now, now, ...conversationParams],
  }, {
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, assigned_member_id, due_at, timezone, status, dedupe_key, version, created_at, updated_at)
      SELECT ?, b.organization_id, 'booking_review', 'booking', b.id, b.product_id, b.location_id,
        CASE WHEN b.product_session_id IS NULL THEN NULL ELSE bc.assigned_member_id END,
        CASE WHEN ${stayRequestRespondBySql('b')} IS NOT NULL THEN b.created_at ELSE b.starts_at END,
        b.timezone, 'open', 'booking_review:' || b.id, 1, ?, ?
        FROM conversations c
        JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id
        JOIN product_booking_configs bc ON bc.organization_id = b.organization_id AND bc.product_id = b.product_id
       WHERE c.id = ${conversation.query} AND c.kind = 'booking' AND b.status = 'pending' AND ${stayRequestPayBySql('c.id')} IS NULL
      ON CONFLICT (dedupe_key) DO NOTHING`,
    params: [crypto.randomUUID(), now, now, ...conversationParams],
  }, ...bookingFollowUpQueries(conversation, now), ...sessionPrepTaskQueries({
    query: `SELECT b.product_session_id FROM conversations c
      JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id WHERE c.id = ${conversation.query} AND c.kind = 'booking'
      UNION SELECT s.id FROM product_sessions s JOIN conversations c ON c.organization_id = s.organization_id WHERE c.id = ${conversation.query} AND s.id = ?`,
    params: [...conversationParams, ...conversationParams, previousSessionId],
  }, now), {
    // A change is answered, or replaced by a newer proposal or a move: its task is done, by whoever answered or replaced it.
    // A change on a cancelled booking has nothing left to answer: its task is cancelled.
    query: `UPDATE tasks SET status = CASE WHEN ${CHANGE_ANSWERED_SQL} THEN 'done' ELSE 'cancelled' END, closed_at = ?, version = tasks.version + 1, updated_at = ?,
        closed_by_user_id = (SELECT answer.author_user_id FROM messages answer WHERE answer.conversation_id = p.conversation_id
          AND (answer.dedupe_key = 'booking-change-decision:' || p.id OR (answer.event_name IN ('booking_change.requested', 'booking_change.moved') AND answer.sequence > p.sequence))
          ORDER BY answer.sequence LIMIT 1)
      FROM messages p
      WHERE tasks.kind = 'booking_change' AND tasks.status = 'open' AND tasks.dedupe_key = 'booking_change:' || p.id
        AND p.conversation_id = ${conversation.query} AND p.event_name = 'booking_change.requested'
        AND (${CHANGE_ANSWERED_SQL} OR EXISTS (SELECT 1 FROM bookings cancelled WHERE cancelled.id = tasks.subject_id AND cancelled.status = 'cancelled'))`,
    params: [now, now, ...conversationParams],
  }, {
    // A change that needs the business: one the guest asked for (now), or a business proposal on a booking
    // (from when it expires unanswered).
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, starts_at, timezone, status, dedupe_key, version, created_at, updated_at)
      SELECT lower(hex(randomblob(16))), r.organization_id, 'booking_change', 'booking', record.id, record.product_id, r.location_id,
          CASE WHEN p.event_name = 'booking_change.requested' AND NOT (${GUEST_CAUSED_SQL('p', 'r')})
            THEN min(strftime('%Y-%m-%dT%H:%M:%fZ', p.occurred_at, '+7 days'), ${BOOKING_ENDS_SQL('record')}) END,
          record.timezone, 'open', 'booking_change:' || p.id, 1, ?, ?
        FROM conversations r
        JOIN bookings record ON record.id = r.booking_id AND record.organization_id = r.organization_id
        JOIN messages p ON p.conversation_id = r.id
       WHERE r.id = ${conversation.query} AND p.event_name = 'booking_change.requested' AND NOT ${CHANGE_ANSWERED_SQL}
           AND record.status <> 'cancelled'
           -- A stay's change proposed by the business waits on the guest's channel, not on the business.
           AND (${GUEST_CAUSED_SQL('p', 'r')} OR record.product_session_id IS NOT NULL)
      ON CONFLICT (dedupe_key) DO NOTHING`,
    params: [now, now, ...conversationParams],
  }]
}

/** Airbnb records who initiated its proposal even when the guest has no account. */
const GUEST_CAUSED_SQL = (message: string, conversation: string) => `(CASE
  WHEN ${message}.channel = 'airbnb' AND ${message}.payload_json ->> '$.source' = 'airbnb'
    THEN ${message}.payload_json ->> '$.initiated_by' IS 'guest'
  ELSE ${message}.author_user_id IS ${conversation}.user_id AND ${conversation}.user_id IS NOT NULL
END)`

/** A change proposal (message `p`) has its answer, or a newer proposal or a move replaced it. */
const CHANGE_ANSWERED_SQL = `(EXISTS (SELECT 1 FROM messages answer WHERE answer.conversation_id = p.conversation_id AND answer.dedupe_key = 'booking-change-decision:' || p.id)
  OR EXISTS (SELECT 1 FROM messages later WHERE later.conversation_id = p.conversation_id AND later.event_name IN ('booking_change.requested', 'booking_change.moved') AND later.sequence > p.sequence))`

/** The conversation's tasks follow its messages, after a message lands outside a batch that already carried them. */
export async function reconcileConversationTasks(db: DbClient, conversationId: string): Promise<void> {
  await executeBatch(db, conversationTaskQueries(conversationId, new Date().toISOString()), { operation: 'Reconcile conversation tasks' })
}

/**
 * A member's own Mute and Star: `muted_at` or `starred_at` true sets it (one already set keeps its time), false clears it. Answers with the seat as
 * saved. Only a member with access to the conversation has one; a guest, or a member of another organization, is refused as not finding it.
 */
export async function setConversationSeat(db: DbClient, input: { organizationId: string; conversationId: string; userId: string; muted_at?: boolean; starred_at?: boolean }): Promise<{ muted_at: string | null; starred_at: string | null }> {
  const flags = (['muted_at', 'starred_at'] as const).filter(key => typeof input[key] === 'boolean')
  if (!flags.length) throw new HTTPError({ statusCode: 422, message: 'Specify muted_at or starred_at', data: { code: 'INVALID_BODY_FIELD', field: 'muted_at' } })
  const now = new Date().toISOString()
  const guard = participantGuard('c', input.userId, 'member')
  const writes = flags.map(key => seatFlagQuery({ ...input, guard, flag: key === 'muted_at' ? 'muted' : 'starred', on: input[key]!, now }))
  const results = await executeBatch(db, [...writes, { query: 'SELECT muted_at, starred_at FROM conversation_participants WHERE conversation_id = ? AND user_id = ?', params: [input.conversationId, input.userId] }],
    { operation: 'Set conversation mute and star' })
  if (results.slice(0, writes.length).some(written => !written?.meta?.changes)) conversationAccessDenied()
  const seat = results.at(-1)!.results[0] as { muted_at: string | null; starred_at: string | null } | undefined
  if (!seat) throw new Error(`The seat of conversation ${input.conversationId} was not saved`)
  return seat
}

/**
 * Archive or unarchive a conversation for one person (D2): it leaves their
 * Current list for Past, and a new message from someone else brings it back.
 * A conversation the quiet rule keeps in Past cannot be brought back by
 * unarchiving, and a blocked one is in Blocked, not in either.
 */
export async function archiveConversation(db: DbClient, input: { organizationId: string; conversationId: string; userId: string; archived: boolean; guard?: ConversationGuard }): Promise<{ archived: boolean }> {
  const now = new Date().toISOString()
  const rule = pastByRuleSql(now)
  const row = await queryFirst<{ blocked_at: string | null; past_by_rule: number }>(db, `
    SELECT gt.blocked_at, ${rule.sql} AS past_by_rule FROM conversations gt${operationalRecordSql()}
     WHERE gt.organization_id = ? AND gt.id = ?`, [...rule.params, input.organizationId, input.conversationId])
  if (!row) throw new HTTPError({ statusCode: 404, message: 'Conversation not found', data: { code: 'THREAD_NOT_FOUND', field: 'conversation_id' } })
  if (row.blocked_at !== null) throw new HTTPError({ statusCode: 409, message: 'A blocked guest’s conversation is in Blocked; unblock it first', data: { code: 'INVALID_TRANSITION', field: 'archived' } })
  if (!input.archived && row.past_by_rule === 1) throw new HTTPError({ statusCode: 409, message: 'This conversation is past because it has been quiet for 30 days', data: { code: 'INVALID_TRANSITION', field: 'archived' } })
  const [written] = await executeBatch(db, [archiveQuery({ ...input, now })], { operation: input.archived ? 'Archive conversation' : 'Unarchive conversation' })
  if (!written?.meta?.changes) conversationAccessDenied()
  return { archived: input.archived }
}
