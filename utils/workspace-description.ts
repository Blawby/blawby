import { z } from 'zod'
import { dashboardPresentationSchema, dashboardDocumentReferenceSchema } from '~/shared/dashboard-presentation-contract'
import { hasCompletedWebsiteSetup } from '~/shared/onboarding-flow'
import { platformText } from '~/shared/platform-locales'
import { isLegalPractice } from '~/utils/site-routing'
import { isOrganizationWideRole } from '~/utils/organization-access'

const length = z.number().finite().positive()
const weight = z.union([z.literal(400), z.literal(600)])
const navigationSchema = z.object({
  label: z.string().min(1), height: length, icon_size: length, gap: z.number().nonnegative(),
  font_family: z.enum(['Poppins', 'Jost']), font_size: length, font_weight: weight, selected_font_weight: weight,
  badge_size: length, badge_error_size: length, badge_offset_x: z.number().finite(), badge_offset_y: z.number().finite(),
  border_width: z.number().finite().nonnegative(), unread_label: z.string().min(1), unread_unavailable_label: z.string().min(1),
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
  sections: z.array(z.object({ indicator: z.literal('unread_conversations').optional(), id: z.string().min(1), label: z.string().min(1), icon: z.string().min(1), symbol: z.string().min(1), to: z.string().startsWith('/dashboard/'), document: dashboardDocumentReferenceSchema })).min(1),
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
