import { platformText } from '~/shared/platform-locales'
import { isRecord } from '~/utils/api-clients'
import { cyrb53 } from './form-questions'

/**
 * A home's turnover checklist (#2091): what a clean must leave, each item
 * confirmed or counted by the cleaner, some with a photo. Counts can follow
 * the party arriving next. The submission is the closer's one message in the
 * job's conversation; nothing judges a photo.
 */

import type { TurnoverChecklistItem, ChecklistPhoto, HomeTurnoverChecklist, ChecklistArrival, TaskChecklist, SubmittedChecklistItem, ChecklistSubmissionView } from './turnover-checklist-types'
export { CHECKLIST_ITEM_TYPES, CHECKLIST_LIMITS } from './turnover-checklist-types'
export type { ChecklistItemType, TaskChecklistItem, TurnoverChecklistItem, ChecklistPhoto, HomeTurnoverChecklist, ChecklistItemInput, ChecklistArrival, TaskChecklist, ChecklistAnswer, SubmittedChecklistItem, ChecklistSubmission, ChecklistSubmissionView } from './turnover-checklist-types'

/** The checklist's content, as a save checks it was read: its items in order with each reference photo. */
export function checklistRevision(items: HomeTurnoverChecklist['items']): string {
  return `cr_${cyrb53(JSON.stringify(items.map(item => [item.id, item.title, item.instructions, item.type, item.minimum, item.per_guest, item.baseline, item.photo_required, item.reference_photo?.id ?? null])))}`
}


/** What a count item requires for this arrival. */
export function requiredCount(item: Pick<TurnoverChecklistItem, 'type' | 'minimum' | 'per_guest' | 'baseline'>, arrival: ChecklistArrival | null): number | null {
  if (item.type !== 'count') return null
  if (!item.per_guest) return item.minimum
  return arrival ? item.minimum! * arrival.guests : item.baseline
}

export function checklistSummary(items: ReadonlyArray<Pick<SubmittedChecklistItem, 'flagged' | 'shortage' | 'type'>>): string {
  const flagged = items.filter(item => item.flagged)
  const short = flagged.filter(item => item.type === 'count').length
  const missed = flagged.length - short
  return [`${items.length - flagged.length} of ${items.length} done`, short ? `${short} short` : null, missed ? `${missed} not done` : null].filter(Boolean).join(' · ')
}

/** One item's line in a summary: "Spare toilet paper: 1 of 2 · short by 1", "TV remote: not done". */
export function submittedItemLine(item: SubmittedChecklistItem): string {
  if (item.type === 'confirm') return `${item.title}: ${item.confirmed ? 'done' : 'not done'}`
  return `${item.title}: ${item.counted} of ${item.required}${item.shortage ? ` · short by ${item.shortage}` : ''}`
}

/** Flagged first, otherwise in the checklist's order. */
export function flaggedFirst<T extends { flagged: boolean }>(items: readonly T[]): T[] {
  return [...items.filter(item => item.flagged), ...items.filter(item => !item.flagged)]
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

export function isChecklistPhoto(value: unknown): value is ChecklistPhoto {
  return isRecord(value) && isText(value.id) && isText(value.url) && isText(value.thumbnail_url)
}

export function isTaskChecklist(value: unknown): value is TaskChecklist {
  return isRecord(value) && isText(value.arrival_label) && typeof value.close_without === 'boolean'
    && (value.arrival === null || (isRecord(value.arrival) && isCount(value.arrival.guests) && isText(value.arrival.check_in_date)))
    && Array.isArray(value.items) && value.items.every(item => isRecord(item) && isText(item.id) && isText(item.title)
      && (item.instructions === null || isText(item.instructions)) && (item.type === 'confirm' || item.type === 'count')
      && (item.type === 'confirm' ? item.required === null : isCount(item.required)) && typeof item.photo_required === 'boolean'
      && (item.reference_photo === null || isChecklistPhoto(item.reference_photo)))
}

export function isHomeTurnoverChecklist(value: unknown): value is HomeTurnoverChecklist {
  return isRecord(value) && isText(value.product_id) && isText(value.revision) && Array.isArray(value.items) && value.items.every(item => isRecord(item)
    && isText(item.id) && isText(item.title) && (item.instructions === null || isText(item.instructions))
    && (item.type === 'confirm' || item.type === 'count') && (item.minimum === null || isCount(item.minimum))
    && typeof item.per_guest === 'boolean' && (item.baseline === null || isCount(item.baseline)) && typeof item.photo_required === 'boolean'
    && (item.reference_photo === null || isChecklistPhoto(item.reference_photo)))
}

export function isChecklistSubmissionView(value: unknown): value is ChecklistSubmissionView {
  return isRecord(value) && isText(value.task_id) && isText(value.summary) && isText(value.arrival_label)
    && Array.isArray(value.items) && value.items.every(item => isRecord(item) && isText(item.id) && isText(item.title)
      && (item.type === 'confirm' || item.type === 'count') && typeof item.flagged === 'boolean'
      && (item.photo === null || isChecklistPhoto(item.photo)) && (item.reference_photo === null || isChecklistPhoto(item.reference_photo)))
}

/**
 * Whether a home is ready for an arrival, from the stored status of the turnover before it (#2091):
 * Ready once it is done, with a shortage when its checklist flagged one; Not cleaned yet while it is open,
 * `urgent` from two hours before the guests arrive, the same window as the hosts' warning.
 */
export interface TurnoverReadiness {
  state: 'ready' | 'not_cleaned'
  /** "Ready", "Ready · shortage flagged", "Not cleaned yet". */
  label: string
  shortage: boolean
  urgent: boolean
  /** Whether the cleaner has accepted the clean (#2091 section 8); true once it is done. */
  confirmed: boolean
  task_id: string
}

export const READINESS_WARNING_MS = 2 * 3_600_000

export interface StoredTurnover { task_id: string; status: string; short: number; confirmed: number; host_held: number; cleaner: string | null }

export function turnoverReadiness(stored: StoredTurnover | null, arrivesAt: string, now: Date, locale: string = 'en'): TurnoverReadiness | null {
  if (!stored || (stored.status !== 'done' && stored.status !== 'open')) return null
  if (stored.status === 'done') {
    const shortage = stored.short === 1
    return { state: 'ready', label: shortage ? platformText(locale, 'cms_metadata.today.ready_shortage_flagged') : platformText(locale, 'cms_metadata.stay.ready'), shortage, urgent: false, confirmed: true, task_id: stored.task_id }
  }
  const confirmed = stored.confirmed === 1
  const cleaner = stored.cleaner?.trim().split(/\s+/)[0] ?? null
  return { state: 'not_cleaned', label: stored.host_held === 1 ? platformText(locale, 'cms_metadata.today.not_cleaned_yet') : confirmed ? platformText(locale, 'cms_metadata.today.not_cleaned_yet_cleaner_confirmed', { cleaner: cleaner ?? platformText(locale, 'cms_metadata.registry.cleaner_8fdf1a') }) : platformText(locale, 'cms_metadata.today.not_cleaned_yet_no_cleaner_confirmed'), shortage: false,
    urgent: now.getTime() >= Date.parse(arrivesAt) - READINESS_WARNING_MS, confirmed, task_id: stored.task_id }
}

export function stayReadinessPhase(startsAt: string, localDay: string, checkoutDay: string, now: Date): 'before' | 'after' | null {
  if (localDay >= checkoutDay) return 'after'
  const hasArrived = startsAt.length === 10 ? localDay >= startsAt : now.getTime() >= Date.parse(startsAt)
  return hasArrived ? null : 'before'
}

export function isTurnoverReadiness(value: unknown): value is TurnoverReadiness {
  return isRecord(value) && (value.state === 'ready' || value.state === 'not_cleaned') && isText(value.label)
    && typeof value.shortage === 'boolean' && typeof value.urgent === 'boolean' && typeof value.confirmed === 'boolean' && isText(value.task_id)
}
