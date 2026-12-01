import { z } from 'zod'
import { hasCompletedWebsiteSetup } from '~/shared/onboarding-flow'
import { isLegalPractice } from '~/utils/site-routing'
import { isOrganizationWideRole, rolesAllowing } from '~/utils/organization-access'
import { getVerticalLabel } from '~/utils/vertical-copy'

/**
 * What a workspace is, for whoever draws it: its business type's name and the
 * top-level sections this member has, in display order. The web dashboard's
 * tabs and the iOS app's tabs both read this, so a business type added here
 * appears in both without either keeping a list of its own.
 */
const SECTIONS = {
  today: { label: 'Today', icon: 'i-lucide-bookmark', symbol: 'bookmark' },
  calendar: { label: 'Calendar', icon: 'i-lucide-calendar-days', symbol: 'calendar' },
  // Everything the organization offers, whatever its kind; Airbnb's Listings tab.
  catalog: { label: 'Catalog', icon: 'i-lucide-layout-grid', symbol: 'square.grid.2x2' },
  messages: { label: 'Messages', icon: 'i-lucide-message-square', symbol: 'bubble.left' },
  menu: { label: 'Menu', icon: 'i-lucide-menu', symbol: 'line.3.horizontal' },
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

export function locationIndexTitle(vertical: string | null) {
  return isLegalPractice(vertical) ? 'Offices' : 'Locations'
}

export function organizationLocationIndex<T>(organization: { vertical: string | null; role: string; onboarding_status: string }, locations: T[]) {
  return {
    success: true as const, title: locationIndexTitle(organization.vertical),
    can_create: isOrganizationWideRole(organization.role) && hasCompletedWebsiteSetup(organization), locations,
  }
}

export function describeWorkspace(organization: { vertical: string | null; role: string }): WorkspaceDescription {
  const ids: WorkspaceSectionId[] = ['today', 'calendar', ...(catalogAccess(organization.role) === 'none' ? [] : ['catalog' as const]), 'messages', 'menu']
  return { label: getVerticalLabel(organization.vertical), sections: ids.map(id => ({ id, ...SECTIONS[id] })) }
}
