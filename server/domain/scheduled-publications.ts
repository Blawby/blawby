import { HTTPError } from 'nitro'
import { executeBatch, queryAllPages, queryFirst, type BatchQuery } from '~/server/db'
import { publishBusinessInvalidation, scheduleBusinessWake } from '~/server/cloudflare/guest-inbox-events'
import type { CloudflareEnv } from '~/server/utils/auth'
import { badRequest } from '~/server/utils/api-response'
import type { PublishOutcome, PublishTarget } from '~/server/utils/social-publication'
import { describeFailure } from '~/server/scheduled-tasks'
import { isValidCalendarDate, localDateTimeToInstant, localNow } from '~/utils/timezone'

export type PublicationSchedule = {
  status: 'scheduled' | 'published' | 'failed' | 'cancelled'
  published_at: string
  targets?: PublishTarget[]
  outcomes?: PublishOutcome[]
}

type Document = {
  id: string
  kind: 'article' | 'social_post'
  title: string | null
  published_at: string
  updated_at: string
  actor_user_id: string | null
  schedule_created_at: string | null
  schedule: string
  prepare: number
}

const schedulePath = '$.publication_schedule'
const statusSql = `json_extract(metadata_json, '${schedulePath}.status')`
const instantSql = `CASE kind WHEN 'article' THEN published_at ELSE json_extract(metadata_json, '${schedulePath}.published_at') END`
export const scheduledPublicationSql = `row_role = 'root' AND ${statusSql} = 'scheduled'`
const columns = `id, kind, title, ${instantSql} AS published_at, updated_at, json_extract(metadata_json, '${schedulePath}.actor_user_id') AS actor_user_id,
  json_extract(metadata_json, '${schedulePath}.created_at') AS schedule_created_at, json_extract(metadata_json, '${schedulePath}') AS schedule`
const preparationSql = `CASE WHEN kind = 'social_post'
  AND EXISTS (SELECT 1 FROM json_each(d.metadata_json, '${schedulePath}.targets') WHERE json_extract(value, '$.channel') = 'instagram')
  AND NOT EXISTS (SELECT 1 FROM json_each(d.metadata_json, '${schedulePath}.outcomes') WHERE json_extract(value, '$.channel') = 'instagram')
  THEN COALESCE((SELECT CASE WHEN state = 'preparing' AND json_type(provider_handles_json, '$.container_id') IS NULL
    AND json_type(provider_handles_json, '$.check_at_publish') IS NULL
    THEN MIN(5, MAX(0, (unixepoch(json_extract(d.metadata_json, '${schedulePath}.published_at'), 'subsec') - unixepoch(created_at, 'subsec')) / 120.0))
    ELSE 0 END
    FROM post_publications WHERE organization_id = d.organization_id AND post_id = d.id AND channel = 'instagram'
      AND (state <> 'failed' OR error_code = 'provider_unreachable')), 10)
  ELSE 0 END`
const wakeSql = `strftime('%Y-%m-%dT%H:%M:%fZ', published_at, '-' || prepare || ' minutes')`

// Articles use their existing date column. A short post's website date comes
// from its website publication, independently of the time set for delivery.
export function publicationSchedule(raw: string | null, publishedAt?: string | null): PublicationSchedule | null {
  if (raw === null) return null
  const { actor_user_id: _actor, created_at: _created, ...schedule } = JSON.parse(raw) as PublicationSchedule & { actor_user_id?: string | null; created_at?: string }
  if (schedule.published_at !== undefined) return schedule
  if (publishedAt == null) throw new Error('A publication schedule has no publish date')
  return { ...schedule, published_at: publishedAt }
}

export function publicationInstant(value: unknown, timezone?: string): string {
  if (typeof value !== 'string' || !isValidCalendarDate(value.slice(0, 10))) badRequest('published_at must be an ISO 8601 date and time')
  if (timezone && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    try {
      return localDateTimeToInstant(value.slice(0, 10), value.slice(11), timezone).toISOString()
    } catch (cause) {
      throw new HTTPError({ statusCode: 422, message: `This date and time does not occur once in ${timezone}`, cause })
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    badRequest('published_at must be an ISO 8601 date and time with an offset')
  }
  return new Date(value).toISOString()
}

export function publicationWallTime(value: string | null, timezone: string) {
  if (!value) return ''
  const { date, time } = localNow(timezone, new Date(value))
  return `${date}T${time.slice(0, 5)}`
}

export function requireFuturePublication(value: string, now = Date.now()) {
  const at = Date.parse(value)
  if (at <= now || at > now + 366 * 86_400_000) badRequest('Choose a future date within the next 366 days')
  return at
}

export async function refreshPublicationWake(env: CloudflareEnv, organizationId: string) {
  await scheduleBusinessWake(env, organizationId, 'publications', Date.now())
  await publishBusinessInvalidation(env, organizationId)
}

export function publicationInProgress(): never {
  throw new HTTPError({ statusCode: 409, message: 'This scheduled publication has already started' })
}

export async function schedulePostPublication(env: CloudflareEnv, organizationId: string, id: string, updatedAt: string, publishedAt: string, targets: PublishTarget[], actorId: string | null) {
  requireFuturePublication(publishedAt)
  const [saved] = await executeBatch(env.DB, [{
    query: `UPDATE content_documents SET metadata_json = json_set(metadata_json, '${schedulePath}',
        json_set(json(?), '$.created_at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))), updated_by = ?,
        updated_at = MAX(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))
      WHERE organization_id = ? AND id = ? AND kind = 'social_post' AND row_role = 'root' AND updated_at = ?
        AND (${statusSql} IS NOT 'scheduled' OR ${instantSql} > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      RETURNING updated_at`,
    params: [JSON.stringify({ status: 'scheduled', published_at: publishedAt, targets, actor_user_id: actorId }), actorId,
      organizationId, id, updatedAt],
  }, discardInstagramPreparation(organizationId, id)])
  const row = saved!.results[0] as { updated_at: string } | undefined
  if (!row) throw new HTTPError({ statusCode: 409, message: 'The post changed or has already started publishing' })
  await refreshPublicationWake(env, organizationId)
  return row
}

function discardInstagramPreparation(organizationId: string, id: string): BatchQuery {
  return { query: `DELETE FROM post_publications WHERE organization_id = ? AND post_id = ? AND channel = 'instagram' AND state = 'preparing' AND changes() = 1`,
    params: [organizationId, id] }
}

export async function cancelScheduledPublication(env: CloudflareEnv, organizationId: string, id: string, updatedAt: string, kind?: Document['kind']) {
  const [saved] = await executeBatch(env.DB, [{ query: `
    UPDATE content_documents
    SET metadata_json = json_set(metadata_json, '${schedulePath}.status', 'cancelled',
      '${schedulePath}.published_at', ${instantSql}),
      published_at = CASE kind WHEN 'article' THEN NULL ELSE published_at END,
      updated_at = MAX(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))
    WHERE organization_id = ? AND id = ? AND (? IS NULL OR kind = ?) AND ${scheduledPublicationSql} AND updated_at = ?
      AND ${instantSql} > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    RETURNING id, updated_at`, params: [organizationId, id, kind ?? null, kind ?? null, updatedAt] }, discardInstagramPreparation(organizationId, id)])
  const cancelled = saved!.results[0] as { id: string; updated_at: string } | undefined
  if (!cancelled) throw new HTTPError({ statusCode: 409, message: 'The publication changed or has already started' })
  await refreshPublicationWake(env, organizationId)
  return { ...cancelled, status: 'cancelled' as const }
}

export async function listScheduledPublications(env: CloudflareEnv, organizationId: string) {
  const rows = await queryAllPages<Document>(env.DB, `
    SELECT ${columns} FROM content_documents WHERE organization_id = ? AND ${scheduledPublicationSql}
    ORDER BY ${instantSql}, id`, [organizationId])
  return rows.map(row => ({
    id: row.id, kind: row.kind, title: row.title, updated_at: row.updated_at,
    ...publicationSchedule(row.schedule, row.published_at)!,
  }))
}

function failureTask(document: Document, organizationId: string, now: string, failures: PublishOutcome[]): BatchQuery {
  return {
    query: `INSERT INTO tasks (id, organization_id, kind, title, notes, timezone, status, dedupe_key, created_at, updated_at)
      SELECT ?, id, 'custom', ?, ?, timezone, 'open', ?, ?, ? FROM organization WHERE id = ? AND changes() = 1
      ON CONFLICT (dedupe_key) DO UPDATE SET title = excluded.title, notes = excluded.notes, updated_at = excluded.updated_at,
        status = 'open', closed_at = NULL, closed_by_user_id = NULL, version = tasks.version + 1`,
    params: [crypto.randomUUID(), `Review publication: ${document.title || 'Untitled post'}`.slice(0, 200),
      failures.map(outcome => `${outcome.channel}: ${outcome.message}`).join('\n').slice(0, 5000),
      `publication:${document.id}`, now, now, organizationId],
  }
}

export async function runScheduledPublications(env: CloudflareEnv, organizationId: string, now: number): Promise<number | null> {
  const cutoff = new Date(now).toISOString()
  const schedule = `SELECT ${columns}, ${preparationSql} AS prepare FROM content_documents d WHERE organization_id = ? AND ${scheduledPublicationSql}`
  const due = await queryAllPages<Document>(env.DB, `
    SELECT * FROM (${schedule}) WHERE ${wakeSql} <= ? ORDER BY ${wakeSql}, id`, [organizationId, cutoff])
  for (const document of due) {
    const plan = publicationSchedule(document.schedule, document.published_at)!
    if (document.published_at > cutoff) {
      const instagram = plan.targets?.find(target => target.channel === 'instagram')
      if (!instagram || instagram.channel !== 'instagram') throw new Error('The preparation deadline has no Instagram destination')
      let preparation: Awaited<ReturnType<typeof import('~/server/utils/social-publication').prepareScheduledInstagram>>
      try {
        const { prepareScheduledInstagram } = await import('~/server/utils/social-publication')
        preparation = await prepareScheduledInstagram(env, organizationId, document.id, document.updated_at, document.published_at, instagram)
      } catch (error) {
        preparation = { channel: 'instagram', target_id: instagram.target_id, status: 'failed', message: describeFailure(error) }
      }
      if (preparation === 'prepared' || preparation === 'changed') continue
      // A cancellation or newer revision supersedes this preparation result.
      await executeBatch(env.DB, [{ query: `
        UPDATE content_documents SET metadata_json = json_set(metadata_json, '${schedulePath}.outcomes', json(?))
        WHERE organization_id = ? AND id = ? AND updated_at = ? AND ${scheduledPublicationSql} AND ${instantSql} = ?`,
      params: [JSON.stringify([preparation]), organizationId, document.id, document.updated_at, document.published_at],
      }, discardInstagramPreparation(organizationId, document.id)])
      continue
    }
    let outcomes: PublishOutcome[]
    try {
      if (document.kind === 'article') {
        const { publishScheduledArticle } = await import('~/server/utils/content/publishing')
        await publishScheduledArticle(env, organizationId, document.id, document.published_at, document.actor_user_id)
        continue
      }
      const { publishPost } = await import('~/server/utils/social-publication')
      if (!plan.targets?.length) throw new Error('The scheduled post has no destinations')
      if (!document.schedule_created_at) throw new Error('The scheduled post has no creation time')
      const earlier = plan.outcomes ?? []
      const targets = plan.targets.filter(target => !earlier.some(outcome => outcome.channel === target.channel))
      const result = targets.length ? await publishPost(env, organizationId, document.id, {
        expectedUpdatedAt: document.updated_at, targets, schedule_created_at: document.schedule_created_at,
      }, document.actor_user_id) : null
      outcomes = [...earlier, ...result?.outcomes ?? []]
    } catch (error) {
      outcomes = [{ channel: 'organization', target_id: organizationId, status: 'failed', message: describeFailure(error) }]
    }
    const failures = outcomes.filter(outcome => outcome.status === 'failed' || outcome.status === 'skipped')
    const committedAt = new Date().toISOString()
    await executeBatch(env.DB, [{
      query: `UPDATE content_documents SET metadata_json = json_set(
        CASE WHEN kind = 'social_post' AND status = 'published' AND published_at = ${instantSql} THEN json_remove(metadata_json, '${schedulePath}.published_at')
          ELSE metadata_json END,
        '${schedulePath}.status', ?, '${schedulePath}.outcomes', json(?)),
        updated_at = MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))
        WHERE organization_id = ? AND id = ? AND ${scheduledPublicationSql} AND ${instantSql} = ?`,
      params: [failures.length ? 'failed' : 'published', JSON.stringify(outcomes), committedAt, organizationId, document.id, document.published_at],
    }, ...(failures.length ? [failureTask(document, organizationId, committedAt, failures)] : [])])
  }
  if (due.length) await publishBusinessInvalidation(env, organizationId)
  const next = await queryFirst<{ next_at: string | null }>(env.DB, `SELECT MIN(${wakeSql}) AS next_at FROM (${schedule})`, [organizationId])
  if (!next) throw new Error('Schedule could not be read')
  return next.next_at === null ? null : Date.parse(next.next_at)
}
