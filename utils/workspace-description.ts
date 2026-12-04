import { z } from 'zod'
import { hasCompletedWebsiteSetup } from '~/shared/onboarding-flow'
import { isLegalPractice } from '~/utils/site-routing'
import { isOrganizationWideRole, rolesAllowing } from '~/utils/organization-access'
import { ALL_VERTICALS, getVerticalLabel } from '~/utils/vertical-copy'
import { platformText } from '~/shared/platform-locales'

/**
 * What a workspace is, for whoever draws it: its business type's name and the
 * top-level sections this member has, in display order. The web dashboard's
 * tabs and the iOS app's tabs both read this, so a business type added here
 * appears in both without either keeping a list of its own.
 */
const SECTIONS = {
  today: { icon: 'i-lucide-bookmark', symbol: 'bookmark' },
  calendar: { icon: 'i-lucide-calendar-days', symbol: 'calendar' },
  // Everything the organization offers, whatever its kind; Airbnb's Listings tab.
  catalog: { icon: 'i-lucide-layout-grid', symbol: 'square.grid.2x2' },
  messages: { icon: 'i-lucide-message-square', symbol: 'bubble.left' },
  menu: { icon: 'i-lucide-menu', symbol: 'line.3.horizontal' },
} as const
export type WorkspaceSectionId = keyof typeof SECTIONS

/**
 * `icon` is the web's icon and `symbol` the app's SF Symbol, as Menu rows and calendar modes carry them.
 * A reader accepts any section id: a page loaded before a deploy, like an installed app, may be
 * sent a section added after it and must still read the rest.
 */
export const workspaceDescriptionSchema = z.object({
  label: z.string().min(1),
  sections: z.array(z.object({ id: z.string().min(1), label: z.string().min(1), icon: z.string().min(1), symbol: z.string().min(1) })),
})
export type WorkspaceDescription = z.infer<typeof workspaceDescriptionSchema>

const productRoles = new Set<string>([...rolesAllowing({ products: ['read'] }), ...rolesAllowing({ products: ['assigned'] })])
const kitchenRoles = new Set<string>(rolesAllowing({ menu: ['read'] }))

/** Which catalog a member's roles open: the organization's products, a kitchen's menu, or none. */
export function catalogAccess(role: string): 'products' | 'menu' | 'none' {
  const roles = role.split(',').map(value => value.trim())
  return roles.some(value => productRoles.has(value)) ? 'products' : roles.some(value => kitchenRoles.has(value)) ? 'menu' : 'none'
}

export function locationIndexTitle(vertical: string | null, locale = 'en') {
  return platformText(locale, isLegalPractice(vertical) ? 'cms_metadata.menu.offices' : 'cms_metadata.menu.locations')
}

export function organizationLocationIndex<T>(organization: { vertical: string | null; role: string; onboarding_status: string }, locations: T[]) {
  return {
    success: true as const, title: locationIndexTitle(organization.vertical),
    can_create: isOrganizationWideRole(organization.role) && hasCompletedWebsiteSetup(organization), locations,
  }
}

export function describeWorkspace(organization: { vertical: string | null; role: string }, locale = 'en'): WorkspaceDescription {
  const ids: WorkspaceSectionId[] = ['today', 'calendar', ...(catalogAccess(organization.role) === 'none' ? [] : ['catalog' as const]), 'messages', 'menu']
  return { label: getVerticalLabel(organization.vertical, locale), sections: ids.map(id => ({ id, ...SECTIONS[id], label: platformText(locale, `cms_metadata.workspace.${id}`) })) }
}

/** The server owns the available sections; a web language change changes their wording only. */
export function localizeWorkspaceLabel(label: string, locale: string): string {
  const vertical = [...ALL_VERTICALS, 'business'].find(kind => getVerticalLabel(kind) === label)
  if (!vertical) throw new Error('Workspace business label is unsupported')
  return getVerticalLabel(vertical, locale)
}

export function localizeWorkspaceDescription(description: WorkspaceDescription, locale: string): WorkspaceDescription {
  return { label: localizeWorkspaceLabel(description.label, locale), sections: description.sections.map(section => ({ ...section,
    label: platformText(locale, `cms_metadata.workspace.${section.id}`),
  })) }
}
