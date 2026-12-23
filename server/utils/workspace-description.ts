import { dashboardAppWords } from '~/shared/dashboard-app-words'
import { dashboardPresentation, type DashboardDocumentLink } from '~/shared/dashboard-presentation'
import { personalAgendaFilters, workspaceAgendaFilters } from '~/server/utils/agenda-layout'
import { businessCalendarDefaultLink } from '~/shared/business-calendar'
import type { CalendarCapabilities } from '~/shared/calendar-capabilities'
import { accountCalendarLink } from '~/shared/account-calendar'
import { inboxScreenLink } from '~/shared/inbox-screen'
import { workspaceMenuLink } from '~/shared/dashboard-menu'
import { catalogFilterLink } from '~/shared/catalog-screen'
import { ACCOUNT_MENU_PATH, ACCOUNT_SETTINGS_DESTINATION, accountScreenReference } from '~/shared/account-screen'
import { isOrganizationWideRole, rolesAllowing } from '~/utils/organization-access'
import { DASHBOARD_SCREENS } from '~/shared/dashboard-screens'
import { platformText } from '~/shared/platform-locales'
import { getVerticalLabel } from '~/utils/vertical-copy'
import { z } from 'zod'
import { dashboardPresentationSchema, dashboardDocumentReferenceSchema } from '~/shared/dashboard-presentation-contract'
import { hasCompletedWebsiteSetup } from '~/shared/onboarding-flow'
import { isLegalPractice } from '~/utils/site-routing'

const length = z.number().finite().positive()
const weight = z.union([z.literal(400), z.literal(600)])
const navigationSchema = z.object({
  label: z.string().min(1), height: length, icon_size: length, gap: z.number().nonnegative(),
  font_family: z.enum(['Poppins', 'Jost']), font_size: length, font_weight: weight, selected_font_weight: weight,
  badge_size: length, badge_error_size: length, badge_offset_x: z.number().finite(), badge_offset_y: z.number().finite(),
  border_width: z.number().finite().nonnegative(), today_work_label: z.string().min(1), unread_label: z.string().min(1), unread_unavailable_label: z.string().min(1),
})

/**
 * `icon` is the web's icon and `symbol` the app's SF Symbol, as Menu rows and calendar modes carry them.
 * A reader accepts any section id: a page loaded before a deploy, like an installed app, may be
 * sent a section added after it and must still read the rest.
 */
/** What the shell around every screen says and links: its wordmark, Back, Close and Search, the account link, the impersonation bar, what a pane says when its document could not be read, and what a failure line says when a request never reached the server. `{name}` is the reader in the account and impersonation labels and the screen in `load_failure_label`; `screen_names` names the screens that carry a name; `account_menu` is the account's Menu document, which search reads from an account screen. */
const chromeSchema = z.object({
  wordmark: z.string().min(1), home_label: z.string().min(1), back_label: z.string().min(1), close_label: z.string().min(1), more_label: z.string().min(1), search_label: z.string().min(1),
  account_label: z.string().includes('{name}'), account_to: z.string().startsWith('/dashboard/'), account_menu: z.string().startsWith('/api/'), mark: z.string().startsWith('/'), retry_label: z.string().min(1), impersonating_label: z.string().includes('{name}'), stop_impersonating_label: z.string().min(1),
  load_failure_label: z.string().includes('{name}'), page_failure_label: z.string().min(1), not_found_label: z.string().min(1), not_found_detail: z.string().min(1), businesses_label: z.string().min(1), unreachable_label: z.string().min(1), write_failure_label: z.string().min(1), empty_date_label: z.string().min(1), load_failure_image: z.string().startsWith('/'), offline: z.object({ status: z.string().min(1), title: z.string().min(1), detail: z.string().min(1), image: z.string().startsWith('/') }), screen_names: z.record(z.string(), z.string().min(1)),
})

export const workspaceDescriptionSchema = z.object({
  label: z.string().min(1),
  organization_name: z.optional(z.string().min(1)),
  presentation: dashboardPresentationSchema,
  navigation: navigationSchema,
  chrome: chromeSchema,
  sections: z.array(z.object({ indicator: z.enum(['unread_conversations', 'today_work']).optional(), id: z.string().min(1), label: z.string().min(1), icon: z.string().min(1), symbol: z.string().min(1), to: z.string().startsWith('/dashboard/'), document: dashboardDocumentReferenceSchema })).min(1),
})
export type WorkspaceDescription = z.infer<typeof workspaceDescriptionSchema>

export function locationIndexTitle(vertical: string | null, locale = 'en') {
  return platformText(locale, isLegalPractice(vertical) ? 'cms_metadata.menu.offices' : 'cms_metadata.menu.locations')
}

export function organizationLocationIndex<T>(organization: { vertical: string | null; role: string; onboarding_status: string }, locations: T[], locale = 'en') {
  return {
    success: true as const, title: locationIndexTitle(organization.vertical, locale),
    can_create: isOrganizationWideRole(organization.role) && hasCompletedWebsiteSetup(organization), locations,
  }
}

/**
 * What a workspace is, for whoever draws it: its business type's name and the
 * top-level sections this member has, in display order. The web dashboard's
 * tabs and the iOS app's tabs both read this, so a business type added here
 * appears in both without either keeping a list of its own.
 */
export const SECTIONS = {
  today: { icon: 'i-lucide-bookmark', symbol: 'bookmark', indicator: 'today_work' },
  calendar: { icon: 'i-lucide-calendar-days', symbol: 'calendar' },
  // Everything the organization offers, whatever its kind; Airbnb's Listings tab.
  catalog: { icon: 'i-lucide-layout-grid', symbol: 'square.grid.2x2' },
  messages: { icon: 'i-lucide-message-square', symbol: 'bubble.left', indicator: 'unread_conversations' },
  menu: { icon: 'i-lucide-menu', symbol: 'line.3.horizontal' },
} as const
type WorkspaceSectionId = keyof typeof SECTIONS

const productRoles = new Set<string>([...rolesAllowing({ products: ['read'] }), ...rolesAllowing({ products: ['assigned'] })])
const kitchenRoles = new Set<string>(rolesAllowing({ menu: ['read'] }))

/** Which catalog a member's roles open: the organization's products, a kitchen's menu, or none. */
export function catalogAccess(role: string): 'products' | 'menu' | 'none' {
  const roles = role.split(',').map(value => value.trim())
  return roles.some(value => productRoles.has(value)) ? 'products' : roles.some(value => kitchenRoles.has(value)) ? 'menu' : 'none'
}

function section(id: WorkspaceSectionId, destination: DashboardDocumentLink, locale: string): WorkspaceDescription['sections'][number] {
  return { id, ...SECTIONS[id], label: platformText(locale, `cms_metadata.workspace.${id}`), to: destination.to, document: destination.document }
}

function navigation(locale: string): WorkspaceDescription['navigation'] {
  return { label: platformText(locale, 'cms.dashboard'), height: 60, icon_size: 22, gap: 4,
  font_family: 'Poppins', font_size: 11, font_weight: 400, selected_font_weight: 600,
  badge_size: 8, badge_error_size: 12, badge_offset_x: 4, badge_offset_y: -2, border_width: 1,
    today_work_label: platformText(locale, 'cms_metadata.today.due_today'), unread_label: platformText(locale, 'cms.unread'), unread_unavailable_label: platformText(locale, 'cms.unread_messages_could_not_be_loaded'),
  }
}

function chrome(locale: string): WorkspaceDescription['chrome'] {
  return {
    wordmark: platformText(locale, 'cms.blawby'), home_label: platformText(locale, 'cms.blawby_dashboard'), back_label: platformText(locale, 'cms.back'),
    close_label: platformText(locale, 'cms.close'), more_label: platformText(locale, 'cms.more'), search_label: platformText(locale, 'cms.search'), retry_label: platformText(locale, 'cms.try_again'),
    account_label: platformText(locale, 'cms.account_value_1', { value_1: '{name}' }), account_to: ACCOUNT_SETTINGS_DESTINATION.to, account_menu: accountMenu!.endpoint, mark: '/platform/blawby.svg',
    impersonating_label: platformText(locale, 'cms.impersonating_content_1', { content_1: '{name}' }), stop_impersonating_label: platformText(locale, 'cms.stop_impersonating'),
    load_failure_label: platformText(locale, 'cms.value_1_could_not_be_loaded', { value_1: '{name}' }), page_failure_label: platformText(locale, 'cms.page_could_not_be_loaded'),
    not_found_label: platformText(locale, 'cms.page_not_found'), not_found_detail: platformText(locale, 'cms.page_not_found_detail'), businesses_label: platformText(locale, 'cms.your_businesses'),
    unreachable_label: platformText(locale, 'cms.blawby_couldn_t_be_reached_check_your_connection_then_try_again'),
    write_failure_label: platformText(locale, 'cms.dashboard_write_failed'), empty_date_label: platformText(locale, 'stay.add_date'),
    load_failure_image: '/images/empty-states/error.webp',
    offline: { ...dashboardAppWords(key => platformText(locale, 'cms.' + key)).offline, image: '/images/empty-states/offline.webp' },
    screen_names: Object.fromEntries(DASHBOARD_SCREENS.flatMap(screen => screen.name ? [[screen.name, screen.name.startsWith('cms.') ? platformText(locale, screen.name) : screen.name]] : [])),
  }
}

const accountMenu = accountScreenReference(ACCOUNT_MENU_PATH)
if (!accountMenu) throw new Error('The account Menu requires a screen document')

export function personalWorkspace(locale = 'en'): WorkspaceDescription {
  return { label: platformText(locale, 'cms.personal'), presentation: dashboardPresentation, navigation: navigation(locale), chrome: chrome(locale),
  sections: [
    section('today', personalAgendaFilters(locale)[0]!, locale),
    section('calendar', accountCalendarLink(), locale),
    section('messages', inboxScreenLink(null), locale),
    section('menu', { to: ACCOUNT_MENU_PATH, document: accountMenu! }, locale),
  ] }
}

/** The workspace's tabs are the member's own: Calendar only where their calendar has a view (`default_mode`), Catalog only where their role opens one. */
export function describeWorkspace(organization: { name: string; slug: string; vertical: string | null; role: string }, locale: string, calendarMode: CalendarCapabilities['default_mode']): WorkspaceDescription {
  const slug = organization.slug
  return {
    organization_name: organization.name, label: getVerticalLabel(organization.vertical, locale), presentation: dashboardPresentation, navigation: navigation(locale), chrome: chrome(locale),
    sections: [
      section('today', workspaceAgendaFilters(slug, locale)[0]!, locale),
      ...(calendarMode ? [section('calendar', businessCalendarDefaultLink(slug, calendarMode), locale)] : []),
      ...(catalogAccess(organization.role) === 'none' ? [] : [section('catalog', catalogFilterLink(slug), locale)]),
      section('messages', inboxScreenLink(slug), locale),
      section('menu', workspaceMenuLink(slug), locale),
    ],
  }
}
