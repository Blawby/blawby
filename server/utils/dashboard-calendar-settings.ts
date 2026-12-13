import { HTTPError, type H3Event } from 'nitro'
import { accountAvailabilityPath, accountScreenReference } from '~/shared/account-screen'
import { calendarSettingsLink, calendarSettingsQuery, CALENDAR_SETTINGS_LEAVES } from '~/shared/calendar-settings'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { INTEGRATION_SCOPES } from '~/shared/organization-settings'
import { integrationDefinition } from '~/shared/integrations'
import { offer, offerDestination, offerRow } from '~/shared/offers'
import { hoursSummary } from '~/shared/availability-settings'
import { platformText } from '~/shared/platform-locales'
import { parseOpeningHours } from '~/shared/reservation-hours'
import { formatCalendarDate, isValidCalendarDate } from '~/utils/timezone'
import { rolesAllowing, roleMatchesSql } from '~/utils/organization-access'
import { prepareOrganizationPlan } from './billing-access'
import { getPlanEntitlements } from './billing-entitlements'
import { applicationLocale } from './localization'
import { readMemberPane, type MemberPane } from './dashboard-context'
import { prepareDashboardLocationOverview } from './dashboard-editor-resources'
import { locationHoursScreens } from './location-hours-screen'
import { calendarCoverageQuery } from '~/server/domain/member-scheduling'
import { calendarConnectionQuery, calendarSettingsFromRows } from './google-calendar'
import { BATCH_VIEWER, isOrganizationWideRole, roleAllows } from './member-access'

export async function readDashboardCalendarSettings(event: H3Event, path: string, requestedOrg?: unknown) {
  return { document: await readMemberPane(event, calendarSettingsPane(event, path, requestedOrg)) }
}

/** A calendar settings screen: its statements under the viewer's membership, and the screen its section draws from their rows. */
export function calendarSettingsPane(event: H3Event, path: string, requestedOrg?: unknown): MemberPane<CatalogScreenDocument> {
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
    const locationId = scope.settings_location_id ?? scope.location_id
    const locationPlan = locationId ? prepareDashboardLocationOverview({ id: locationId }) : null
    const managedOrg = { sql: `CASE WHEN ${BATCH_VIEWER.organizationWide} = 1 THEN ${BATCH_VIEWER.organization} END` }
    const plan = prepareOrganizationPlan(managedOrg)
    const locationQueries = locationPlan?.queries ?? []
    const statements = [
      ...locationQueries, plan.query, calendarConnectionQuery(managedOrg),
      calendarCoverageQuery({ organization: managedOrg.sql, user: BATCH_VIEWER.user,
        admin: roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ members: ['read'] })) }),
    ]
    // Settings opens Availability beside it, its one row.
    return { slug, statements, ...section === '' ? { opens: calendarSettingsLink(slug, scope, '/availability').to } : {}, read: async ({ rows, organization }) => {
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
    const profile = accountAvailabilityPath(organization.id)
    // Each section is built only when it is the one opened.
    const docs: Record<string, () => CatalogScreenDocument | Promise<CatalogScreenDocument>> = {
      '': () => ({ ...screen(text('settings'), [{ id: 'availability', label: text('availability'), icon: 'i-lucide-calendar-clock', symbol: 'calendar.badge.clock', ...availability }]),
        auto_open: availability.to, back_to, back_label: text('done') }),
      '/availability': () => ({ ...screen(text('availability'), [
        ...(loc ? [{ id: 'hours', label: text('hours'), icon: 'i-lucide-clock', symbol: 'clock', summary: hoursSummary(hours, locale), ...link('/availability/hours') }] : []),
        ...(personal ? [{ id: 'your-availability', label: 'Profile & availability', icon: 'i-lucide-calendar-clock', symbol: 'calendar.badge.clock',
          to: profile + '?' + new URLSearchParams({ calendar_return: availability.to }), document: accountScreenReference(profile, availability.to) }] : []),
        ...(wide ? [{ id: 'google-calendar', label: 'Google Calendar', icon: 'i-logos-google-calendar', symbol: 'calendar', ...link('/availability/google-calendar') }] : []),
      ]), back_to: link().to }),
    }
    if (loc) {
      const base = '/availability/hours'
      const screens = locationHoursScreens({ locale, slug, loc, link: suffix => link(base + suffix), back_to: link(base).to, index_back_to: availability.to })
      docs[base] = () => screens.index
      for (const leaf of CALENDAR_SETTINGS_LEAVES) docs[`${base}/${leaf}`] = () => screens.leaf(`/${leaf}`)!
    }
    if (wide) {
      const api_path = `/api/organizations/${encodeURIComponent(organization.id)}/integrations/google-calendar`
      const google = '/availability/google-calendar'
      const definition = integrationDefinition('google-calendar', locale)
      const googleScreen = { ...screen(definition.name), back_to: availability.to }
      docs[google] = async () => {
        const account = calendarSettingsFromRows(rows.slice(locationQueries.length + 1))
        const entitled = getPlanEntitlements(plan.read(rows[locationQueries.length]!, organization.id)).calendar_sync === true
        const canManageBilling = await roleAllows({ ...organization, permissions: { billing: ['update'] } })
        const unlocked = entitled || (account.calendar !== null && account.calendar.status !== 'disabled')
        const sync = offer('calendar_sync', locale)
        return {
          ...googleScreen,
          intro: { icon: definition.logo, title: definition.purpose,
            ...(!account.calendar || account.calendar.status === 'disabled' ? { heading: text('what_you_get') } : {}),
            rows: !account.calendar || account.calendar.status === 'disabled'
              ? definition.gains.map((gain, index) => ({ id: `gain:${index}`, label: gain.title, summary: gain.text, icon: gain.icon })) : [] },
          // What the sync brings, for a plan without it: the plan's owner gets the upgrade, anyone else the owner's name.
          rows: !unlocked && canManageBilling ? [offerRow(sync, locale, offerDestination(sync, `/dashboard/${encodeURIComponent(slug)}`))] : [],
          organization_calendar: {
            ...account, entitled, api_path, scopes: [...INTEGRATION_SCOPES['google-calendar']],
            ...(account.calendar ? { calendar_link: `https://calendar.google.com/calendar/u/0/r?cid=${btoa(account.calendar.calendar_id).replace(/=+$/, '')}` } : {}),
            authorization_path: `/api/dashboard/connection-authorization?${new URLSearchParams({ org: slug })}`,
            labels: { permission: definition.asks, retry: text('retry'), connect: text('connect_google_calendar'), disconnect: text('disconnect_google_calendar'),
              disconnect_confirmation: text('disconnect_google_calendar_from_this_workspace'), cancel: text('cancel'), failure: text('google_calendar_could_not_be_updated'),
              ...(!unlocked && !canManageBilling ? { locked: platformText(locale, 'cms.an_owner_of_value_1_can_turn_this_on_from_plan_and', { value_1: organization.name }) } : {}),
              ...(account.calendar ? { connected: platformText(locale, 'cms.connected_on_value_1', { value_1: formatCalendarDate(account.calendar.created_at.slice(0, 10), locale) }) } : {}),
              checking: text('check_for_conflicts'), bookings: text('add_bookings_to'), disconnecting: text('disconnecting'),
              coverage: account.coverage ? platformText(locale, 'cms.value_1_of_value_2_team_members_checking_their_calendar', { value_1: account.coverage.checking, value_2: account.coverage.members }) : text('team_members_checking_their_calendar'),
              conflict_detail: text('times_someone_is_busy_in_google_calendar_can_t_be_booked_with'),
              bookings_detail: text('every_booking_appears_here_with_the_guest_s_name_it_updates_when') },
          },
        }
      }
    }
    const build = docs[section]
    if (!build) throw new HTTPError({ statusCode: 404, message: 'Calendar settings were not found for this workspace and location' })
    const document = await build()
    return alias ? { ...document, back_to: `/dashboard/${encodeURIComponent(slug)}/integrations` } : document
  } }
}
