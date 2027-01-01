import { HTTPError } from 'nitro'
import { executeBatch, isDatabaseFailure, queryAllPages, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { BusinessWakeFailure, publishBusinessInvalidation, scheduleBusinessWake } from '~/server/cloudflare/guest-inbox-events'
import type { GuestInboxHubObject } from '~/server/cloudflare/durable-objects/guest-inbox-hub'
import type { CloudflareEnv } from '~/server/utils/auth'
import { badRequest } from '~/server/utils/api-response'
import { INSTAGRAM_CHECK_LIMIT_SECONDS, INSTAGRAM_CHECK_SECONDS, type PublishOutcome, type PublishTarget } from '~/server/utils/social-publication'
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
  published_at: string | null
  updated_at: string
  actor_user_id: string | null
  schedule_created_at: string | null
  schedule: string
  checks_from: string | null
  preparation_id: string | null
  preparation_updated_at: string | null
}

const schedulePath = '$.publication_schedule'
const statusSql = `json_extract(metadata_json, '${schedulePath}.status')`
const instantSql = `CASE kind WHEN 'article' THEN published_at ELSE json_extract(metadata_json, '${schedulePath}.published_at') END`
export const scheduledPublicationSql = `row_role = 'root' AND ${statusSql} = 'scheduled'`
const columns = `id, kind, title, ${instantSql} AS published_at, updated_at, json_extract(metadata_json, '${schedulePath}.actor_user_id') AS actor_user_id,
  json_extract(metadata_json, '${schedulePath}.created_at') AS schedule_created_at, json_extract(metadata_json, '${schedulePath}') AS schedule`
// An Instagram destination Meta is still processing: its containers' creation time, from which the alarm checks once a minute.
const instagramTargetSql = (doc: string) => `EXISTS (SELECT 1 FROM json_each(${doc}.metadata_json, '${schedulePath}.targets') WHERE CASE WHEN type = 'object' THEN json_extract(value, '$.channel') END = 'instagram')`
const checksFrom = (publication: string) => `json_extract(${publication}.provider_handles_json, '$.checks_from')`
const firstCheckSql = (from: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${from}, '+${INSTAGRAM_CHECK_SECONDS} seconds')`
// The next whole minute after `from`, and never past Meta's last check.
const nextCheckSql = (from: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', MIN(unixepoch(${from}, 'subsec') + ${INSTAGRAM_CHECK_LIMIT_SECONDS},
  unixepoch(${from}, 'subsec') + ${INSTAGRAM_CHECK_SECONDS} * (CAST(MAX(0, unixepoch('now', 'subsec') - unixepoch(${from}, 'subsec')) / ${INSTAGRAM_CHECK_SECONDS} AS INTEGER) + 1)), 'unixepoch')`
const preparationSql = (column: string) => `CASE WHEN kind = 'social_post' AND ${instagramTargetSql('d')} THEN (SELECT ${column} FROM post_publications p
  WHERE p.organization_id = d.organization_id AND p.post_id = d.id AND p.channel = 'instagram' AND p.state = 'preparing') END`

// Articles use their existing date column. A short post's website date comes
// from its website publication, independently of the time set for delivery.
export function publicationSchedule(raw: string | null, publishedAt?: string | null): PublicationSchedule | null {
  if (raw === null) return null
  const { actor_user_id: _actor, created_at: _created, run_started: _run, ...schedule } = JSON.parse(raw) as PublicationSchedule & { actor_user_id?: string | null; created_at?: string; run_started?: boolean }
  const date = schedule.published_at ?? publishedAt
  // An invalid stored deadline has no display date. The failed schedule and reason remain on the record and in the host task.
  if (schedule.status === 'failed' && (typeof date !== 'string' || !Number.isFinite(Date.parse(date)))) return null
  if (schedule.published_at !== undefined) return schedule
  if (publishedAt == null) throw new Error('A publication schedule has no publish date')
  return { ...schedule, published_at: publishedAt }
}

/** A listed record with its schedule read; its status says `scheduled` while one is waiting. */
export function withPublicationSchedule(row: ApiRecord) {
  const { schedule, ...record } = row
  const publication_schedule = publicationSchedule(schedule as string | null, record.published_at)
  return { ...record, publication_schedule, status: publication_schedule?.status === 'scheduled' ? 'scheduled' : record.status }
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

function publicationHub(env: CloudflareEnv, organizationId: string) {
  const hubs = env.GUEST_INBOX_HUBS as DurableObjectNamespace<GuestInboxHubObject> | undefined
  if (!hubs) throw new Error('GUEST_INBOX_HUBS is not bound for the business deadline')
  return hubs.get(hubs.idFromName(organizationId))
}

/** A receipt left `preparing` is only ever checked by the alarm, so its hub arms the alarm before writing the row. */
export async function saveInstagramPreparation(env: CloudflareEnv, organizationId: string, write: BatchQuery) {
  return await publicationHub(env, organizationId).savePublicationPreparation(organizationId, write)
}

export async function schedulePostPublication(env: CloudflareEnv, organizationId: string, id: string, updatedAt: string, publishedAt: string, targets: PublishTarget[], actorId: string | null) {
  requireFuturePublication(publishedAt)
  const row = await publicationHub(env, organizationId).savePostSchedule(organizationId, {
    id, updated_at: updatedAt, published_at: publishedAt, targets, actor_user_id: actorId,
  })
  if (!row) throw new HTTPError({ statusCode: 409, message: 'The post changed or has already started publishing' })
  await publishBusinessInvalidation(env, organizationId)
  return row
}

export type PostScheduleInput = { id: string; updated_at: string; published_at: string; targets: PublishTarget[]; actor_user_id: string | null }

export async function savePostPublicationSchedule(db: DbClient, organizationId: string, input: PostScheduleInput) {
  const { id, updated_at, published_at, targets, actor_user_id } = input
  const [saved] = await executeBatch(db, [{
    query: `UPDATE content_documents SET metadata_json = json_set(metadata_json, '${schedulePath}',
        json_set(json(?), '$.created_at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))), updated_by = ?,
        updated_at = MAX(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))
      WHERE organization_id = ? AND id = ? AND kind = 'social_post' AND row_role = 'root' AND updated_at = ?
        AND ? > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        AND (${statusSql} IS NOT 'scheduled' OR ${instantSql} > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      RETURNING updated_at`,
    params: [JSON.stringify({ status: 'scheduled', published_at, targets, actor_user_id }), actor_user_id,
      organizationId, id, updated_at, published_at],
    // Scheduling Instagram replaces a publication of it still processing; the schedule publishes it at its own time.
  }, ...(targets.some(target => target.channel === 'instagram') ? [{
    query: `DELETE FROM post_publications WHERE organization_id = ? AND post_id = ? AND channel = 'instagram' AND state = 'preparing' AND changes() = 1`,
    params: [organizationId, id],
  }] : [])])
  return saved!.results[0] as { updated_at: string } | undefined
}

/**
 * Cancels the schedule, or with `publishNow` takes those channels out of it to publish them now; the rest stay scheduled.
 * `outcomes` records, on the schedule that stays, the results of channels that could not be published now.
 */
export async function cancelScheduledPublication(env: CloudflareEnv, organizationId: string, id: string, updatedAt: string, kind?: Document['kind'], publishNow?: string[], outcomes: PublishOutcome[] = []) {
  const remaining = `FROM json_each(metadata_json, '${schedulePath}.targets') t WHERE json_extract(t.value, '$.channel') NOT IN (SELECT value FROM json_each(?2))`
  const kept = `CASE WHEN ?1 IS NULL THEN json_set(metadata_json, '${schedulePath}.status', 'cancelled', '${schedulePath}.published_at', ${instantSql})
      WHEN EXISTS (SELECT 1 ${remaining}) THEN json_set(metadata_json, '${schedulePath}.targets', (SELECT json_group_array(json(t.value)) ${remaining}))
      ELSE json_remove(metadata_json, '${schedulePath}') END`
  const saved = await queryFirst<{ id: string; updated_at: string }>(env.DB, `
    UPDATE content_documents
    SET metadata_json = CASE WHEN ?7 IS NULL THEN ${kept} ELSE json_set(${kept}, '${schedulePath}.outcomes', json(?7)) END,
      published_at = CASE kind WHEN 'article' THEN NULL ELSE published_at END,
      updated_at = MAX(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))
    WHERE organization_id = ?3 AND id = ?4 AND (?5 IS NULL OR kind = ?5) AND ${scheduledPublicationSql} AND updated_at = ?6
      AND ${instantSql} > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    RETURNING id, updated_at`, [publishNow ? 1 : null, JSON.stringify(publishNow ?? []), organizationId, id, kind ?? null, updatedAt,
      outcomes.length ? JSON.stringify(outcomes) : null])
  if (!saved) throw new HTTPError({ statusCode: 409, message: 'The publication changed or has already started' })
  if (!publishNow) await publishBusinessInvalidation(env, organizationId)
  return { ...saved, status: 'cancelled' as const }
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

function failureTask(post: { id: string; title: string | null }, organizationId: string, now: string, failures: PublishOutcome[], afterWrite = true): BatchQuery {
  return {
    query: `INSERT INTO tasks (id, organization_id, kind, title, notes, timezone, status, dedupe_key, created_at, updated_at)
      SELECT ?, id, 'custom', ?, ?, timezone, 'open', ?, ?, ? FROM organization WHERE id = ?${afterWrite ? ' AND changes() = 1' : ''}
      ON CONFLICT (dedupe_key) DO UPDATE SET title = excluded.title, notes = excluded.notes, updated_at = excluded.updated_at,
        status = 'open', closed_at = NULL, closed_by_user_id = NULL, version = tasks.version + 1`,
    params: [crypto.randomUUID(), `Review publication: ${post.title || 'Untitled post'}`.slice(0, 200),
      failures.map(outcome => `${outcome.channel}: ${outcome.message}`).join('\n').slice(0, 5000),
      `publication:${post.id}`, now, now, organizationId],
  }
}

/** The preparation the alarm read and could not continue fails with the same reason, so the host can publish it again; a newer one is left alone. */
function failPreparation(organizationId: string, now: string, failure: PublishOutcome | undefined, preparation: { id: string | null; updated_at: string | null }): BatchQuery[] {
  if (!failure || !preparation.id) return []
  return [{ query: `UPDATE post_publications SET state = 'failed', error_code = ?, error_message = ?, provider_handles_json = '{}', updated_at = ?
    WHERE organization_id = ? AND id = ? AND state = 'preparing' AND updated_at = ?`,
  params: [failure.code ?? 'not_published', (failure.message ?? 'Instagram did not publish this post').slice(0, 1000), now, organizationId, preparation.id, preparation.updated_at] }]
}

type Processing = { id: string; publication_updated_at: string; post_id: string; title: string | null; updated_at: string; target_id: string; connection_revision: string; actor_user_id: string | null }

/** Instagram destinations published now, outside any schedule, whose containers Meta is still processing. */
const processingQuery = `SELECT p.id, p.updated_at AS publication_updated_at, p.post_id, d.title, d.updated_at, p.provider_target_id AS target_id,
    json_extract(p.provider_handles_json, '$.connection_revision') AS connection_revision, json_extract(p.provider_handles_json, '$.actor_user_id') AS actor_user_id,
    ${checksFrom('p')} AS checks_from
  FROM post_publications p JOIN content_documents d ON d.organization_id = p.organization_id AND d.id = p.post_id AND d.kind = 'social_post' AND d.row_role = 'root'
  WHERE p.organization_id = ? AND p.channel = 'instagram' AND p.state = 'preparing'
    AND NOT (json_extract(d.metadata_json, '${schedulePath}.status') IS 'scheduled' AND ${instagramTargetSql('d')})`

export async function runScheduledPublications(env: CloudflareEnv, organizationId: string, now: number, announceRetry = false): Promise<number | null> {
  const cutoff = new Date(now).toISOString()
  const schedule = `SELECT ${columns}, ${preparationSql(checksFrom('p'))} AS checks_from, ${preparationSql('p.id')} AS preparation_id,
      ${preparationSql('p.updated_at')} AS preparation_updated_at FROM content_documents d
    WHERE organization_id = ? AND kind IN ('article', 'social_post') AND ${scheduledPublicationSql}`
  // A destination Instagram is processing is checked a minute after its containers were made, then each minute; the rest run at their time.
  const dueAt = `CASE WHEN checks_from IS NULL THEN published_at ELSE MAX(published_at, ${firstCheckSql('checks_from')}) END`
  const [scheduled, released] = await executeBatch(env.DB, [
    { query: `SELECT * FROM (${schedule}) WHERE ${dueAt} <= ? OR published_at IS NULL ORDER BY ${dueAt}, id`, params: [organizationId, cutoff] },
    { query: `SELECT * FROM (${processingQuery}) WHERE ${firstCheckSql('checks_from')} <= ? ORDER BY checks_from, post_id`, params: [organizationId, cutoff] },
  ], { operation: 'Read due publications' })
  const writeFailures: Error[] = []
  let changed = false
  for (const document of scheduled!.results as Document[]) {
    try {
      if (await runPublication(env, organizationId, document)) changed = true
    } catch (cause) {
      writeFailures.push(new Error(`Could not record publication ${document.id}`, { cause }))
    }
  }
  for (const destination of released!.results as Processing[]) {
    try {
      if (await continueInstagram(env, organizationId, destination)) changed = true
    } catch (cause) {
      writeFailures.push(new Error(`Could not record the Instagram publication of ${destination.post_id}`, { cause }))
    }
  }
  if (changed || announceRetry) {
    try {
      await publishBusinessInvalidation(env, organizationId)
    } catch (cause) {
      writeFailures.push(new Error('Could not announce scheduled publication changes', { cause }))
    }
  }
  const nextAt = `CASE WHEN checks_from IS NULL THEN published_at ELSE MAX(published_at, ${nextCheckSql('checks_from')}) END`
  const next = await queryFirst<{ next_at: string | null }>(env.DB, `SELECT MIN(next_at) AS next_at FROM (
      SELECT ${nextAt} AS next_at FROM (${schedule}) UNION ALL SELECT ${nextCheckSql('checks_from')} FROM (${processingQuery}))`, [organizationId, organizationId])
  if (!next) throw new Error('Schedule could not be read')
  const deadline = next.next_at === null ? null : Date.parse(next.next_at)
  // The hub keeps the other publications' deadline through the failed ones' retries.
  if (writeFailures.length) throw new BusinessWakeFailure(writeFailures, 'Scheduled publications failed', deadline)
  return deadline
}

/** One check of an Instagram destination published now: publish it once Instagram finished, or record why it will not be. */
async function continueInstagram(env: CloudflareEnv, organizationId: string, destination: Processing): Promise<boolean> {
  const { publishPost } = await import('~/server/utils/social-publication')
  const post = { id: destination.post_id, title: destination.title }
  // A failure written on the receipt takes the host's task with it, in the same batch.
  let recorded = false
  const result = await publishPost(env, organizationId, destination.post_id, {
    expectedUpdatedAt: destination.updated_at,
    alarm: failure => {
      recorded = true
      return failureTask(post, organizationId, new Date().toISOString(), [failure])
    },
    targets: [{ channel: 'instagram', target_id: destination.target_id, connection_revision: destination.connection_revision }],
  }, destination.actor_user_id)
  const [outcome] = result.outcomes
  if (outcome?.status === 'preparing') return false
  const failure = outcome?.status === 'failed' || outcome?.status === 'skipped' ? outcome : undefined
  if (failure && !recorded) {
    const now = new Date().toISOString()
    // Any other failure fails the preparation this check read, if it is still that one.
    await executeBatch(env.DB, failure.publication_id === destination.id ? [failureTask(post, organizationId, now, [failure], false)]
      : [...failPreparation(organizationId, now, failure, { id: destination.id, updated_at: destination.publication_updated_at }), failureTask(post, organizationId, now, [failure])])
  }
  return true
}

/** Runs one due schedule; false when only Instagram's processing continues and nothing new was recorded. */
async function runPublication(env: CloudflareEnv, organizationId: string, document: Document): Promise<boolean> {
  let outcomes: PublishOutcome[]
  let savedTargets: PublishTarget[] | undefined
  let earlier: PublishOutcome[] = []
  // Until the run has saved its own results, the schedule's outcomes are Publish now's refusals:
  // those destinations are still scheduled and are sent at their time.
  const { run_started } = JSON.parse(document.schedule) as { run_started?: boolean }
  try {
    const date = publicationInstant(document.published_at)
    if (document.kind === 'article') {
      const { publishScheduledArticle } = await import('~/server/utils/content/publishing')
      await publishScheduledArticle(env, organizationId, document.id, date, document.actor_user_id)
      return true
    }
    const { parsePublishTargets, publishPost } = await import('~/server/utils/social-publication')
    const plan = publicationSchedule(document.schedule, date)!
    savedTargets = parsePublishTargets(plan.targets)
    if (!document.schedule_created_at) throw new Error('The scheduled post has no creation time')
    earlier = run_started ? plan.outcomes ?? [] : []
    const targets = savedTargets.filter(target => !earlier.some(outcome => outcome.channel === target.channel))
    const result = targets.length ? await publishPost(env, organizationId, document.id, {
      expectedUpdatedAt: document.updated_at, targets, schedule_created_at: document.schedule_created_at,
    }, document.actor_user_id) : null
    outcomes = [...earlier, ...result?.outcomes ?? []]
  } catch (error) {
    // A database failure leaves the schedule as it was for the alarm's retry; anything else is this publication's result.
    if (isDatabaseFailure(error)) throw error
    outcomes = [{ channel: 'organization', target_id: organizationId, status: 'failed', message: error instanceof HTTPError ? error.message : describeFailure(error) }]
  }
  const where = `organization_id = ? AND id = ? AND ${scheduledPublicationSql} AND ${instantSql} IS ?`
  if (outcomes.some(outcome => outcome.status === 'preparing')) {
    // Instagram is processing the media: the schedule keeps the other destinations' results and runs again at the next check.
    const settled = outcomes.filter(outcome => outcome.status !== 'preparing')
    // A new preparation is announced; a check that found Instagram still processing changed nothing.
    if (run_started && settled.length === earlier.length) return document.checks_from === null
    await executeBatch(env.DB, [{ query: `UPDATE content_documents SET metadata_json = json_set(metadata_json, '${schedulePath}.outcomes', json(?), '${schedulePath}.run_started', json('true')) WHERE ${where}`,
      params: [JSON.stringify(settled), organizationId, document.id, document.published_at] }])
    return true
  }
  const failures = outcomes.filter(outcome => outcome.status === 'failed' || outcome.status === 'skipped')
  const committedAt = new Date().toISOString()
  const instagramFailure = failures.find(outcome => outcome.channel === 'instagram')
  await executeBatch(env.DB, [...failPreparation(organizationId, committedAt, instagramFailure, { id: document.preparation_id, updated_at: document.preparation_updated_at }), {
    query: `UPDATE content_documents SET metadata_json = json_set(
        CASE WHEN kind = 'social_post' AND ? THEN json_remove(metadata_json, '${schedulePath}.targets')
          WHEN kind = 'social_post' AND status = 'published' AND published_at = ${instantSql} THEN json_remove(metadata_json, '${schedulePath}.published_at')
          ELSE metadata_json END,
        '${schedulePath}.status', ?, '${schedulePath}.outcomes', json(?)),
        updated_at = MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))
        WHERE ${where}`,
    params: [Number(!savedTargets), failures.length ? 'failed' : 'published', JSON.stringify(outcomes), committedAt, organizationId, document.id, document.published_at],
  }, ...(failures.length ? [failureTask(document, organizationId, committedAt, failures)] : [])])
  return true
}
