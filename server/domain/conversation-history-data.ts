import { queryAll, type BatchQuery, type DbClient } from '~/server/db'
import { MEMBER_REPLY_EVENT, SCHEDULED_MESSAGE_EVENT, type ConversationWindow, type MessageRow } from './conversations'
import { groupMessageFiles, groupMessagePhotos, messageFileRowsSql, messagePhotoRowsSql, type MessageFileRow, type MessagePhotoRow } from './guest-threads/attachments'
import type { MediaLinkEnv } from '~/server/utils/private-media'
import { HISTORY_DELIVERY_COLUMNS, HISTORY_DELIVERY_FIELDS, groupMessageDeliveries, type HistoryDelivery } from './guest-threads/deliveries'
import type { ConversationEntry, ConversationMessage, InboxFile } from '~/shared/messages-contract'
import type { GuestThreadEntryAttachmentViewModel } from './guest-threads/types'
import { transcriptDays } from './guest-threads/presentation'
import type { TaskStatus } from './tasks'
import { PLATFORM_MESSAGE_AUTHOR_KINDS_SQL } from '~/shared/messages-contract'

export function groupConversationEntries(entries: Exclude<ConversationEntry, { type: 'day' }>[], timeZone: string, now: Date, locale: string = 'en'): ConversationEntry[] {
  const dates = transcriptDays(timeZone, now, locale)
  const rows: ConversationEntry[] = []
  let day: string | undefined
  let previous: ConversationMessage | undefined
  for (const entry of entries) {
    const instant = new Date(entry.sent_at)
    const date = dates.date(instant)
    // Entries run in the order they arrived; one Airbnb stamped on an earlier day stays under the day above it, so each day heads once.
    if (day === undefined || date.key > day) {
      rows.push({ type: 'day', id: `day:${date.key}`, label: dates.label(instant, date) })
      day = date.key
      previous = undefined
    }
    if (entry.type === 'message') {
      const sameSender = previous?.author === entry.author && previous.author_user_id === entry.author_user_id && previous.side === entry.side
      entry.time = sameSender && previous && !previous.automatic && !entry.automatic ? null : dates.time(instant)
      previous = entry
    } else previous = undefined
    rows.push(entry)
  }
  return rows
}

export function conversationMessage(input: {
  id: string; sequence: number; authorUserId: string | null; authorKind: ConversationMessage['author_kind']; side: ConversationMessage['side']; author: string;
  automatic: boolean; sentAt: string; body: string | null; attachments: GuestThreadEntryAttachmentViewModel[]; files?: InboxFile[];
  deliveries?: HistoryDelivery[]; unshownFiles?: number;
}): ConversationMessage {
  return {
    type: 'message', id: input.id, sequence: input.sequence, author_user_id: input.authorUserId, author_kind: input.authorKind,
    side: input.side, author: input.author, automatic: input.automatic, job: false,
    sent_at: input.sentAt, time: null, body: input.body, unshown_files: input.unshownFiles ?? 0,
    photos: input.attachments.map(({ id, url, thumbnailUrl, width, height }) => ({ id, url, thumbnail_url: thumbnailUrl, width, height })),
    files: input.files ?? [],
    deliveries: input.deliveries?.map(({ id, channel, status, error, updated_at }) => ({ id, channel, status, error, updated_at })) ?? [],
    receipt: null, retryable: false,
  }
}

export type HistoryRow = Pick<MessageRow, 'id' | 'organization_id' | 'conversation_id' | 'sequence' | 'author_user_id' | 'author_kind' | 'event_name' | 'occurred_at' | 'body' | 'payload_json'> & {
  author_name: string | null
  photo_rows: string
  file_rows: string | null
  delivery_rows: string | null
  assigned_user_id?: string | null
  job_status?: TaskStatus | null
  job_confirmation?: 'confirmed' | 'not_confirmed' | null
}

const receiptFields = HISTORY_DELIVERY_FIELDS.map(field => `'${field}', d.${field}`).join(', ')

/** The display window uses the conversation sequence index and fetches one extra row for the cursor. */
export function conversationHistorySql(
  window: ConversationWindow,
  scope: BatchQuery,
  authorized = false,
): BatchQuery {
  const visibleAuthors = authorized ? "AND (m.viewer_role = 'member' OR m.author_kind = 'guest')" : ''
  const photos = messagePhotoRowsSql("mp.owner_type = 'message' AND mp.owner_id = m.id AND mp.organization_id = m.organization_id")
  const files = messageFileRowsSql("mp.owner_type = 'message' AND mp.owner_id = m.id AND mp.organization_id = m.organization_id")
  const receipts = authorized ? `CASE WHEN m.enrich AND m.viewer_role = 'member'
      AND (m.kind = 'team' OR m.event_name IN ('${MEMBER_REPLY_EVENT}', '${SCHEDULED_MESSAGE_EVENT}')) THEN (
    SELECT json_group_array(json_object(${receiptFields}))
    FROM (SELECT ${HISTORY_DELIVERY_COLUMNS} FROM guest_thread_deliveries d
      WHERE d.message_id = m.id AND CASE WHEN m.kind = 'team'
        THEN d.purpose = 'owner_alert' AND d.status = 'failed'
        ELSE d.purpose IN ('member_reply', 'scheduled_message') END
      ORDER BY d.created_at, d.id) d
  ) END` : 'NULL'
  return { query: `WITH page AS MATERIALIZED (
      SELECT m.id, m.organization_id, m.conversation_id, m.sequence, m.author_kind, m.author_user_id,
        m.event_name, m.occurred_at, m.body, m.payload_json${authorized ? ', (SELECT viewer_role FROM authorized) AS viewer_role, (SELECT kind FROM authorized) AS kind' : ''}
      FROM messages m WHERE ${scope.query}
        ${window.before === null ? '' : 'AND m.sequence < ?'}
      ORDER BY m.sequence DESC LIMIT ?
    ), display AS MATERIALIZED (
      SELECT page.*, sequence <> min(sequence) OVER () OR count(*) OVER () <= ? AS enrich FROM page
    ), authors AS MATERIALIZED (
      SELECT u.id, u.name, u."isAnonymous" AS anonymous FROM user u WHERE u.id IN (
        SELECT m.author_user_id FROM display m WHERE m.enrich AND m.author_user_id IS NOT NULL ${visibleAuthors}
      )
    )
    -- An anonymous author on a conversation is its guest, named by what they typed (the guest snapshot), not the "Anonymous" Better Auth names the account.
    SELECT m.*, CASE WHEN a.anonymous = 1 THEN COALESCE((SELECT c.payload_json ->> '$.guest.name' FROM conversations c WHERE c.id = m.conversation_id), a.name) ELSE a.name END AS author_name,
      CASE WHEN m.enrich THEN (SELECT json_group_array(json_object('owner_id', p.owner_id, 'id', p.id, 'kind', p.kind, 'provider', p.provider,
        'cloudflare_image_id', p.cloudflare_image_id, 'public_url', p.public_url, 'thumbnail_url', p.thumbnail_url, 'alt_text', p.alt_text,
        'width', p.width, 'height', p.height)) FROM (${photos}) p) END AS photo_rows,
      CASE WHEN m.enrich THEN (SELECT json_group_array(json_object('owner_id', f.owner_id, 'id', f.id, 'kind', f.kind, 'provider', f.provider,
        'cloudflare_image_id', f.cloudflare_image_id, 'public_url', f.public_url, 'thumbnail_url', f.thumbnail_url, 'file_name', f.file_name,
        'file_size', f.file_size)) FROM (${files}) f) END AS file_rows,
      ${receipts} AS delivery_rows,
      CASE WHEN json_type(m.payload_json, '$.checklist') = 'object' THEN (
        SELECT assigned.userId FROM tasks t
        JOIN member assigned ON assigned.id = t.assigned_member_id AND assigned.organizationId = t.organization_id
        JOIN conversation_participants seat ON seat.conversation_id = m.conversation_id
          AND seat.organization_id = m.organization_id AND seat.user_id = assigned.userId AND seat.role = 'member'
        WHERE t.organization_id = m.organization_id AND t.id = json_extract(m.payload_json, '$.checklist.task_id')
      ) END AS assigned_user_id,
      CASE WHEN m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND instr(json_extract(m.payload_json, '$.key'), 'job:') = 1
        THEN (SELECT t.status FROM tasks t WHERE t.organization_id = m.organization_id
          AND t.id = substr(json_extract(m.payload_json, '$.key'), 5, instr(substr(json_extract(m.payload_json, '$.key'), 5) || ':', ':') - 1))
        END AS job_status,
      -- An open clean: whether its cleaner has accepted it (#2091).
      CASE WHEN m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND instr(json_extract(m.payload_json, '$.key'), 'job:') = 1
        THEN (SELECT CASE WHEN t.kind <> 'turnover' OR t.status <> 'open' THEN NULL
            WHEN t.accepted_member_id IS NOT NULL AND t.accepted_member_id = t.assigned_member_id THEN 'confirmed' ELSE 'not_confirmed' END
          FROM tasks t WHERE t.organization_id = m.organization_id
          AND t.id = substr(json_extract(m.payload_json, '$.key'), 5, instr(substr(json_extract(m.payload_json, '$.key'), 5) || ':', ':') - 1))
        END AS job_confirmation
    FROM display m LEFT JOIN authors a ON a.id = m.author_user_id ${visibleAuthors} ORDER BY m.sequence`,
  params: [...(scope.params ?? []), ...(window.before === null ? [] : [window.before]), window.limit + 1, window.limit] }
}

/** A notification quote uses the same bounded page as the transcript. */
export async function readConversationHistory(db: DbClient, env: MediaLinkEnv, conversationId: string, filter: string, window: ConversationWindow) {
  const { query, params } = conversationHistorySql(window, { query: `m.conversation_id = ? AND (${filter})`, params: [conversationId] })
  return await projectConversationHistory(env, await queryAll<HistoryRow>(db, query, params), window.limit)
}

export async function projectConversationHistory(env: MediaLinkEnv, rows: HistoryRow[], limit: number) {
  const hasOlder = rows.length > limit
  const entries = hasOlder ? rows.slice(1) : rows
  const actors = new Map<string, string>()
  const messagePhotos: MessagePhotoRow[] = []
  const messageFiles: MessageFileRow[] = []
  const deliveries: HistoryDelivery[] = []
  for (const row of entries) {
    if (row.author_user_id && row.author_name !== null) actors.set(row.author_user_id, row.author_name)
    for (const photo of JSON.parse(row.photo_rows) as MessagePhotoRow[]) messagePhotos.push(photo)
    if (row.file_rows !== null) for (const file of JSON.parse(row.file_rows) as MessageFileRow[]) messageFiles.push(file)
    if (row.delivery_rows !== null) {
      for (const receipt of JSON.parse(row.delivery_rows) as HistoryDelivery[]) deliveries.push(receipt)
    }
  }
  return {
    entries,
    photos: await groupMessagePhotos(env, messagePhotos),
    files: await groupMessageFiles(env, messageFiles),
    actors,
    deliveriesByMessage: groupMessageDeliveries(deliveries),
    page: {
      before: hasOlder ? entries[0]!.sequence : null,
      oldest: entries[0]?.sequence ?? null,
      newest: entries.at(-1)?.sequence ?? null,
    },
  }
}

export type ConversationHistory = Awaited<ReturnType<typeof projectConversationHistory>>
