import { memoize } from '../shared/memoize'
import { platformText } from '~/shared/platform-locales'
import { createAccessControl } from 'better-auth/plugins/access'
import { adminAc, defaultStatements, ownerAc } from 'better-auth/plugins/organization/access'

const statements = {
  ...defaultStatements,
  scheduling: ['own'],
  organization: ['read', 'update', 'delete'],
  members: ['read', 'invite', 'update', 'remove'],
  invitations: ['read', 'create', 'cancel'],
  locations: ['read', 'create', 'update', 'delete', 'assigned'],
  content: ['read', 'create', 'update', 'delete', 'publish'],
  media: ['read', 'create', 'update', 'delete'],
  blog: ['read', 'create', 'update', 'delete', 'publish'],
  products: ['read', 'create', 'update', 'delete', 'assigned'],
  menu: ['read'],
  analytics: ['read'],
  domains: ['read', 'create', 'update', 'delete'],
  payments: ['read', 'refund', 'disputes', 'payouts', 'integration'],
  billing: ['read', 'update'],
  settings: ['read', 'update'],
  integrations: ['read', 'create', 'update', 'delete'],
  operations: ['read', 'reply', 'update', 'assigned', 'listing_reply', 'listing_update', 'listing_calendar', 'cleaning_calendar'],
  // Stored work: managers do everything; a member reads and completes the tasks
  // given to them, their team, or the homes they look after (server/domain/tasks.ts).
  task: ['read', 'create', 'assign', 'update', 'complete', 'claim'],
} as const

export const organizationAccessControl = createAccessControl(statements)

/**
 * A permission request against the statements above: `{ locations: ['read'] }`.
 *
 * Typed from `statements` so a resource or action this matrix does not declare
 * is a compile error rather than a check that silently answers false.
 */
export type OrganizationPermissions = {
  [Resource in keyof typeof statements]?: Array<(typeof statements)[Resource][number]>
}

const adminStatements = {
  ...adminAc.statements,
  scheduling: ['own'],
  organization: ['read', 'update'],
  members: ['read', 'invite', 'update', 'remove'],
  invitations: ['read', 'create', 'cancel'],
  locations: ['read', 'create', 'update', 'delete'],
  content: ['read', 'create', 'update', 'delete', 'publish'],
  media: ['read', 'create', 'update', 'delete'],
  blog: ['read', 'create', 'update', 'delete', 'publish'],
  products: ['read', 'create', 'update', 'delete'],
  operations: ['read', 'reply', 'update'],
  task: ['read', 'create', 'assign', 'update', 'complete', 'claim'],
  analytics: ['read'],
  domains: ['read', 'create', 'update', 'delete'],
  payments: ['read', 'refund', 'disputes', 'payouts', 'integration'],
  billing: ['read'],
  settings: ['read', 'update'],
  integrations: ['read', 'create', 'update', 'delete'],
} as const

export const listingAccessDefinitions = memoize((locale: string = 'en') => ({
  tasks: platformText(locale, 'cms_metadata.notifications.tasks'),
  calendar: platformText(locale, 'cms.calendar'),
  calendar_and_messaging: platformText(locale, 'cms_metadata.registry.calendar_and_messaging_ffbedb'),
  operations: platformText(locale, 'cms_metadata.registry.operations_358cc2'),
} as const), { getKey: (locale: string = 'en') => locale })
export type ListingAccess = keyof ReturnType<typeof listingAccessDefinitions>
export type StoredListingAccess = ListingAccess | 'messaging'

const staff = { task: ['read', 'complete', 'claim'] } as const
const manager = {
  ...staff,
  scheduling: ['own'],
  locations: ['read'],
  products: ['read'],
  operations: ['read', 'reply', 'update'],
  task: ['read', 'create', 'assign', 'update', 'complete'],
} as const

export const organizationRoles = {
  owner: organizationAccessControl.newRole({
    ...adminStatements,
    ...ownerAc.statements,
    organization: ['read', 'update', 'delete'],
    billing: ['read', 'update'],
  }),
  admin: organizationAccessControl.newRole(adminStatements),
  property_manager: organizationAccessControl.newRole(manager),
  cleaner: organizationAccessControl.newRole({ ...staff, operations: ['cleaning_calendar', 'listing_reply'] }),
  maintenance: organizationAccessControl.newRole(staff),
  restaurant_manager: organizationAccessControl.newRole(manager),
  kitchen: organizationAccessControl.newRole({ ...staff, menu: ['read'] }),
  host: organizationAccessControl.newRole({ ...staff, operations: ['listing_calendar', 'listing_reply', 'listing_update'] }),
  attorney: organizationAccessControl.newRole({
    ...staff, scheduling: ['own'], products: ['assigned'], locations: ['assigned'],
    operations: ['assigned', 'listing_calendar', 'listing_reply', 'listing_update'],
  }),
  paralegal: organizationAccessControl.newRole({ ...staff, operations: ['listing_calendar', 'listing_reply'] }),
  // General (legal) staff close the list: a workspace offers its own named roles first, owner down.
  member: organizationAccessControl.newRole({
    ...staff,
    scheduling: ['own'],
    products: ['assigned'],
    locations: ['assigned'],
    operations: ['assigned', 'listing_calendar', 'listing_reply', 'listing_update'],
  }),
}

export type OrganizationRole = keyof typeof organizationRoles
/** `vertical` names the one vertical a role belongs to; `not_in` a vertical that has no such work, as a law office has no maintenance. */
type RoleCard = { label: string; description: string; vertical?: string; not_in?: string; access: readonly ListingAccess[] }
const allAccess = ['tasks', 'calendar', 'calendar_and_messaging', 'operations'] as const
/** A role's name and description in the workspace's vertical: a law office's general staff are its legal staff, described in its own words. */
export const organizationRoleDefinitions = memoize((locale: string = 'en', vertical: string | null = null): Record<OrganizationRole, RoleCard> => ({
  member: vertical === 'service'
    ? { label: platformText(locale, 'cms_metadata.registry.legal_staff'), description: platformText(locale, 'cms_metadata.registry.legal_staff_description'), access: allAccess }
    : { label: platformText(locale, 'cms_metadata.registry.general_staff_099e79'), description: platformText(locale, 'cms_metadata.registry.work_on_assigned_tasks_and_get_access_to_selected_listings_408f3d'), access: allAccess },
  owner: { label: platformText(locale, 'site.qa_page.owner'), description: platformText(locale, 'cms_metadata.registry.manage_the_workspace_its_team_and_billing_c5f18e'), access: [] },
  admin: { label: platformText(locale, 'cms_metadata.registry.admin_c1c224'), description: platformText(locale, 'cms_metadata.registry.manage_the_workspace_and_its_team_10d4b8'), access: [] },
  property_manager: { label: platformText(locale, 'cms_metadata.registry.property_manager_a8fc5e'), vertical: 'lodging', description: platformText(locale, 'cms_metadata.registry.manage_bookings_calendars_guest_messages_and_tasks_across_the_workspace_424d0b'), access: [] },
  cleaner: { label: platformText(locale, 'cms_metadata.registry.cleaner_8fdf1a'), vertical: 'lodging', description: platformText(locale, 'cms_metadata.registry.see_assigned_cleaning_work_and_claim_available_jobs_at_selected_homes_609461'), access: ['tasks'] },
  maintenance: { label: platformText(locale, 'cms_metadata.registry.maintenance_17ccfa'), not_in: 'service', description: platformText(locale, 'cms_metadata.registry.see_and_finish_the_repair_work_assigned_to_you_a01688'), access: ['tasks'] },
  restaurant_manager: { label: platformText(locale, 'cms_metadata.registry.restaurant_manager_a063ba'), vertical: 'restaurant', description: platformText(locale, 'cms_metadata.registry.manage_reservations_calendars_guest_messages_and_tasks_across_the_workspace_bcb0e7'), access: [] },
  kitchen: { label: platformText(locale, 'cms_metadata.registry.kitchen_d98e82'), vertical: 'restaurant', description: platformText(locale, 'cms_metadata.registry.see_the_menu_and_work_on_assigned_and_available_kitchen_tasks_ea24f4'), access: ['tasks'] },
  host: { label: platformText(locale, 'vertical.host'), vertical: 'restaurant', description: platformText(locale, 'cms_metadata.registry.handle_table_reservations_and_guest_messages_for_selected_tables_cae1da'), access: allAccess },
  attorney: { label: platformText(locale, 'vertical.service.assignee'), vertical: 'service', description: platformText(locale, 'cms_metadata.registry.manage_your_schedule_and_handle_consultations_and_client_intake_for_selected_offerings_fce68e'), access: allAccess },
  paralegal: { label: platformText(locale, 'cms_metadata.registry.paralegal_5bd061'), vertical: 'service', description: platformText(locale, 'cms_metadata.registry.prepare_consultations_handle_document_tasks_and_message_clients_where_granted_374274'), access: ['tasks', 'calendar', 'calendar_and_messaging'] },
}), { getKey: (locale: string = 'en', vertical: string | null = null) => `${locale}:${vertical === 'service' ? vertical : ''}` })

export function isOrganizationRole(role: string): role is OrganizationRole {
  return Object.hasOwn(organizationRoles, role)
}

/** Better Auth stores a membership's roles as one comma-separated value; every one is named, in its workspace's vertical's words. */
export function organizationRoleLabel(roles: string, locale: string, vertical: string | null): string {
  const definitions = organizationRoleDefinitions(locale, vertical)
  const labels = roles.split(',').map((value) => {
    const role = value.trim()
    if (!isOrganizationRole(role)) throw new Error(`Unknown organization role: ${role}`)
    return definitions[role].label
  })
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(labels)
}

/** Every role a workspace accepts: invitations, role changes and task claims are checked against this, whatever the screens offer. */
export function rolesForVertical(vertical: string | null): OrganizationRole[] {
  return (Object.keys(organizationRoles) as OrganizationRole[]).filter(role => {
    const card = organizationRoleDefinitions()[role]
    return !card.vertical || card.vertical === vertical
  })
}

/** The roles the invite screen and role editor offer: a vertical's own work, so a law office is not offered maintenance. */
export function rolesOfferedForVertical(vertical: string | null): OrganizationRole[] {
  return rolesForVertical(vertical).filter(role => organizationRoleDefinitions()[role].not_in !== vertical)
}

export function rolesAllowing(permissions: OrganizationPermissions): OrganizationRole[] {
  return (Object.keys(organizationRoles) as OrganizationRole[]).filter(role =>
    organizationRoles[role].authorize(permissions).success)
}

/** SQL expressions and role names here come only from application code. The held roles are the table and the allowed ones the constant, which keeps the test one operator deep. */
export function roleMatchesSql(expression: string, roles: readonly OrganizationRole[]): string {
  return `EXISTS (SELECT 1 FROM json_each('[",' || replace(replace(${expression}, ' ', ''), ',', ',",",') || ',"]') WHERE instr(',${roles.join(',')},', value))`
}

export function isOrganizationWideRole(role: string): boolean {
  return role.split(',').some(value => workspaceManagementRoles.some(management => management === value.trim()))
}

export const workspaceOperationsReadPermission: OrganizationPermissions = { operations: ['read'] }
export const workspaceOperationsUpdatePermission: OrganizationPermissions = { operations: ['update'] }

export const workspaceGuestMessagingRoles = rolesAllowing({ operations: ['reply'] })
export const workspaceOperationsRoles = rolesAllowing(workspaceOperationsUpdatePermission)
export const workspaceManagementRoles = rolesAllowing({ settings: ['update'] })
export const assignedOperationsRoles = rolesAllowing({ operations: ['assigned'] })
export const listingCalendarRoles = rolesAllowing({ operations: ['listing_calendar'] })
export const cleaningCalendarRoles = rolesAllowing({ operations: ['cleaning_calendar'] })
export const workspaceCalendarRoles = [...rolesAllowing(workspaceOperationsReadPermission), ...assignedOperationsRoles, ...listingCalendarRoles, ...cleaningCalendarRoles]
export const listingMessagingRoles = rolesAllowing({ operations: ['listing_reply'] })
export const listingOperationsRoles = rolesAllowing({ operations: ['listing_update'] })
