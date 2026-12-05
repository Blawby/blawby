import { HTTPError, type H3Event } from 'nitro'
import { accountAvailabilityPath, accountScreenReference } from '~/shared/account-screen'
import { calendarSettingsLink, calendarSettingsQuery, CALENDAR_SETTINGS_LEAVES } from '~/shared/calendar-settings'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { INTEGRATION_SCOPES } from '~/shared/organization-settings'
import { integrationDefinition } from '~/shared/integrations'
import { offer, offerActionLabel, offerDestination } from '~/shared/offers'
import { hoursSummary } from '~/shared/availability-settings'
import { platformText } from '~/shared/platform-locales'
import { parseOpeningHours, parseSpecialHours, weeklyHoursForEditing } from '~/shared/reservation-hours'
import { WEEK_ROWS, dayHoursSummary } from '~/lib/components/workspace/location/hours'
import { isValidCalendarDate, TIMEZONE_OPTIONS, timezoneLabel } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'
import { rolesAllowing, roleMatchesSql } from '~/utils/organization-access'
import { prepareOrganizationPlan } from './billing-access'
import { getPlanEntitlements } from './billing-entitlements'
import { applicationLocale } from './localization'
import { readDashboardMemberResources } from './dashboard-context'
import { prepareDashboardLocationOverview } from './dashboard-editor-resources'
import { calendarCoverageQuery } from '~/server/domain/member-scheduling'
import { calendarConnectionQuery, calendarSettingsFromRows } from './google-calendar'
import { BATCH_VIEWER, isOrganizationWideRole, roleAllows } from './member-access'
import { oncePerRequest } from './request-scope'

export async function readDashboardCalendarSettings(event: H3Event, path: string, requestedOrg?: unknown) {
  const locale = applicationLocale(event)
  const text = (key: string) => platformText(locale, `cms.${key}`)
  if (!path.startsWith('/dashboard/')) throw new HTTPError({ statusCode: 404, message: 'Calendar settings were not found' })
  const url = new URL(path, event.url.origin)
  const alias = /^\/dashboard\/([a-zA-Z0-9_-]+)\/integrations\/google-calendar$/.exec(url.pathname)
  const match = alias ?? /^\/dashboard\/([a-zA-Z0-9_-]+)\/calendar\/settings(\/.*)?$/.exec(url.pathname)
  if (!match || url.origin !== event.url.origin || url.hash) throw new HTTPError({ statusCode: 404, message: 'Calendar settings were not found' })
  const slug = match[1]!
  const section = alias ? '/availability/google-calendar' : match[2] ?? ''
  const scope = Object.fromEntries(calendarSettingsQuery(Object.fromEntries(url.searchParams)))
  if (requestedOrg !== undefined && requestedOrg !== slug || ['location_id', 'settings_location_id'].some(key => url.searchParams.getAll(key).length > 1
    || url.searchParams.has(key) && !scope[key]) || scope.settings_location_id && scope.location_id && scope.settings_location_id !== scope.location_id) {
    throw new HTTPError({ statusCode: 400, message: 'Choose one matching workspace and calendar location' })
  }
  if (scope.calendar_day && !isValidCalendarDate(scope.calendar_day)) throw new HTTPError({ statusCode: 400, message: 'Choose a valid calendar date' })
  if (!['', '/availability', '/availability/hours', '/availability/google-calendar',
    ...CALENDAR_SETTINGS_LEAVES.map(leaf => '/availability/hours/' + leaf)].includes(section)) {
    throw new HTTPError({ statusCode: 404, message: 'Calendar settings were not found' })
  }
  const result = await oncePerRequest(event, `business-calendar-settings:${slug}:${JSON.stringify(scope)}`, async () => {
    const locationId = scope.settings_location_id ?? scope.location_id
    const locationPlan = locationId ? prepareDashboardLocationOverview({ id: locationId }) : null
    const managedOrg = { sql: `CASE WHEN ${BATCH_VIEWER.organizationWide} = 1 THEN ${BATCH_VIEWER.organization} END` }
    const plan = prepareOrganizationPlan(managedOrg)
    const locationQueries = locationPlan?.queries ?? []
    const { rows, organization } = await readDashboardMemberResources(event, { slug }, [
      ...locationQueries, plan.query, calendarConnectionQuery(managedOrg),
      calendarCoverageQuery({ organization: managedOrg.sql, user: BATCH_VIEWER.user,
        admin: roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ members: ['read'] })) }),
    ])
    const location = locationPlan?.read(rows.slice(0, locationQueries.length), organization)
    const loc = location?.location.location
    const wide = isOrganizationWideRole(organization.role)
    const personal = await roleAllows({ ...organization, permissions: { scheduling: ['own'] } })
    const link = (suffix = '') => calendarSettingsLink(slug, scope, suffix)
    const screen = (title: string, rows: CatalogRow[] = []): CatalogScreenDocument => ({
      title, rows, fields: [], presentation: dashboardPresentation,
    })
    const availability = link('/availability')
    const returnQuery = calendarSettingsQuery(scope)
    const originDay = returnQuery.get('calendar_day')
    returnQuery.delete('calendar_day')
    returnQuery.delete('settings_location_id')
    const back_to = `/dashboard/${encodeURIComponent(slug)}/calendar${originDay ? '/' + originDay : ''}${returnQuery.size ? '?' + returnQuery : ''}`
    const hours = loc ? parseOpeningHours(loc.opening_hours) : null
    const weeklyHours = weeklyHoursForEditing(hours)
    const profile = accountAvailabilityPath(organization.id)
    const docs: Record<string, CatalogScreenDocument> = {
      '': { ...screen(text('settings'), [{ id: 'availability', label: text('availability'), icon: 'i-lucide-calendar-clock', symbol: 'calendar.badge.clock', ...availability }]),
        auto_open: availability.to, back_to, back_label: text('done') },
      '/availability': { ...screen(text('availability'), [
        ...(loc ? [{ id: 'hours', label: text('hours'), icon: 'i-lucide-clock', symbol: 'clock', summary: hoursSummary(hours), ...link('/availability/hours') }] : []),
        ...(personal ? [{ id: 'your-availability', label: 'Profile & availability', icon: 'i-lucide-calendar-clock', symbol: 'calendar.badge.clock',
          to: profile + '?' + new URLSearchParams({ calendar_return: availability.to }), document: accountScreenReference(profile, availability.to) }] : []),
        ...(wide ? [{ id: 'google-calendar', label: 'Google Calendar', icon: 'i-logos-google-calendar', symbol: 'calendar', ...link('/availability/google-calendar') }] : []),
      ]), back_to: link().to },
    }
    if (loc) {
      const updatedAt = loc.updated_at
      if (typeof updatedAt !== 'string' || !updatedAt.trim()) throw new Error('The location hours revision could not be read')
      const base = '/availability/hours'
      const timezone = link(base + '/timezone')
      const hoursIndex = link(base).to
      docs[base] = { ...screen(text('hours'), [
        { id: 'timezone', group: 'timezone', label: text('timezone'), icon: 'i-lucide-globe-2', symbol: 'globe', summary: timezoneLabel(loc.timezone), ...timezone },
        ...WEEK_ROWS.map(day => ({ id: day.slug, group: 'week', label: text(day.slug), summary: dayHoursSummary(weeklyHours, day.value, locale), ...link(base + '/' + day.slug) })),
      ]), back_to: availability.to, auto_open: timezone.to, groups: [{ id: 'timezone', label: '' }, { id: 'week', label: text('regular_opening_hours') }] }
      const fields = {
        location_id: loc.id, updated_at: updatedAt, timezone: loc.timezone, opening_hours: hours, special_hours: parseSpecialHours(loc.special_hours),
        path: `/api/dashboard/locations/${encodeURIComponent(loc.id)}?${new URLSearchParams({ org: slug, editor: '1' })}`,
      }
      docs[base + '/timezone'] = { ...screen(text('timezone')), back_to: hoursIndex, save_label: text('save'), cancel_label: text('cancel'), location_hours: {
        ...fields, kind: 'timezone', labels: { input: 'Time zone', placeholder: text('choose_a_city'), search: 'Search by city, e.g. Bangkok' },
        options: [...new Set([loc.timezone, ...TIMEZONE_OPTIONS])].map(value => ({ value, label: timezoneLabel(value) })),
      } }
      for (const day of WEEK_ROWS) docs[base + '/' + day.slug] = { ...screen(text(day.slug)), back_to: hoursIndex, save_label: text('save'), cancel_label: text('cancel'), location_hours: {
        ...fields, opening_hours: weeklyHours, kind: 'weekly', weekday: day.value, default_start: '09:00', default_end: '17:00', second_start: '18:00', second_end: '22:00',
        labels: { open: platformText(locale, 'cms_semantics.business_open'), closed: platformText(locale, 'cms_semantics.business_closed'), all_day: text('open_24_hours'), remove_all_day: text('remove_open_24_hours'), start: text('opens_at'), end: text('closes_at'),
          remove: text('remove_this_opening_period'), overnight: text('closes_after_midnight_the_following_day'), add: text('add_hours') },
      } }
    }
    if (wide) {
      const api_path = `/api/organizations/${encodeURIComponent(organization.id)}/integrations/google-calendar`
      const google = '/availability/google-calendar'
      const googleScreen = { ...screen('Google Calendar sync'), back_to: availability.to, lead: integrationDefinition('google-calendar').purpose }
      try {
        const account = calendarSettingsFromRows(rows.slice(locationQueries.length + 1))
        const entitled = getPlanEntitlements(plan.read(rows[locationQueries.length]!, organization.id)).calendar_sync === true
        const canManageBilling = await roleAllows({ ...organization, permissions: { billing: ['update'] } })
        docs[google] = {
          ...googleScreen,
          organization_calendar: {
            ...account, entitled, api_path, scopes: [...INTEGRATION_SCOPES['google-calendar']],
            ...(account.calendar ? { calendar_link: `https://calendar.google.com/calendar/u/0/r?cid=${btoa(account.calendar.calendar_id).replace(/=+$/, '')}` } : {}),
            authorization_path: `/api/dashboard/connection-authorization?${new URLSearchParams({ org: slug })}`,
            ...(canManageBilling ? { billing_to: offerDestination(offer('calendar_sync', locale), `/dashboard/${encodeURIComponent(slug)}`) } : {}),
            labels: { retry: 'Retry', connect: 'Connect Google Calendar', disconnect: 'Disconnect Google Calendar',
              disconnect_confirmation: 'Disconnect Google Calendar from this workspace?', cancel: text('cancel'), failure: text('google_calendar_could_not_be_updated'), billing: offerActionLabel(offer('calendar_sync', locale), locale),
              ...(!entitled && !canManageBilling && (!account.calendar || account.calendar.status === 'disabled') ? { locked: platformText(locale, 'cms.an_owner_of_value_1_can_turn_this_on_from_plan_and', { value_1: organization.name }) } : {}),
              checking: 'Check for conflicts', bookings: 'Add bookings to', disconnecting: 'Disconnecting…',
              coverage: account.coverage ? `${account.coverage.checking} of ${account.coverage.members} team members checking their calendar` : 'Team members checking their calendar',
              conflict_detail: 'Times someone is busy in Google Calendar can’t be booked with them. Only busy times are read, never what an event is. Each member turns this on under My account → Google Calendar sync.',
              bookings_detail: 'Every booking appears here with the guest’s name. It updates when a booking moves and disappears when it’s cancelled.' },
          },
        }
      } catch (cause) {
        docs[google] = { ...googleScreen, issues: [{ group: 'google-calendar', title: 'Google Calendar could not be loaded',
          detail: getErrorMessage(cause, 'The calendar connection could not be read.') }] }
      }
    }
    return { documents: docs, location_editor: location ?? null }
  })
  const document = result.documents[section]
  if (!document) throw new HTTPError({ statusCode: 404, message: 'Calendar settings were not found for this workspace and location' })
  const shown = alias ? { ...document, back_to: `/dashboard/${encodeURIComponent(slug)}/integrations` } : document
  return { ...result, documents: alias ? { ...result.documents, [section]: shown } : result.documents, document: shown }
}
