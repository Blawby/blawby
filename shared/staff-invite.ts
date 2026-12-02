import { platformText } from '~/shared/platform-locales'
import { z } from 'zod'
import { isOrganizationRole, organizationRoleDefinitions, listingAccessDefinitions } from '~/utils/organization-access'

const choice = z.object({ value: z.enum(['tasks', 'calendar', 'calendar_and_messaging', 'operations']), label: z.string() })
const role = z.object({
  value: z.string().refine(isOrganizationRole),
  label: z.string(),
  description: z.string(),
  access: z.array(choice),
})
export const staffInviteScreen = z.object({
  organization_id: z.string(),
  title: z.string(),
  email_label: z.string(),
  role_label: z.string(),
  listing_label: z.string(),
  no_access_label: z.string(),
  save_label: z.string(),
  resend_label: z.string(),
  roles: z.array(role).min(1),
  listings: z.array(z.object({ listing_id: z.string(), label: z.string() })),
})

export function presentStaffInvite(input: {
  organization_id: string;
  roles: Array<{ value: string; access: Array<{ value: keyof ReturnType<typeof listingAccessDefinitions> }> }>;
  listings: Array<{ listing_id: string; label: string }>;
}, locale = 'en') {
  const definitions = organizationRoleDefinitions(locale)
  const access = listingAccessDefinitions(locale)
  return { ...input,
    title: platformText(locale, 'cms.invite_a_team_member'),
    email_label: platformText(locale, 'cms.email_address'),
    role_label: platformText(locale, 'cms.role'),
    listing_label: platformText(locale, 'cms.listing_access'),
    no_access_label: platformText(locale, 'cms.no_additional_access'),
    save_label: platformText(locale, 'cms_metadata.registry.send_invite_76a13f'),
    resend_label: platformText(locale, 'cms_metadata.registry.resend_invite_60ca7b'),
    roles: input.roles.map(choice => {
      if (!isOrganizationRole(choice.value)) throw new Error('Staff role is invalid')
      const role = definitions[choice.value]
      return { ...choice, label: role.label, description: role.description,
        access: choice.access.map(level => ({ ...level, label: access[level.value] })) }
    }),
  }
}
