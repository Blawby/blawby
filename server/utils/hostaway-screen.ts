import { HTTPError, type H3Event } from 'nitro'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { readDashboardWorkspaceAccess } from '~/server/utils/dashboard-context-service'
import { roleAllows } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'

/** Every catalog message the Hostaway migration says; counts and names reach the client as markers it replaces. */
const MIGRATION_MESSAGES = [
  'cms.advance_notice',
  'cms.keep_this_home_s_minimum_stay_gap_nights_and_discounts',
  'cms.the_listings_you_chose_are_in_blawby',
  'cms.gap_nights_in_hostaway_empty_if_off',
  'cms.hostaway_does_not_share_gap_nights_copy_the_number_from_this_listing',
  'cms.add_your_airbnb_homes_first',
  'cms.blawby_home_for_value_1',
  'cms.check_airbnb_calendars',
  'cms.dates_still_needing_verification',
  'cms.discounts_value_1_weekly_value_2_monthly',
  'cms.from_hostaway',
  'cms.gap_nights_off',
  'cms.gap_nights_up_to_value_1',
  'cms.hostaway_account_id',
  'cms.hostaway_api_secret',
  'cms.in_hostaway_open_settings_hostaway_api_and_create_an_api_secret',
  'cms.matched_by_its_airbnb_listing',
  'cms.migrate_from_hostaway',
  'cms.minimum_stay_value_1_nights',
  'cms.move_value_1_changes',
  'cms.move_your_hostaway_rules_blocked_dates_and_stays_onto_your_blawby_homes',
  'cms.not_moving',
  'cms.now_in_blawby',
  'cms.occupied_dates_are_protected',
  'cms.open_airbnb_sync',
  'cms.open_hostaway_api_settings',
  'cms.read_hostaway',
  'cms.the_handover_needs_attention',
  'cms.the_migration_could_not_be_completed',
  'cms.value_1_dated_minimums_and_value_2_blocked_date_ranges_to_add',
  'cms.value_1_stays_to_add_value_2_already_here',
] as const

/** Moving from Hostaway: the screen reads and writes through the migration endpoints; the document says every word. */
export async function readHostawayScreen(event: H3Event, slug: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const context = await getDashboardContext(event, { organizationSlug: slug })
  const { organization } = context
  const { features } = await readDashboardWorkspaceAccess(event, context)
  if (!features.includes('stays') || !await roleAllows({ ...organization, permissions: { operations: ['update'] } })) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  const markers = { value_1: '§1§', value_2: '§2§', value_3: '§3§' }
  const messages = Object.fromEntries(MIGRATION_MESSAGES.map(key => [key, platformText(locale, key, markers)]))
  const base = `/dashboard/${encodeURIComponent(slug)}`
  return { title: messages['cms.migrate_from_hostaway']!, lead: messages['cms.move_your_hostaway_rules_blocked_dates_and_stays_onto_your_blawby_homes'], presentation: dashboardPresentation, fields: [], rows: [],
    hostaway_migration: { api_path: '/api/dashboard/stays/migration', airbnb_to: `${base}/integrations/airbnb`, messages,
      instructions_url: 'https://dashboard.hostaway.com/settings/hostaway-api' } }
}
