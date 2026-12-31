import { platformText } from '~/shared/platform-locales'
import { queryAll, type BatchQuery, type DbClient } from '~/server/db'
import { MEMBER_REPLY_EVENT, SCHEDULED_MESSAGE_EVENT, parseMessagePayload, type ConversationWindow, type MessageRow } from './conversations'
import { groupMessageFiles, groupMessagePhotos, messageFileRowsSql, messagePhotoRowsSql, type MessageFileRow, type MessagePhotoRow } from './guest-threads/attachments'
import type { MediaLinkEnv } from '~/server/utils/private-media'
import { HISTORY_DELIVERY_COLUMNS, HISTORY_DELIVERY_FIELDS, HISTORY_DELIVERY_STATE, groupMessageDeliveries, type HistoryDelivery } from './guest-threads/deliveries'
import type { ConversationMessage, InboxFile } from '~/shared/messages-contract'
import type { GuestThreadEntryAttachmentViewModel } from './guest-threads/types'
import { hostHoldsCleanSql, type TaskStatus } from './tasks'
import { referenceAssetsSql } from './turnover-checklists'
import { PLATFORM_MESSAGE_AUTHOR_KINDS_SQL } from '~/shared/messages-contract'

// Push records typed configuration failures as a code followed by a diagnostic. The diagnostic remains on the receipt.
const teamPushFailureCopy: Record<string, string> = {
  APNS_CONFIG_REQUIRED: 'cms.team_notification_apns_config_required',
  INVALID_APNS_PRIVATE_KEY: 'cms.team_notification_apns_config_invalid',
  FCM_CONFIG_REQUIRED: 'cms.team_notification_fcm_config_required',
  INVALID_FCM_CONFIG: 'cms.team_notification_fcm_config_invalid',
  VAPID_CONFIG_REQUIRED: 'cms.team_notification_vapid_config_required',
}
const teamNotificationFailureCopy: Partial<Record<HistoryDelivery['channel'], string>> = {
  email: 'cms.team_notification_email_failed',
  whatsapp: 'cms.team_notification_whatsapp_failed',
  push: 'cms.team_notification_push_failed',
}

function teamNotificationFailureKey(delivery: HistoryDelivery): string {
  if (delivery.channel === 'push' && delivery.error) {
    const [code] = delivery.error.split(': ', 1)
    if (code && Object.hasOwn(teamPushFailureCopy, code)) return teamPushFailureCopy[code]!
    if (delivery.error.endsWith('; device removed')) return 'cms.team_notification_device_removed'
  }
  return teamNotificationFailureCopy[delivery.channel] ?? 'cms.team_notification_failed'
}

export function conversationMessage(input: {
  id: string; sequence: number; authorUserId: string | null; authorKind: ConversationMessage['author_kind']; side: ConversationMessage['side']; author: string;
  automatic: boolean; sentAt: string; body: string | null; attachments: GuestThreadEntryAttachmentViewModel[]; files?: InboxFile[];
  deliveries?: HistoryDelivery[]; unshownFiles?: number; locale: string;
}): ConversationMessage {
  return {
    type: 'message', id: input.id, sequence: input.sequence, author_user_id: input.authorUserId, author_kind: input.authorKind,
    side: input.side, author: input.author, automatic: input.automatic, job: false,
    sent_at: input.sentAt, time: null, body: input.body, unshown_files: input.unshownFiles ?? 0,
    photos: input.attachments.map(({ id, url, thumbnailUrl, previewUrl, width, height }) => ({
      id, url, thumbnail_url: thumbnailUrl, ...(previewUrl ? { preview_url: previewUrl } : {}), width, height,
    })),
    files: input.files ?? [],
    deliveries: input.deliveries?.map(delivery => {
      const { id, channel, status, updated_at, purpose } = delivery
      const error = status !== 'failed' ? null : delivery.provider === 'meta' && purpose === 'scheduled_message'
        ? delivery.error : platformText(input.locale, purpose === 'owner_alert' ? teamNotificationFailureKey(delivery) : 'cms_metadata.messages.not_delivered')
      return { id, channel, status, error, updated_at }
    }) ?? [],
    receipt: null, retryable: false,
  }
}

export type HistoryRow = Pick<MessageRow, 'id' | 'organization_id' | 'conversation_id' | 'sequence' | 'author_user_id' | 'author_kind' | 'event_name' | 'occurred_at' | 'body' | 'payload_json'> & {
  author_name: string | null
  photo_rows: string
  file_rows: string | null
  delivery_rows: string | null
  /** The turnover's timezone at submission, when the stored records establish it. */
  checklist_timezone: string | null
  /** A submitted checklist's cleaner, when they sit in its conversation: who the host follows up with. */
  assigned_user_id?: string | null
  job_status?: TaskStatus | null
  job_confirmation?: 'confirmed' | 'not_confirmed' | null
  reference_assets?: string | null
}

const receiptFields = [...HISTORY_DELIVERY_FIELDS, ...HISTORY_DELIVERY_STATE].map(field => `'${field}', d.${field}`).join(', ')

/**
 * The display window uses the conversation sequence index and fetches one extra row for the cursor. With `conversation`, the alias of the
 * authorized conversation row of the statement it is a column of, the page is that conversation's, read as its viewer: the header and its
 * history are one statement, since D1 plans a CTE again at every reference.
 */
export function conversationHistorySql(
  window: ConversationWindow,
  scope: BatchQuery,
  conversation?: string,
): BatchQuery {
  const authorized = conversation !== undefined
  const visibleAuthors = authorized ? "AND (m.viewer_role = 'member' OR m.author_kind = 'guest')" : ''
  const photos = messagePhotoRowsSql("mp.owner_type = 'message' AND mp.owner_id = m.id AND mp.organization_id = m.organization_id", '', ', ma.mime_type')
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
  return { query: `
    -- An anonymous author on a conversation is its guest, named by what they typed (the guest snapshot), not the "Anonymous" Better Auth names the account.
    SELECT m.id, m.organization_id, m.conversation_id, m.sequence, m.author_kind, m.author_user_id, m.event_name, m.occurred_at, m.body,
      m.payload_json, m.dedupe_key${authorized ? ', m.viewer_role, m.kind' : ''}, m.enrich,
      CASE WHEN a."isAnonymous" = 1 THEN COALESCE((SELECT c.payload_json ->> '$.guest.name' FROM conversations c WHERE c.id = m.conversation_id), a.name) ELSE a.name END AS author_name,
      CASE WHEN m.enrich THEN (SELECT json_group_array(json_object('owner_id', p.owner_id, 'id', p.id, 'kind', p.kind, 'provider', p.provider,
        'cloudflare_image_id', p.cloudflare_image_id, 'public_url', p.public_url, 'thumbnail_url', p.thumbnail_url, 'alt_text', p.alt_text,
        'width', p.width, 'height', p.height, 'mime_type', p.mime_type)) FROM (${photos}) p) END AS photo_rows,
      CASE WHEN m.enrich THEN (SELECT json_group_array(json_object('owner_id', f.owner_id, 'id', f.id, 'kind', f.kind, 'provider', f.provider,
        'cloudflare_image_id', f.cloudflare_image_id, 'public_url', f.public_url, 'thumbnail_url', f.thumbnail_url, 'file_name', f.file_name,
        'file_size', f.file_size)) FROM (${files}) f) END AS file_rows,
      ${receipts} AS delivery_rows,
      -- Older submissions can use the exact close version or a move-out task, whose timezone is fixed at creation.
      COALESCE(json_extract(m.payload_json, '$.timezone'), CASE
        WHEN m.dedupe_key = 'task-closed:' || checklist_task.id || ':' || checklist_task.version
          OR instr(checklist_task.dedupe_key, 'turnover:' || checklist_task.subject_id || ':') = 1
        THEN checklist_task.timezone
      END) AS checklist_timezone,
      CASE WHEN m.enrich AND json_type(m.payload_json, '$.checklist') = 'object' THEN (
        SELECT submitted.userId FROM member submitted
        JOIN conversation_participants seat ON seat.conversation_id = m.conversation_id
          AND seat.organization_id = m.organization_id AND seat.user_id = submitted.userId AND seat.role = 'member'
        WHERE submitted.organizationId = m.organization_id AND submitted.userId = m.author_user_id
      ) END AS assigned_user_id,
      CASE WHEN m.enrich THEN ${referenceAssetsSql('m')} END AS reference_assets,
      CASE WHEN m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND instr(json_extract(m.payload_json, '$.key'), 'job:') = 1
        THEN (SELECT t.status FROM tasks t WHERE t.organization_id = m.organization_id
          AND t.id = substr(json_extract(m.payload_json, '$.key'), 5, instr(substr(json_extract(m.payload_json, '$.key'), 5) || ':', ':') - 1))
        END AS job_status,
      -- An open clean: whether its cleaner has accepted it (#2091). The home's host has nothing to accept.
      CASE WHEN m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND instr(json_extract(m.payload_json, '$.key'), 'job:') = 1
        THEN (SELECT CASE WHEN t.kind <> 'turnover' OR t.status <> 'open' OR ${hostHoldsCleanSql('t')} THEN NULL
            WHEN t.accepted_member_id IS NOT NULL AND t.accepted_member_id = t.assigned_member_id THEN 'confirmed' ELSE 'not_confirmed' END
          FROM tasks t WHERE t.organization_id = m.organization_id
          AND t.id = substr(json_extract(m.payload_json, '$.key'), 5, instr(substr(json_extract(m.payload_json, '$.key'), 5) || ':', ':') - 1))
        END AS job_confirmation
    FROM (
      SELECT page.*, sequence <> min(sequence) OVER () OR count(*) OVER () <= ? AS enrich FROM (
        SELECT m.id, m.organization_id, m.conversation_id, m.sequence, m.author_kind, m.author_user_id,
          m.event_name, m.occurred_at, m.body, m.payload_json, m.dedupe_key${authorized ? `, ${conversation}.viewer_role, ${conversation}.kind` : ''}
        FROM messages m WHERE ${authorized ? `m.conversation_id = ${conversation}.id AND ` : ''}${scope.query}
          ${window.before === null ? '' : 'AND m.sequence < ?'}
        ORDER BY m.sequence DESC LIMIT ?
      ) page
    ) m
    LEFT JOIN user a ON m.enrich AND a.id = m.author_user_id ${visibleAuthors}
    LEFT JOIN tasks checklist_task ON m.enrich AND checklist_task.organization_id = m.organization_id
      AND checklist_task.id = json_extract(m.payload_json, '$.checklist.task_id')
    ORDER BY m.sequence`,
  params: [window.limit, ...(scope.params ?? []), ...(window.before === null ? [] : [window.before]), window.limit + 1] }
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
  const taskOutcomes = new Set<string>()
  const messageFiles: MessageFileRow[] = []
  const deliveries: HistoryDelivery[] = []
  for (const row of entries) {
    if (row.author_user_id && row.author_name !== null) actors.set(row.author_user_id, row.author_name)
    const photos = JSON.parse(row.photo_rows) as MessagePhotoRow[]
    if (photos.length && parseMessagePayload(row).task_outcome === true) taskOutcomes.add(row.id)
    messagePhotos.push(...photos)
    if (row.file_rows !== null) for (const file of JSON.parse(row.file_rows) as MessageFileRow[]) messageFiles.push(file)
    if (row.delivery_rows !== null) {
      for (const receipt of JSON.parse(row.delivery_rows) as HistoryDelivery[]) deliveries.push(receipt)
    }
  }
  return {
    entries,
    photos: await groupMessagePhotos(env, messagePhotos, ownerId => taskOutcomes.has(ownerId)),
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
