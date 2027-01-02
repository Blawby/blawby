import type { McpToolDefinition } from './shared'
import { HTTPError } from 'nitro'
import { formQuestionsJsonSchema } from '~/shared/form-questions'
import { currencyCodeSchema, currentUserObject, globalTool, pageInfoObject, paginationInputSchema, organizationSummaryItem, organizationTool, withToolAnnotations, workspaceContextObject, PHONE_FORMAT } from './shared'
import { ALL_VERTICALS } from '~/utils/vertical-copy'
import { PLATFORM_LOCALES } from '~/shared/platform-locales'
import { timezoneSchema } from '~/utils/timezone'
import { setPublicConsultationMode } from '~/server/utils/professional-services'
import type { McpExecutorContext } from './execution'
import { MCP_ERROR, mcpProtocolError } from '~/server/utils/mcp-protocol'
import { getOrganizationForMcp } from '~/server/utils/mcp-workflows'
import { resolveMcpWorkspace } from '~/server/utils/mcp-context'
import { loadSettingsPayload, updateOrganizationSettingsFields } from '~/server/utils/organization-settings'
import { ORGANIZATION_FONT_PRESETS } from '~/shared/organization-fonts'
import { SITE_PALETTE_ROLES, STARTER_PALETTES, paletteContrast, type SitePalettePatch } from '~/shared/site-palette'
import { SITE_RECIPE_DESCRIPTIONS, SITE_RECIPE_KEYS, SITE_RECIPE_OPTIONS } from '~/shared/site-recipe'
import { resolveColor } from '~/utils/color-utils'
import { requireMcpOrganizationApi } from '~/server/utils/mcp-auth'
import { organizationRoles } from '~/utils/organization-access'
import { getInvitationDeliveries } from '~/server/utils/dashboard-members'
import { assertRoleAllows, organizationAdapter } from '~/server/utils/member-access'

const PALETTE_COLORS_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(SITE_PALETTE_ROLES.map(entry => [entry.role, { type: 'string', description: entry.rule }])),
  additionalProperties: false,
} as const
import { renderStructuredResponse } from '~/server/utils/mcp-render'
import { NOT_HANDLED, assertDomainSuccess, mutationContextPayload, requiredString, workspaceContextPayload } from './execution'

const ORGANIZATION_MEDIA_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    asset_id: { type: 'string' },
    slot: { type: 'string' },
    public_url: { type: ['string', 'null'] },
    thumbnail_url: { type: ['string', 'null'] },
    kind: { type: 'string' },
  },
  required: ['asset_id', 'slot', 'public_url', 'thumbnail_url', 'kind'],
} as const

const ANNOUNCEMENT_SCHEMA = {
  type: ['object', 'null'],
  description: 'Site-wide banner or modal; null removes it. Its image is set_media slot announcement.',
  properties: {
    headline: { type: 'string', maxLength: 120, description: 'Required, "" if none.' },
    description: { type: ['string', 'null'], maxLength: 500 },
    cta_label: { type: ['string', 'null'], description: 'With cta_url.' },
    cta_url: { type: ['string', 'null'], description: 'With cta_label.' },
    dismissible: { type: 'boolean', description: 'Closing it hides it for good on that device.' },
    enabled: { type: 'boolean', description: 'false hides it but keeps the text.' },
    format: { type: 'string', enum: ['modal', 'banner'], description: 'Default modal.' },
  },
  required: ['headline'],
} as const
const ANNOUNCEMENT_READ_SCHEMA = { type: ['object', 'null'], properties: {
  headline: { type: 'string' }, description: { type: ['string', 'null'] }, cta_label: { type: ['string', 'null'] }, cta_url: { type: ['string', 'null'] },
  dismissible: { type: 'boolean' }, enabled: { type: 'boolean' }, format: { type: 'string', enum: ['modal', 'banner'] },
} } as const

const memberObject = { type: 'object', properties: {
  id: { type: 'string' }, organizationId: { type: 'string' }, userId: { type: 'string' }, role: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' },
}, required: ['id', 'organizationId', 'userId', 'role', 'createdAt'] } as const
const invitationObject = { type: 'object', properties: {
  id: { type: 'string' }, email: { type: 'string' }, role: { type: 'string' }, status: { type: 'string' }, expiresAt: { type: 'string', format: 'date-time' },
  delivery: { type: ['object','null'], properties: {status:{type:'string'},error:{type:['string','null']}}, required:['status','error'] },
}, required: ['id', 'email', 'role', 'status', 'expiresAt','delivery'], additionalProperties: false } as const
const roleField = { type: 'string', enum: Object.keys(organizationRoles) }
const websiteDraftLocationSchema = {
  type: 'object', properties: {
    street_address: { type: 'string' }, address_line_2: { type: 'string' }, city: { type: 'string' }, region: { type: 'string' }, postal_code: { type: 'string' },
    country: { type: 'string', pattern: '^[A-Z]{2}$' }, phone: { type: 'string', description: PHONE_FORMAT }, website_url: { type: 'string', format: 'uri' },
  }, additionalProperties: false,
} as const
const websiteDraftProductSchema = {
  type: 'object', properties: { name: { type: 'string', minLength: 1, pattern: '^[\\s\\S]*\\S[\\s\\S]*$' }, category: { type: 'string' }, amount_minor: { type: 'integer', minimum: 0 } },
  required: ['name'], additionalProperties: false,
} as const
const websiteDraftOutputSchema = {
  type: 'object', properties: {
    draft_id: { type: 'string' }, updated_at: { type: 'string', format: 'date-time' }, organization_id: { type: 'string' }, idempotency_key: { type: 'string' },
    status: { type: 'string', enum: ['active', 'committed'] }, subdomain: { type: ['string', 'null'] },
    name: { type: 'string' }, vertical: { type: 'string', enum: ALL_VERTICALS }, source_locale: { type: ['string', 'null'] },
    currency: { type: 'string' }, timezone: { type: 'string' }, location: websiteDraftLocationSchema,
    hero_headline: { type: 'string' }, hero_subtitle: { type: 'string' }, products: { type: 'array', items: websiteDraftProductSchema },
    missing_fields: { type: 'array', items: { type: 'string', enum: ['name', 'source_locale', 'currency', 'timezone', 'subdomain'] } },
  }, required: ['draft_id', 'updated_at', 'status', 'subdomain', 'name', 'vertical', 'source_locale', 'location', 'products', 'missing_fields'], additionalProperties: false,
} as const

const socialCardRefreshSchema = {
  type: ['object', 'null'],
  description: 'The latest brand-name change’s social-card refresh. Read with get_organization_settings until complete. Failed refreshes can be retried under Website → Brand → Name.',
  properties: {
    id: { type: 'string' },
    status: { type: 'string', enum: ['pending', 'complete', 'failed'] },
    cursor: { type: ['string', 'null'] },
    error: { type: ['string', 'null'] },
  },
  required: ['id', 'status', 'cursor', 'error'],
  additionalProperties: false,
} as const

const NAVIGATION_LINK_SCHEMA = {
  type: 'object',
  properties: {
    label: { type: ['string', 'null'], description: 'Up to 40 characters; a page link may omit it.' },
    target: {
      type: 'object',
      description: 'One of: page_id, path (a route such as /blog) or url (https, outside).',
      properties: { page_id: { type: 'string' }, path: { type: 'string' }, url: { type: 'string' } },
      additionalProperties: false,
    },
  },
  required: ['target'],
  additionalProperties: false,
} as const

const NAVIGATION_SCHEMA = {
  type: ['object', 'null'],
  description: 'Every page’s header and footer. A part left null is automatic; null resets all. Legal links always show.',
  properties: {
    header: {
      type: ['array', 'null'],
      maxItems: 8,
      description: 'An item with children is a dropdown, up to 12 links.',
      items: {
        anyOf: [
          NAVIGATION_LINK_SCHEMA,
          { type: 'object', properties: { label: { type: 'string' }, children: { type: 'array', maxItems: 12, items: NAVIGATION_LINK_SCHEMA } }, required: ['label', 'children'], additionalProperties: false },
        ],
      },
    },
    header_action: { anyOf: [{ ...NAVIGATION_LINK_SCHEMA, required: ['label', 'target'] }, { type: 'null' }] },
    footer_columns: {
      type: ['array', 'null'],
      maxItems: 4,
      items: { type: 'object', properties: { title: { type: 'string' }, links: { type: 'array', maxItems: 12, items: NAVIGATION_LINK_SCHEMA } }, required: ['title', 'links'], additionalProperties: false },
    },
  },
  additionalProperties: false,
} as const

const ORGANIZATION_SETTINGS_READ_PROPERTIES = {
  id: { type: 'string' },
  inquiry_questions: { ...formQuestionsJsonSchema('read'), description: 'The inquiry form\'s own questions, asked beside name, email, phone and message on every contact form the site places.' },
  inquiry_questions_revision: { type: 'string', description: 'Send as expected_inquiry_questions_revision when replacing inquiry_questions, and as questions_revision with an inquiry.' },
  navigation: { ...NAVIGATION_SCHEMA, description: 'The owner\'s navigation; null when the site uses its automatic links.' },
  navigation_revision: { type: 'string', description: 'Send as expected_navigation_revision when replacing navigation.' },
  organization_id: { type: 'string' },
  subdomain: { type: 'string' },
  theme: { type: 'string' },
  status: { type: 'string' },
  onboarding_status: { type: 'string', description: 'active when website setup is complete.' },
  public_url: { type: ['string', 'null'], description: 'The address visitors can open while the website is published.' },
  custom_domain_status: { type: ['string', 'null'] },
  name: { type: ['string', 'null'] },
  social_card_refresh: socialCardRefreshSchema,
  brand_description: { type: ['string', 'null'] },
  font_preset: { type: 'string', enum: [...ORGANIZATION_FONT_PRESETS] },
  ...Object.fromEntries(SITE_RECIPE_KEYS.map(key => [key, { type: 'string', enum: [...SITE_RECIPE_OPTIONS[key]], description: `${SITE_RECIPE_DESCRIPTIONS[key]} Absent when the site uses the Default.` }])),
  palette: { type: ['object', 'null'], description: 'The colors the site renders, light and dark: its own, or the default. Null on Blawby\'s own site.', properties: { light: PALETTE_COLORS_SCHEMA, dark: PALETTE_COLORS_SCHEMA } },
  palette_source: { type: ['string', 'null'], enum: ['custom', 'default', null] },
  announcement: ANNOUNCEMENT_READ_SCHEMA,
  media: { type: 'array', items: ORGANIZATION_MEDIA_ITEM_SCHEMA },
  contact_email: { type: ['string', 'null'] },
  address_visibility: { type: 'string', enum: ['visible', 'hidden'] },
  default_currency: { type: 'string' },
  timezone: { type: 'string' },
  press_email: { type: ['string', 'null'] },
  partnerships_email: { type: ['string', 'null'] },
  catering_email: { type: ['string', 'null'] },
  careers_email: { type: ['string', 'null'] },
  google_analytics_measurement_id: { type: ['string', 'null'] },
  seo_title: { type: ['string', 'null'] },
  seo_description: { type: ['string', 'null'] },
  created_at: { type: 'string' },
  updated_at: { type: 'string' },
  integrations: {
    type: 'object',
    description: 'Saved connections and the provider account, property or site each acts on. A saved connection does not prove a report will pass; query_google_analytics, query_search_console and query_google_ads_report report their own failures.',
    properties: Object.fromEntries(['google_analytics', 'google_ads', 'google_search_console'].map(provider => [provider, {
      type: ['object', 'null'],
      properties: {
        account_id: { type: 'string' }, target_id: { type: ['string', 'null'] }, target_name: { type: ['string', 'null'] },
        measurement_id: { type: ['string', 'null'] }, verified: { type: ['boolean', 'null'] }, status: { type: ['string', 'null'] },
        last_error: { type: ['string', 'null'] }, connected_at: { type: 'string' }, connected_through: { type: ['object', 'null'], properties: { email: { type: ['string', 'null'] }, name: { type: ['string', 'null'] } } },
      },
    }])),
  },
} as const

export const ORGANIZATIONS_TOOLS: McpToolDefinition[] = [
  globalTool(withToolAnnotations({
    name: 'get_website_draft', description: 'Read a saved website draft; without draft_id, your unfinished one.',
    domain: 'organizations', minimumRole: 'admin',
    inputSchema: { type: 'object', properties: { draft_id: { type: 'string', minLength: 1 } }, additionalProperties: false },
    outputSchema: websiteDraftOutputSchema,
  })),
  globalTool(withToolAnnotations({
    name: 'save_website_draft', description: 'Save website answers as a draft without publishing.',
    domain: 'organizations', minimumRole: 'admin',
    inputSchema: { type: 'object', properties: {
      draft_id: { type: 'string', minLength: 1, description: 'Existing draft to edit; omit when creating.' }, updated_at: { type: 'string', format: 'date-time', description: 'Required to edit; from get_website_draft.' },
      idempotency_key: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[\\s\\S]*\\S[\\s\\S]*$' },
      name: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[\\s\\S]*\\S[\\s\\S]*$', description: 'Required to create.' },
      vertical: { type: 'string', enum: ALL_VERTICALS, description: 'Required to create.' }, source_locale: { type: 'string', enum: PLATFORM_LOCALES.map(locale => locale.locale), description: 'Required to create; then fixed.' },
      currency: currencyCodeSchema, timezone: timezoneSchema,
      subdomain: { type: 'string', minLength: 1, maxLength: 63, pattern: '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$' },
      location: websiteDraftLocationSchema,
      hero_headline: { type: 'string', maxLength: 500 }, hero_subtitle: { type: 'string', maxLength: 2000 },
      products: { type: 'array', items: websiteDraftProductSchema },
    }, required: ['idempotency_key'], additionalProperties: false },
    outputSchema: websiteDraftOutputSchema,
  })),
  globalTool(withToolAnnotations({
    name: 'publish_website', description: 'Publish a website draft, email the owner a welcome message and select the site as your workspace. Fill any missing fields it returns, then retry.',
    domain: 'organizations', minimumRole: 'admin',
    inputSchema: { type: 'object', properties: { draft_id: { type: 'string', minLength: 1 }, updated_at: { type: 'string', format: 'date-time' } }, required: ['draft_id', 'updated_at'], additionalProperties: false },
    outputSchema: { type: 'object', properties: {
      organization_id: { type: 'string' }, location_id: { type: 'string' }, draft_id: { type: 'string' },
      public_url: { type: 'string', format: 'uri' }, ready: { const: true }, context: workspaceContextObject,
    }, required: ['organization_id', 'location_id', 'draft_id', 'public_url', 'ready', 'context'], additionalProperties: false },
  })),
  organizationTool({
    name: 'list_organization_members', description: 'List teammates and invitations, with member IDs and user IDs.',
    domain: 'organizations', minimumRole: 'admin', inputSchema: { limit: { type: 'integer', minimum: 1, maximum: 100 }, offset: { type: 'integer', minimum: 0 } },
    outputSchema: { type: 'object', properties: { members: { type: 'array', items: { ...memberObject, properties: { ...memberObject.properties, user: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, image: { type: ['string', 'null'] } }, required: ['id', 'name', 'email'] } }, required: [...memberObject.required, 'user'] } }, total: { type: 'integer', minimum: 0 }, invitations: { type: 'array', items: invitationObject } }, required: ['members', 'total', 'invitations'], additionalProperties: false },
  }),
  organizationTool({
    name: 'invite_organization_member', description: 'Invite a teammate by email. resend sends a pending invitation again.',
    domain: 'organizations', minimumRole: 'admin', inputSchema: { email: { type: 'string', format: 'email' }, role: roleField, resend: { type: 'boolean' } }, required: ['email', 'role'],
    outputSchema: { type: 'object', properties: { invitation: invitationObject }, required: ['invitation'], additionalProperties: false },
  }),
  organizationTool({
    name: 'update_organization_member_role', description: 'Change a teammate’s role.',
    domain: 'organizations', minimumRole: 'admin', inputSchema: { member_id: { type: 'string' }, role: roleField }, required: ['member_id', 'role'],
    outputSchema: { type: 'object', properties: { member: memberObject }, required: ['member'], additionalProperties: false },
  }),
  organizationTool({
    name: 'remove_organization_member', description: 'Remove a teammate from this business. Their upcoming consultations and experiences, and the consultations and experiences they run, go to assigned_member_id; without it, each booking goes to its offering’s person or the owner, and each offering to the owner. Refused, naming each one, when that person cannot hold it or has time off, a Google Calendar busy time or another booking then, or is outside their working hours for an offering they schedule.',
    domain: 'organizations', minimumRole: 'admin', inputSchema: { member_id: { type: 'string' }, assigned_member_id: { type: 'string', description: 'A current member who takes all their upcoming bookings and the offerings they run. A consultation needs a verified attorney with an approved public profile.' } }, required: ['member_id'],
    outputSchema: { type: 'object', properties: { member: memberObject }, required: ['member'], additionalProperties: false },
  }),
  organizationTool({
    name: 'cancel_organization_invitation', description: 'Cancel a pending invitation to this business.',
    domain: 'organizations', minimumRole: 'admin', inputSchema: { invitation_id: { type: 'string' } }, required: ['invitation_id'],
    outputSchema: { type: 'object', properties: { invitation: invitationObject }, required: ['invitation'], additionalProperties: false },
  }),
  globalTool(withToolAnnotations({
      name: 'list_organizations',
      description: 'List the businesses you can use, with their IDs.',
      domain: 'organizations',
      minimumRole: 'admin',
      inputSchema: { type: 'object', properties: { ...paginationInputSchema }, additionalProperties: true },
      outputSchema: {
        type: 'object',
        properties: {
          organizations: {
            type: 'array',
            items: organizationSummaryItem,
          },
          current_user: currentUserObject,
          page_info: pageInfoObject,
        },
        required: ['organizations', 'current_user', 'page_info'],
      },
    })),
  organizationTool({
      name: 'get_organization',
      description: 'Read the site’s identity, public address and settings.',
      domain: 'organizations',
      minimumRole: 'admin',
      outputSchema: {
        type: 'object',
        properties: {
          organization: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              organization_id: { type: 'string' },
              subdomain: { type: 'string' },
              theme: { type: 'string' },
              status: { type: 'string' },
              name: { type: ['string', 'null'] },
              brand_description: { type: ['string', 'null'] },
              media: { type: 'array', items: ORGANIZATION_MEDIA_ITEM_SCHEMA },
              public_url: { type: ['string', 'null'] },
              created_at: { type: 'string' },
              updated_at: { type: 'string' },
            },
            required: ['id', 'subdomain', 'status'],
          },
        },
        required: ['organization'],
      },
    }),
  organizationTool({
      name: 'get_organization_settings',
      description: 'Read the site’s editable settings.',
      domain: 'organizations',
      minimumRole: 'admin',
      outputSchema: {
        type: 'object',
        properties: {
          settings: {
            type: 'object',
            properties: ORGANIZATION_SETTINGS_READ_PROPERTIES,
            required: ['id', 'subdomain', 'default_currency', 'timezone', 'onboarding_status'],
          },
        },
        required: ['settings'],
      },
    }),
  organizationTool({
      name: 'update_organization_settings',
      description: 'Change the site’s name, description, fonts, colors, styling, contact email, currency, announcement, navigation, inquiry questions or live status. An announcement or navigation is replaced whole. Published sites change at once.',
      domain: 'organizations',
      minimumRole: 'admin',
      inputSchema: {
        name: { type: 'string' },
        brand_description: { type: 'string' },
        font_preset: { type: 'string', enum: [...ORGANIZATION_FONT_PRESETS], description: 'Website heading and body fonts. All of them render Thai, Vietnamese and Japanese.' },
        ...Object.fromEntries(SITE_RECIPE_KEYS.map(key => [key, { type: 'string', enum: [...SITE_RECIPE_OPTIONS[key]], description: SITE_RECIPE_DESCRIPTIONS[key] }])),
        palette: {
          type: ['object', 'null'],
          description: 'Name a starter and/or only the roles to change, as #RRGGBB or a plain description such as "forest green". null: default colors. The result reports poor contrast.',
          properties: {
            starter: { type: 'string', enum: STARTER_PALETTES.map(entry => entry.id) },
            light: PALETTE_COLORS_SCHEMA,
            dark: PALETTE_COLORS_SCHEMA,
          },
          additionalProperties: false,
        },
        announcement: ANNOUNCEMENT_SCHEMA,
        contact_email: { type: ['string', 'null'], description: 'Public; null clears it.' },
        address_visibility: { type: 'string', enum: ['visible', 'hidden'], description: 'Service websites’ office addresses.' },
        default_currency: { ...currencyCodeSchema, description: 'ISO 4217; existing prices are not converted.' },
        timezone: { ...timezoneSchema, description: 'For analytics days; bookings use the location’s.' },
        status: { type: 'string', enum: ['published', 'draft', 'active', 'inactive'], description: 'published or active: live once website setup is complete. draft or inactive: preview only.' },
        press_email: { type: 'string' },
        partnerships_email: { type: 'string' },
        catering_email: { type: 'string' },
        careers_email: { type: 'string' },
        inquiry_questions: { ...formQuestionsJsonSchema('write'), description: 'Extra inquiry form questions. Replaces all; keep IDs from get_organization_settings.' },
        expected_inquiry_questions_revision: { type: 'string', description: 'From get_organization_settings; required with inquiry_questions.' },
        navigation: NAVIGATION_SCHEMA,
        expected_navigation_revision: { type: 'string', description: 'From get_organization_settings; required with navigation.' },
      },
      outputSchema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          entity: { type: 'string', enum: ['organization_settings'] },
          id: { type: 'string' },
          changed_fields: { type: 'array', items: { type: 'string' } },
          saved_fields: { type: 'object', properties: ORGANIZATION_SETTINGS_READ_PROPERTIES, additionalProperties: false, description: 'Persisted values of only the supplied settings, keyed by changed_fields.' },
          social_card_refresh: socialCardRefreshSchema,
          address_visibility: { type: 'string', enum: ['visible', 'hidden'] },
          contrast_warnings: { type: 'array', items: { type: 'object', properties: { mode: { type: 'string' }, pair: { type: 'string' }, ratio: { type: 'number' }, minimum: { type: 'number' } }, required: ['mode', 'pair', 'ratio', 'minimum'] } },
          updated_at: { type: 'string' },
          context: workspaceContextObject,
        },
        required: ['ok', 'entity', 'id', 'changed_fields', 'saved_fields'],
      },
    }),
  organizationTool({
      name: 'set_consultation_mode',
      description: 'Choose how legal consultations are booked: in Blawby, with an external scheduler (external_url), or by contact form.',
      domain: 'organizations', minimumRole: 'admin', inputSchema: { mode: { type: 'string', enum: ['native', 'external_url', 'native_disabled'] }, external_url: { type: ['string', 'null'] } },
      required: ['mode'],
      outputSchema: { type: 'object', properties: { settings: { type: 'object', properties: { mode: { type: 'string', enum: ['native', 'external_url', 'native_disabled'] }, external_url: { type: ['string', 'null'] } }, required: ['mode', 'external_url'] } }, required: ['settings'] },
    }),
]

// MCP callers may describe a color in words; the stored palette holds hex only.
function resolvePaletteColorNames(patch: SitePalettePatch): SitePalettePatch {
  const resolveMode = (colors: SitePalettePatch['light']) => colors && Object.fromEntries(Object.entries(colors).map(([role, value]) => {
    const resolved = typeof value === 'string' ? resolveColor(value) : null
    if (!resolved) throw mcpProtocolError(MCP_ERROR.invalidParams, `Unsupported color for ${role}: ${String(value)}`)
    return [role, resolved]
  }))
  return { ...patch, ...(patch.light && { light: resolveMode(patch.light) }), ...(patch.dark && { dark: resolveMode(patch.dark) }) }
}

export async function handleOrganizationsTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  switch (toolName) {
    case 'list_organization_members': {
      await assertRoleAllows({ ...organization.membership, permissions: { members: ['read'], invitations: ['read'] } })
      const adapter = await organizationAdapter(organization.env)
      const [result, invitations] = await Promise.all([
        adapter.listMembers({ organizationId: organization.organizationId, limit: args.limit as number | undefined, offset: args.offset as number | undefined }),
        adapter.listInvitations({ organizationId: organization.organizationId }),
      ])
      const deliveries = await getInvitationDeliveries(organization.db, organization.organizationId, invitations)
      return { ...result, invitations: invitations.map(invitation => {
        const delivery = deliveries.get(invitation.id)
        return { id: invitation.id, email: invitation.email, role: invitation.role, status: invitation.status, expiresAt: invitation.expiresAt, delivery: delivery ? { status: delivery.status, error: delivery.error } : null }
      }) }
    }
    case 'invite_organization_member': {
      const { api, headers } = await requireMcpOrganizationApi(ctx.event, organization)
      const invitation = await api.createInvitation({ headers, body: { organizationId: organization.organizationId, email: requiredString(args, 'email'), role: requiredString(args, 'role') as keyof typeof organizationRoles, resend: args.resend === true } })
      const delivery = (await getInvitationDeliveries(organization.db, organization.organizationId, [invitation])).get(invitation.id) ?? null
      if (!delivery || ['failed','pending'].includes(delivery.status)) throw new HTTPError({statusCode:502,statusMessage:delivery?.error ?? 'Invitation was saved, but its email delivery is unconfirmed',data:{invitation_id: typeof invitation.id === 'string' && invitation.id.trim() ? invitation.id : undefined}})
      return { invitation: { id: invitation.id, email: invitation.email, role: invitation.role, status: invitation.status, expiresAt: invitation.expiresAt, delivery: { status: delivery.status, error: delivery.error } } }
    }
    case 'update_organization_member_role': {
      const { api, headers } = await requireMcpOrganizationApi(ctx.event, organization)
      const member = await api.updateMemberRole({ headers, body: { organizationId: organization.organizationId, memberId: requiredString(args, 'member_id'), role: requiredString(args, 'role') } })
      return { member }
    }
    case 'remove_organization_member': {
      const { api, headers } = await requireMcpOrganizationApi(ctx.event, organization)
      // Better Auth's removal carries who takes the upcoming bookings; its beforeRemoveMember hook checks them.
      const body = { organizationId: organization.organizationId, memberIdOrEmail: requiredString(args, 'member_id'), assigned_member_id: args.assigned_member_id === undefined ? undefined : requiredString(args, 'assigned_member_id') }
      const result = await api.removeMember({ headers, body })
      return { member: result.member }
    }
    case 'cancel_organization_invitation': {
      const { api, headers } = await requireMcpOrganizationApi(ctx.event, organization)
      const invitationId = requiredString(args, 'invitation_id')
      const invitations = await api.listInvitations({ headers, query: { organizationId: organization.organizationId } })
      if (!invitations.some(invitation => invitation.id === invitationId)) throw new HTTPError({ statusCode: 404, statusMessage: 'Invitation not found in this business' })
      const invitation = await api.cancelInvitation({ headers, body: { invitationId } })
      if (!invitation) throw new Error('Better Auth did not return the cancelled invitation')
      const delivery = (await getInvitationDeliveries(organization.db, organization.organizationId, [invitation])).get(invitation.id)
      return { invitation: { id: invitation.id, email: invitation.email, role: invitation.role, status: invitation.status, expiresAt: invitation.expiresAt, delivery: delivery ? { status: delivery.status, error: delivery.error } : null } }
    }
    case "get_organization":
      {
        const organizationRecord = await getOrganizationForMcp(
          organization.db,
          organization.env,
          organization.organizationId,
          organization.userId,
        );
        const workspace = await resolveMcpWorkspace(
          organization.db,
          organization.env,
          organization.userId,
          { organizationId: organization.organizationId },
        );
        return {
          organization: organizationRecord,
          context: workspaceContextPayload(workspace.organization, workspace.location),
        };
      }
    case "get_organization_settings":
      return {
        settings: await loadSettingsPayload(
          organization.db,
          organization.env,
          organization.organizationId,

        ),
      };
    case "update_organization_settings": {
      const updates = { ...args } as Record<
        string,
        unknown
      >;
      if (updates.palette && typeof updates.palette === 'object') updates.palette = resolvePaletteColorNames(updates.palette as SitePalettePatch);
      const result = await updateOrganizationSettingsFields(
        organization.db,
        organization.env,
        organization.organizationId,
        updates,
        organization.userId
      );
      assertDomainSuccess(result);
      const settingsResult = (result.data as { settings: Awaited<ReturnType<typeof loadSettingsPayload>> }).settings;
      const updateSettingsContext = await mutationContextPayload(organization);
      const refresh = updates.name !== undefined ? settingsResult.social_card_refresh : null;
      const message = refresh?.status === 'pending'
        ? 'Saved the brand name. Social cards are updating.'
        : refresh?.status === 'failed'
          ? 'The brand name is saved. The social-card refresh failed. Retry it in the dashboard.'
          : 'Updated organization settings.';
      return renderStructuredResponse(
        {
          ok: true,
          entity: "organization_settings",
          id: organization.organizationId,
          changed_fields: Object.keys(updates).filter(key => !key.startsWith('expected_')),
          saved_fields: Object.fromEntries(Object.keys(updates).filter(key => !key.startsWith('expected_')).map(key => [key, settingsResult[key as keyof typeof settingsResult]])),
          ...(updates.name !== undefined ? { social_card_refresh: settingsResult.social_card_refresh } : {}),
          ...(settingsResult.address_visibility !== undefined ? { address_visibility: settingsResult.address_visibility } : {}),
          contrast_warnings: settingsResult.palette ? paletteContrast(settingsResult.palette).filter(check => check.ratio < check.minimum) : [],
          updated_at: settingsResult.updated_at,
          context: updateSettingsContext,
        },
        message,
      );
    }
    case "set_consultation_mode": {
      const saved = await setPublicConsultationMode(organization.db, organization.organizationId, requiredString(args, 'mode') as 'native' | 'external_url' | 'native_disabled', args.external_url)
      return { settings: { mode: saved.mode, external_url: saved.external_url } }
    }
    default:
      return NOT_HANDLED
  }
}
