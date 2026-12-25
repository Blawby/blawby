import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { parseOpeningHours, parseSpecialHours, weeklyHoursForEditing } from '~/shared/reservation-hours'
import { WEEK_ROWS, dayHoursSummary } from '~/lib/components/workspace/location/hours'
import { timezoneLabel } from '~/utils/timezone'
import { TIMEZONE_OPTIONS } from '~/utils/timezone-options'

type Link = Pick<CatalogRow, 'to' | 'document'>
interface HoursLocation { id: string; timezone: string; updated_at?: unknown; opening_hours: unknown; special_hours: unknown }

/**
 * A location's regular hours: the index of its time zone and seven weekdays, and the leaf that edits each.
 * The location's own screens and the calendar's availability settings are both these documents; `link` names
 * where a leaf lives on each, `suffix` being `/timezone` or a weekday's slug, and `back_to` is the index the leaves return to.
 */
export function locationHoursScreens(input: { locale: string; slug: string; loc: HoursLocation; link(suffix: `/${string}`): Link; back_to: string; index_back_to: string }) {
  const { locale, loc } = input
  const text = (key: string) => platformText(locale, `cms.${key}`)
  const hours = parseOpeningHours(loc.opening_hours)
  const weeklyHours = weeklyHoursForEditing(hours)
  const updatedAt = loc.updated_at
  if (typeof updatedAt !== 'string' || !updatedAt.trim()) throw new Error('The location hours revision could not be read')
  const screen = (title: string, rows: CatalogRow[] = []): CatalogScreenDocument => ({ title, rows, fields: [], presentation: dashboardPresentation })
  const timezone = input.link('/timezone')
  const fields = {
    location_id: loc.id, updated_at: updatedAt, timezone: loc.timezone, opening_hours: hours, special_hours: parseSpecialHours(loc.special_hours),
    path: `/api/dashboard/locations/${encodeURIComponent(loc.id)}?${new URLSearchParams({ org: input.slug, editor: '1' })}`,
  }
  const leaf = (title: string, location_hours: NonNullable<CatalogScreenDocument['location_hours']>): CatalogScreenDocument =>
    ({ ...screen(title), back_to: input.back_to, save_label: text('save'), cancel_label: text('cancel'), location_hours })
  return {
    hours,
    index: {
      ...screen(text('hours'), [
        { id: 'timezone', group: 'timezone', label: text('timezone'), icon: 'i-lucide-globe-2', symbol: 'globe', summary: timezoneLabel(loc.timezone), ...timezone },
        ...WEEK_ROWS.map(day => ({ id: day.slug, group: 'week', label: text(day.slug), summary: dayHoursSummary(weeklyHours, day.value, locale) || text('not_set'), ...input.link(`/${day.slug}`) })),
        // Cleared hours read Not set, rather than closed every day.
        ...hours ? [{ id: 'clear-hours', group: 'clear', label: text('clear_hours'), icon: 'i-lucide-eraser',
          action: { kind: 'request' as const, label: text('clear_hours'), requests: [{ path: fields.path, method: 'PATCH' as const, body: { opening_hours: null, updated_at: updatedAt } }] } }] : [],
      ]),
      back_to: input.index_back_to, auto_open: timezone.to, groups: [{ id: 'timezone', label: '' }, { id: 'week', label: text('regular_opening_hours') }, { id: 'clear', label: '' }],
    } satisfies CatalogScreenDocument,
    /** The one leaf a request opens, built alone: the time zone list formats every zone it offers. */
    leaf(suffix: string): CatalogScreenDocument | undefined {
      if (suffix === '/timezone') return leaf(text('timezone'), { ...fields, kind: 'timezone', labels: { input: 'Time zone', placeholder: text('choose_a_city'), search: 'Search by city, e.g. Bangkok' },
        options: [...new Set([loc.timezone, ...TIMEZONE_OPTIONS])].map(value => ({ value, label: timezoneLabel(value) })) })
      const day = WEEK_ROWS.find(row => '/' + row.slug === suffix)
      return day && leaf(text(day.slug), {
        ...fields, opening_hours: weeklyHours, kind: 'weekly', weekday: day.value, default_start: '09:00', default_end: '17:00', second_start: '18:00', second_end: '22:00',
        labels: { open: platformText(locale, 'cms_semantics.business_open'), closed: platformText(locale, 'cms_semantics.business_closed'), all_day: text('open_24_hours'), remove_all_day: text('remove_open_24_hours'),
          start: text('opens_at'), end: text('closes_at'), remove: text('remove_this_opening_period'), overnight: text('closes_after_midnight_the_following_day'), add: text('add_hours') },
      })
    },
  }
}
