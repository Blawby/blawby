import { HTTPError } from 'nitro'
import { hostHoldsCleanSql } from './tasks'
import { mediaLinks, type LinkedMediaAsset, type MediaLinkEnv } from '~/server/utils/private-media'
import { formatCalendarDate } from '~/utils/timezone'
import { isRecord } from '~/utils/api-clients'
import {
  CHECKLIST_ITEM_TYPES, CHECKLIST_LIMITS, checklistSummary, flaggedFirst, requiredCount, submittedItemLine,
  type ChecklistArrival, type ChecklistPhoto, type ChecklistSubmission, type ChecklistSubmissionView, type HomeTurnoverChecklist,
  type SubmittedChecklistItem, type TaskChecklist, type TaskChecklistItem, type TurnoverChecklistItem,
} from '~/shared/turnover-checklist'

/*
  A home's turnover checklist (#2091). The items are one JSON column beside the
  arrival guide on product_stay_configs; an item's reference photo is the
  product's `turnover_checklist.<item id>` media placement, which public media
  reads and the media library leave out. A job reads the checklist with the
  confirmed arrival on the clean’s day; the submission is the closer’s one
  message in the job's conversation (tasks.ts closeTask), carrying what it was
  made against. Nothing here judges a photo.
*/

export const SLOT = 'turnover_checklist.'
const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/

export function fail(statusCode: number, code: string, message: string, field?: string, extra: Record<string, unknown> = {}): never {
  throw new HTTPError({ statusCode, message, data: { code, ...(field ? { field } : {}), ...extra } })
}

/** What a reference photo's link is made from (`mediaLinks`). */
const referenceAssetColumns = `'id', ma.id, 'kind', ma.kind, 'provider', ma.provider, 'cloudflare_image_id', ma.cloudflare_image_id, 'public_url', ma.public_url, 'thumbnail_url', ma.thumbnail_url`
type ReferenceAsset = LinkedMediaAsset

/** A reference photo's links: a checklist slot is private, so they are signed and expire. */
async function referencePhoto(env: MediaLinkEnv, asset: ReferenceAsset, slot = `${SLOT}reference`): Promise<ChecklistPhoto> {
  const links = await mediaLinks(env, asset, { owner_type: 'product', slot })
  return { id: asset.id, url: links.url, thumbnail_url: links.thumbnail_url ?? links.url }
}

/** The active reference photos a submitted checklist names, as a column of a query that reads its message as `alias`: a JSON array, or NULL. */
export function referenceAssetsSql(alias: string): string {
  return `CASE WHEN json_type(${alias}.payload_json, '$.checklist') = 'object' THEN (SELECT json_group_array(json_object(${referenceAssetColumns}))
    FROM media_assets ma WHERE ma.organization_id = ${alias}.organization_id AND ma.status = 'active'
      AND ma.id IN (SELECT CASE WHEN item.type = 'object' THEN json_extract(item.value, '$.reference_photo.id') END FROM json_each(${alias}.payload_json, '$.checklist.items') item)) END`
}

/** The reference photos submissions' rows carry (`referenceAssetsSql`), by asset id, linked for their reader. */
export async function submittedReferencePhotos(env: MediaLinkEnv, columns: Array<string | null | undefined>): Promise<Map<string, ChecklistPhoto>> {
  const assets = new Map(columns.flatMap(column => column ? JSON.parse(column) as ReferenceAsset[] : []).map(asset => [asset.id, asset]))
  return new Map(await Promise.all([...assets.values()].map(async asset => [asset.id, await referencePhoto(env, asset)] as const)))
}

/** The checklist and its reference photos, as columns of a projection that reads the home as `alias`. */
export function checklistColumnsSql(alias: string): string {
  return `${alias}.turnover_checklist AS turnover_checklist,
    (SELECT json_group_array(json_object('slot', mp.slot, ${referenceAssetColumns}))
      FROM media_placements mp JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id
      WHERE mp.organization_id = ${alias}.organization_id AND mp.owner_type = 'product' AND mp.owner_id = ${alias}.product_id
        AND mp.slot GLOB '${SLOT}*' AND mp.status = 'active' AND ma.status = 'active') AS turnover_references`
}

export interface ChecklistColumns { turnover_checklist: string; turnover_references: string }

/** A stored checklist, checked as it is read; a stored item that breaks the rules is a broken record. */
function storedItems(json: string, productId: string): TurnoverChecklistItem[] {
  const parsed: unknown = JSON.parse(json)
  if (!Array.isArray(parsed)) throw new Error(`Home ${productId} has a turnover checklist that is not a list`)
  return parsed.map((value, index) => {
    const item = checkedItem(value, `items[${index}]`, true)
    if (!item.id) throw new Error(`Home ${productId} has a checklist item with no id`)
    return item as TurnoverChecklistItem
  })
}

/** The home's items, each with its reference photo, linked for this reader. */
export async function checklistOf(env: MediaLinkEnv, row: ChecklistColumns, productId: string): Promise<HomeTurnoverChecklist['items']> {
  const references = new Map(await Promise.all((JSON.parse(row.turnover_references) as Array<ReferenceAsset & { slot: string }>)
    .map(async ({ slot, ...asset }) => [slot.slice(SLOT.length), await referencePhoto(env, asset, slot)] as const)))
  return storedItems(row.turnover_checklist, productId).map(item => ({ ...item, reference_photo: references.get(item.id) ?? null }))
}

const text = (value: unknown, field: string, max: number, required: boolean): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : value
  if (trimmed === null || trimmed === undefined || trimmed === '') {
    if (required) fail(422, 'INVALID_CHECKLIST_ITEM', `${field} is required`, field)
    return null
  }
  if (typeof trimmed !== 'string' || trimmed.length > max) fail(422, 'INVALID_CHECKLIST_ITEM', `${field} must be text of at most ${max} characters`, field)
  return trimmed
}
const count = (value: unknown, field: string): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > CHECKLIST_LIMITS.count) fail(422, 'INVALID_CHECKLIST_ITEM', `${field} must be a whole number from 0 to ${CHECKLIST_LIMITS.count}`, field)
  return value as number
}

/** One item as written, or as stored when `stored`; each problem names its field. */
export function checkedItem(value: unknown, field: string, stored = false): Omit<TurnoverChecklistItem, 'id'> & { id?: string; reference_photo_id?: string | null } {
  if (!isRecord(value)) fail(422, 'INVALID_CHECKLIST_ITEM', `${field} must be an item`, field)
  const allowed = ['id', 'title', 'instructions', 'type', 'minimum', 'per_guest', 'baseline', 'photo_required', ...(stored ? [] : ['reference_photo_id', 'reference_photo'])]
  const unknown = Object.keys(value).find(key => !allowed.includes(key))
  if (unknown) fail(422, 'INVALID_CHECKLIST_ITEM', `${field}.${unknown} is not part of a checklist item`, `${field}.${unknown}`)
  if (value.id !== undefined && (typeof value.id !== 'string' || !ITEM_ID.test(value.id))) fail(422, 'INVALID_CHECKLIST_ITEM', `${field}.id must be the id read from the checklist`, `${field}.id`)
  if (!CHECKLIST_ITEM_TYPES.includes(value.type as never)) fail(422, 'INVALID_CHECKLIST_ITEM', `${field}.type must be confirm or count`, `${field}.type`)
  const type = value.type as TurnoverChecklistItem['type']
  if (typeof value.photo_required !== 'boolean') fail(422, 'INVALID_CHECKLIST_ITEM', `${field}.photo_required must be true or false`, `${field}.photo_required`)
  const perGuest = value.per_guest ?? false
  if (typeof perGuest !== 'boolean') fail(422, 'INVALID_CHECKLIST_ITEM', `${field}.per_guest must be true or false`, `${field}.per_guest`)
  let minimum: number | null = null, baseline: number | null = null
  if (type === 'count') {
    minimum = count(value.minimum, `${field}.minimum`)
    if (perGuest) baseline = count(value.baseline, `${field}.baseline`)
    else if (value.baseline !== undefined && value.baseline !== null) fail(422, 'INVALID_CHECKLIST_ITEM', `${field}.baseline is only for a number per arriving guest`, `${field}.baseline`)
  } else if ((value.minimum ?? null) !== null || perGuest || (value.baseline ?? null) !== null) {
    fail(422, 'INVALID_CHECKLIST_ITEM', `${field} is a confirm item: it takes no minimum, per_guest or baseline`, `${field}.type`)
  }
  const reference = value.reference_photo_id ?? null
  if (!stored && reference !== null && typeof reference !== 'string') fail(422, 'INVALID_CHECKLIST_ITEM', `${field}.reference_photo_id must be an image asset id, or null`, `${field}.reference_photo_id`)
  return {
    ...(value.id === undefined ? {} : { id: value.id as string }),
    title: text(value.title, `${field}.title`, CHECKLIST_LIMITS.title, true)!,
    instructions: text(value.instructions, `${field}.instructions`, CHECKLIST_LIMITS.instructions, false),
    type, minimum, per_guest: perGuest, baseline, photo_required: value.photo_required,
    ...(stored ? {} : { reference_photo_id: reference as string | null }),
  }
}

/** "4 guests arriving Fri, Nov 28", or "No same-day arrival". */
export function arrivalLabel(arrival: ChecklistArrival | null): string {
  if (!arrival) return 'No same-day arrival'
  return `${arrival.guests} ${arrival.guests === 1 ? 'guest' : 'guests'} arriving ${formatCalendarDate(arrival.check_in_date, 'en', { weekday: 'short', month: 'short', day: 'numeric' })}`
}

/** What a turnover job requires: the home's items, counts resolved for a confirmed arrival on the same day. */
export function resolveTaskChecklist(items: HomeTurnoverChecklist['items'], arrival: ChecklistArrival | null, closeWithout: boolean): TaskChecklist | null {
  if (!items.length) return null
  return {
    arrival, arrival_label: arrivalLabel(arrival), close_without: closeWithout,
    items: items.map((item): TaskChecklistItem => {
      const base = { id: item.id, title: item.title, instructions: item.instructions, photo_required: item.photo_required, reference_photo: item.reference_photo }
      if (item.type === 'confirm') return { ...base, type: 'confirm', required: null }
      const required = requiredCount(item, arrival)
      if (required === null) throw new Error(`Checklist item ${item.id} is a count with no number`)
      return { ...base, type: 'count', required }
    }),
  }
}

/**
 * A cleaner's answers checked against what the job requires now. Every item
 * needs an answer and every photo-required item its photo; a refusal names
 * each one. A shortage is not a refusal. `photos` are the items that carry one.
 */
export function checkedSubmission(taskId: string, checklist: TaskChecklist, raw: unknown, photos: ReadonlySet<string>): Omit<ChecklistSubmission, 'items' | 'note'> & { items: SubmittedChecklistItem[] } {
  if (!isRecord(raw) || !Array.isArray(raw.items) || Object.keys(raw).some(key => key !== 'items')) fail(422, 'INVALID_CHECKLIST', 'checklist must be { items: [{ id, confirmed } or { id, counted }] }', 'checklist')
  const known = new Set(checklist.items.map(item => item.id))
  const answers = new Map<string, Record<string, unknown>>()
  for (const [index, answer] of raw.items.entries()) {
    if (!isRecord(answer) || typeof answer.id !== 'string') fail(422, 'INVALID_CHECKLIST', `checklist.items[${index}] must name its item id`, `checklist.items[${index}]`)
    if (!known.has(answer.id)) fail(409, 'CHECKLIST_CHANGED', 'The checklist changed since you opened it; reload it', `checklist.items[${index}].id`)
    if (answers.has(answer.id)) fail(422, 'INVALID_CHECKLIST', `checklist.items[${index}] answers an item twice`, `checklist.items[${index}].id`)
    answers.set(answer.id, answer)
  }
  for (const id of photos) if (!known.has(id)) fail(409, 'CHECKLIST_CHANGED', 'The checklist changed since you opened it; reload it', `photo:${id}`)
  const confirmedOf = (id: string) => { const value = answers.get(id)?.confirmed; return typeof value === 'boolean' ? value : null }
  const countedOf = (id: string) => { const value = answers.get(id)?.counted; return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null }
  const missing: Array<{ id: string; title: string; missing: 'answer' | 'photo' }> = []
  for (const item of checklist.items) {
    if ((item.type === 'confirm' ? confirmedOf(item.id) : countedOf(item.id)) === null) missing.push({ id: item.id, title: item.title, missing: 'answer' })
    if (item.photo_required && !photos.has(item.id)) missing.push({ id: item.id, title: item.title, missing: 'photo' })
  }
  if (missing.length) {
    const needs = missing.map(entry => entry.missing === 'photo' ? `add a photo of ${entry.title}` : `answer ${entry.title}`)
    fail(422, 'CHECKLIST_INCOMPLETE', `Before Done: ${needs.join('; ')}.`, 'checklist', { missing })
  }
  // Every item is answered: each reads its own answer.
  const items = checklist.items.map((item): SubmittedChecklistItem => {
    const base = { id: item.id, title: item.title, instructions: item.instructions, photo_required: item.photo_required, photo_id: null,
      reference_photo: item.reference_photo ? { id: item.reference_photo.id } : null }
    if (item.type === 'confirm') {
      const confirmed = confirmedOf(item.id)!
      return { ...base, type: 'confirm', required: null, counted: null, confirmed, shortage: null, flagged: !confirmed }
    }
    const counted = countedOf(item.id)!
    const shortage = Math.max(0, item.required - counted)
    return { ...base, type: 'count', required: item.required, counted, confirmed: null, shortage, flagged: shortage > 0 }
  })
  return { task_id: taskId, arrival: checklist.arrival, arrival_label: checklist.arrival_label, items }
}

/** The closing message's words: how it went, what is short, and the cleaner's note. */
export function submissionBody(submission: ChecklistSubmission): string {
  return [`Checklist: ${checklistSummary(submission.items)}`, ...submission.items.filter(item => item.flagged).map(submittedItemLine), submission.note].filter(Boolean).join('\n')
}

/** The body of a job closed past its checklist. */
export const WITHOUT_CHECKLIST = 'Done without the checklist'

/** A stored submission as a conversation draws it, its photos the message's own and its reference photos from `submittedReferencePhotos`. */
export function submissionView(stored: unknown, photos: ReadonlyArray<{ id: string; url: string; thumbnailUrl: string }>, references: ReadonlyMap<string, ChecklistPhoto>): ChecklistSubmissionView | null {
  if (!isRecord(stored) || typeof stored.task_id !== 'string' || !Array.isArray(stored.items)) return null
  const submission = stored as unknown as ChecklistSubmission
  const byId = new Map(photos.map(photo => [photo.id, { id: photo.id, url: photo.url, thumbnail_url: photo.thumbnailUrl }]))
  return {
    ...submission, note: submission.note ?? null, summary: checklistSummary(submission.items),
    items: flaggedFirst(submission.items.map(item => ({ ...item, photo: item.photo_id ? byId.get(item.photo_id) ?? null : null,
      reference_photo: item.reference_photo ? references.get(item.reference_photo.id) ?? null : null }))),
  }
}

/**
 * Before arrival, read the preceding stay’s turnover. After checkout, read this stay’s own turnover.
 * A pending request holds its nights too, so the preceding stay is the home's latest earlier night of a confirmed stay.
 */
export function stayTurnoverSql(booking: string, phase: 'before' | 'after'): string {
  const task = `json_object('task_id', t.id, 'status', t.status,
      'confirmed', t.accepted_member_id IS NOT NULL AND t.accepted_member_id = t.assigned_member_id,
      'host_held', ${hostHoldsCleanSql('t')},
      'cleaner', CASE WHEN t.status = 'open' AND t.accepted_member_id = t.assigned_member_id THEN
        (SELECT u.name FROM member m JOIN user u ON u.id = m.userId WHERE m.id = t.assigned_member_id) END,
      'short', CASE WHEN t.status = 'done' THEN EXISTS (SELECT 1 FROM messages m, json_each(m.payload_json, '$.checklist.items') item
      WHERE m.organization_id = t.organization_id AND m.dedupe_key = 'task-closed:' || t.id || ':' || t.version AND CASE WHEN item.type = 'object' THEN json_extract(item.value, '$.flagged') END = 1) ELSE 0 END)`
  if (phase === 'after') return `(SELECT json_object('status', t.status, 'offered', t.status = 'open' AND t.claim_role IS NOT NULL AND t.accepted_member_id IS NULL, 'cleaner',
    (SELECT u.name FROM member m JOIN user u ON u.id = m.userId WHERE m.id = t.assigned_member_id)) FROM tasks t
    WHERE t.dedupe_key = 'turnover:' || ${booking}.id AND t.organization_id = ${booking}.organization_id)`
  return `(SELECT ${task}
    FROM (SELECT previous.booking_id, previous.date FROM stay_nights previous INDEXED BY stay_nights_home_date_idx
      WHERE previous.product_id = ${booking}.product_id AND previous.date < (
        SELECT MIN(n.date) FROM stay_nights n INDEXED BY sqlite_autoindex_stay_nights_1
        WHERE n.booking_id = ${booking}.id AND n.product_id = ${booking}.product_id)
        AND EXISTS (SELECT 1 FROM bookings held INDEXED BY bookings_org_id_unique WHERE held.organization_id = ${booking}.organization_id
          AND held.id = previous.booking_id AND held.status = 'confirmed' AND held.product_session_id IS NULL)
      ORDER BY previous.date DESC, previous.booking_id DESC LIMIT 1) previous
    JOIN bookings left_stay ON left_stay.id = previous.booking_id AND left_stay.organization_id = ${booking}.organization_id
    JOIN tasks t ON t.dedupe_key = 'turnover:' || left_stay.id ||
      CASE WHEN left_stay.product_id = ${booking}.product_id THEN '' ELSE ':' || ${booking}.product_id || ':' || date(previous.date, '+1 day') END
      AND t.organization_id = left_stay.organization_id
    WHERE t.kind = 'turnover' AND t.product_id = ${booking}.product_id
      AND NOT EXISTS (SELECT 1 FROM stay_nights later INDEXED BY sqlite_autoindex_stay_nights_1
        WHERE later.booking_id = previous.booking_id AND later.product_id = ${booking}.product_id AND later.date > previous.date))`
}

/** An open turnover whose next guests' arrival has passed: shown as Not marked done, and no longer open work. */
export const lapsedTurnoverSql = (task: string, now: string) => `(${task}.kind = 'turnover' AND ${task}.status = 'open' AND ${task}.due_at IS NOT NULL AND ${task}.due_at <= ${now})`
