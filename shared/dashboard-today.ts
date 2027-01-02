import { platformText } from '~/shared/platform-locales'
import { z } from 'zod/mini'
import './zod'
import type { AgendaItem } from '~/server/utils/dashboard-agenda'
import { formatTimestamp, localDateAt } from '~/utils/timezone'
import { addLocalDays } from './calendar-date'
import type { TaskPerson } from '~/server/domain/tasks'

/** One of the visits a guest account has booked, as the account's Today lists it. The business's Today is `TodayItem`. */
export const todayCardSchema = z.object({
  id: z.string(), to: z.string(), eyebrow: z.string(), headline: z.string(), description: z.nullable(z.string()),
  image_url: z.nullable(z.string()), image_icon: z.string(),
})
export type TodayCard = z.infer<typeof todayCardSchema>
export const todayFeedSchema = z.object({ cards: z.array(todayCardSchema), resolved_at: z.string() })
export type TodayFeedPayload = z.infer<typeof todayFeedSchema>

/** A guest account's visit as a Today card. */
export function agendaToTodayCard(item: AgendaItem, input: { resolved_at: string; locale?: string }): TodayCard {
  const locale = input.locale ?? 'en'
  if (item.kind !== 'booking' && item.kind !== 'stay') throw new Error('Today cards require a booking or stay')
  if (!item.to) throw new Error('A guest visit has no conversation link')
  const referenceDay = localDateAt(new Date(input.resolved_at), item.timezone)
  const distance = Math.round((Date.parse(`${item.day_key}T00:00:00Z`) - Date.parse(`${referenceDay}T00:00:00Z`)) / 86_400_000)
  const when = distance <= 0 ? platformText(locale, 'cms_metadata.today.today') : distance === 1 ? platformText(locale, 'cms_metadata.today.tomorrow') : platformText(locale, 'cms_metadata.today.in_count_days', { count: distance })
  const guests = item.party_size && item.party_size > 0 ? platformText(locale, 'cms_metadata.stay.value_guest_value_guests', { count: item.party_size, value: item.party_size }) : ''
  return {
    id: item.id, to: item.to,
    eyebrow: item.stay_moment === 'current' ? platformText(locale, 'cms_metadata.today.currently_hosting') : !item.starts_at.includes('T') ? platformText(locale, 'cms_metadata.today.time_not_set') : formatTimestamp(item.starts_at, locale, item.timezone, { hour: 'numeric', minute: '2-digit' }),
    headline: guests ? platformText(locale, 'cms_metadata.today.title_when_for_guests', { title: item.title, when, guests }) : platformText(locale, 'cms_metadata.today.title_when', { title: item.title, when }),
    description: [...new Set([item.subtitle, item.location_title].filter((part): part is string => !!part && part !== item.title))].join(' · ') || null,
    image_url: item.resource_image_url, image_icon: item.kind === 'booking' ? 'i-lucide-ticket' : 'i-lucide-house',
  }
}

/** How far ahead the business's Upcoming reads its reservations, and so how far ahead a booked client is offered a welcome. */
export const UPCOMING_RESERVATION_DAYS = 30

export type TodayRange = 'today' | 'upcoming'

/** Which civil dates a booking contributes to the business's reservation count. */
export function todayIncludesBookingDay(day: string, today: string, range: TodayRange) {
  return range === 'today' ? day === today : day > today && day <= addLocalDays(today, UPCOMING_RESERVATION_DAYS)
}

export const todayCountKeys = {
  reservation: { today: 'cms_metadata.today.count_reservation_count_reservations', upcoming: 'cms_metadata.today.count_upcoming_reservation_count_upcoming_reservations' },
  consultation: { today: 'cms_metadata.today.count_consultation_count_consultations', upcoming: 'cms_metadata.today.count_upcoming_consultation_count_upcoming_consultations' },
  class: { today: 'cms_metadata.today.count_class_count_classes', upcoming: 'cms_metadata.today.count_upcoming_class_count_upcoming_classes' },
  clean: { today: 'cms_metadata.today.count_cleaning_job_count_cleaning_jobs', upcoming: 'cms_metadata.today.count_upcoming_cleaning_job_count_upcoming_cleaning_jobs' },
  follow_up: { today: 'cms_metadata.today.count_follow_up_count_follow_ups', upcoming: 'cms_metadata.today.count_upcoming_follow_up_count_upcoming_follow_ups' },
  request: { today: 'cms_metadata.today.count_request_count_requests', upcoming: 'cms_metadata.today.count_upcoming_request_count_upcoming_requests' },
  change: { today: 'cms_metadata.today.count_change_request_count_change_requests', upcoming: 'cms_metadata.today.count_upcoming_change_request_count_upcoming_change_requests' },
  task: { today: 'cms_metadata.today.count_task_count_tasks', upcoming: 'cms_metadata.today.count_upcoming_task_count_upcoming_tasks' },
  payment: { today: 'cms_metadata.today.count_payment_to_collect_count_payments_to_collect', upcoming: 'cms_metadata.today.count_upcoming_payment_to_collect_count_upcoming_payments_to_collect' },
  listing_issue: { today: 'cms_metadata.today.count_listing_issue_count_listing_issues', upcoming: 'cms_metadata.today.count_listing_issue_count_listing_issues' },
} as const

export type TodayCategory = keyof typeof todayCountKeys
export const isTodayCategory = (value: unknown): value is TodayCategory => typeof value === 'string' && Object.hasOwn(todayCountKeys, value)

export function workspaceTodayPath(slug: string, range: TodayRange, category?: TodayCategory) {
  const query = new URLSearchParams()
  if (range === 'upcoming') query.set('range', range)
  if (category) query.set('category', category)
  return `/dashboard/${encodeURIComponent(slug)}${query.size ? `?${query}` : ''}`
}

export type TodayHeadingPart = { text: string; category?: TodayCategory }
export type TodayHeadingSection = { id: string; title: string | null; count: number; parts?: TodayHeadingPart[] }

/** Business Today tiles supported by released native clients. */
export type TodayIcon = 'i-lucide-house' | 'i-lucide-ticket' | 'i-lucide-scale' | 'i-lucide-utensils'
  | 'i-lucide-calendar-check' | 'i-lucide-list-checks' | 'i-lucide-credit-card' | 'i-lucide-package'
/** What a card's action row ends in: what tapping it does. */
export type TodayGlyph = TodayIcon | 'i-lucide-messages-square' | 'i-lucide-pencil' | 'i-lucide-star' | 'i-lucide-brush-cleaning' | 'i-lucide-wrench' | 'i-lucide-circle-check'
const PRODUCT_TODAY_ICONS: Record<string, TodayIcon> = { stay: 'i-lucide-house', experience: 'i-lucide-ticket', service: 'i-lucide-scale', table: 'i-lucide-utensils', dish: 'i-lucide-utensils' }
export const todayIcon = (kind: string | null): TodayIcon => (kind && PRODUCT_TODAY_ICONS[kind]) || 'i-lucide-calendar-check'

/** Who and how many, as a card names them: "Eva’s group of 4", "Ana", "a group of 2", "a guest"; at a law firm, "a client". */
export function guestGroup(name: string | null, party: number, locale: string = 'en', legal = false): string {
  const first = name?.trim().split(/\s+/)[0] || null
  if (!first) return party === 1 ? platformText(locale, legal ? 'cms_metadata.today.a_client' : 'cms_metadata.today.a_guest') : platformText(locale, 'cms_metadata.today.a_group_of_count', { count: party })
  return party > 1 ? platformText(locale, 'cms_metadata.today.name_s_group_of_count', { name: first, count: party }) : first
}

/**
 * One card on the business's Today or Upcoming, in Airbnb's order: when, once;
 * the picture of what was booked; one sentence with who and how many; where,
 * with the money for an owner or admin; then the two-line action. The card
 * opens the conversation about that booking or job. Every string is formatted
 * on the server; web and the app draw it as it comes.
 */
export interface TodayDestination {
  native: string
  title: string
  query: Record<string, string>
}

export interface TodayItem {
  /** `booking:<id>`, `arrival:<id>`, `departure:<id>`, `class:<session>`, `task:<id>`. */
  id: string
  /** "3:00 PM" today; "Oct 26 – 29" for a stay on Upcoming; "Thu, Nov 20 · 10:30 AM" for a visit on Upcoming; none for setup or an undated task. */
  when: string | null
  /** The home's or offering's own picture; a table's location. */
  image_url: string | null
  /** Who the card is about, drawn in a circle in place of that picture: their own photo, or the initial of their name. */
  guest: { image_url: string | null; initial: string } | null
  /** The small round tile drawn instead when there is no picture. */
  icon: TodayIcon
  /** "Eva’s group of 4 checks in", "Pottery wheel class for 6", "Clean up after Parity’s group of 2". */
  headline: string
  /** "Ao Nang Pool Villa · $1,240 paid", "Family law · Online · free". */
  line: string | null
  /** "Say hello to your guest", with the glyph of what the tap does at the row's end. */
  action: { title: string; detail: string; icon: TodayGlyph }
  /** The conversation, its record, or the editor that finishes a setup step. */
  to: string | null
  destination: TodayDestination | null
  /** The welcome the conversation opens with, for the owner to review and send. */
  draft: string | null
  /** A task someone added closes from its card: POST `{}` to this path. */
  done: { path: string } | null
  claim?: { path: string; version: number; label: string }
  /** A suggestion the reader can turn down: POST `{}` to this path. */
  dismiss?: { path: string; label: string }
}

export const announcementDismissPath = (organizationId: string) => `/api/organizations/${encodeURIComponent(organizationId)}/announcement/dismiss`

/** GET /api/dashboard/today: one list for the person looking, in the order the day happens. */
export interface BusinessToday {
  /** "You have 2 reservations and 1 request"; "Nothing needs you today". */
  title: string
  cards: TodayItem[]
  /** Who an owner or admin can give a task to; empty for a member. */
  assignees: TaskPerson[]
  claim_options?: { roles: Array<{ value: string; label: string }>; listings: Array<{ listing_id: string; label: string }> }
  resolved_at: string
  actions: { add_task: boolean; add_stay: boolean }
  /** The homes installed native clients draw, on the native response only. */
  home_context?: { homes: import('~/server/domain/stays').StayHome[]; manage: boolean }
  website: { address: string; preview_url: string; preview_label: string; status_label: string;
    action: { type: 'publish' | 'visit'; label: string; to: string } } | null
}
