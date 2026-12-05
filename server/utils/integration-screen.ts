import { HTTPError, type H3Event } from 'nitro'
import { serverFetch } from 'nitro/app'
import { cloudflareEnv } from '~/server/utils/api-response'
import { createAuth } from '~/server/utils/auth'
import { applicationLocale } from '~/server/utils/localization'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { readDashboardWorkspaceAccess } from '~/server/utils/dashboard-context-service'
import { loadConnectionSummary } from '~/server/utils/organization-settings'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { integrationDefinition, type IntegrationKey } from '~/shared/integrations'
import { INTEGRATION_SCOPES } from '~/shared/organization-settings'
import { platformText } from '~/shared/platform-locales'
import { googleMapsScreenEndpoint, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

const GOOGLE = { access_type: 'offline', prompt: 'consent select_account' }
interface Choice { id: string; title: string; subtitle?: string | null; image?: string | null; unavailable?: string | null; name?: string }

/**
 * What differs per provider on the one connection leaf: which Better Auth provider signs in, which existing
 * endpoint lists the choices and takes the selection, and whether a connected choice can change.
 */
const PROVIDERS: Partial<Record<IntegrationKey, {
  provider: 'google' | 'facebook' | 'discord' | 'instagram'; params?: Record<string, string>; list: string; key: string; revisioned?: true; target?: (name: string) => string
  /** Where the provider's list is not an endpoint of ours: the linked account itself is the one choice. */
  read?: (event: H3Event, accountId: string) => Promise<Choice[]>
  choices(items: unknown[], managed: boolean): Choice[]
  select(choice: Choice, managed: boolean): Record<string, string>
  selectPath?: string; changeable(managed: boolean): boolean
}>> = {
  'facebook': { provider: 'facebook', list: 'pages', key: 'choices', revisioned: true, changeable: () => true,
    choices: items => (items as Array<{ id: string; name: string; image: string | null }>).map(page => ({ id: page.id, title: page.name, image: page.image })),
    select: choice => ({ page_id: choice.id }) },
  'discord': { provider: 'discord', list: 'channels', key: 'choices', revisioned: true, changeable: () => true, selectPath: 'channels', target: name => `#${name}`,
    choices: items => (items as Array<{ id: string; name: string; server: string; image: string | null }>).map(channel => ({ id: channel.id, title: `#${channel.name}`, subtitle: channel.server, image: channel.image })),
    select: choice => ({ channel_id: choice.id }) },
  'google-analytics': { provider: 'google', params: GOOGLE, list: 'properties', key: 'properties', changeable: () => false,
    choices: items => (items as Array<{ account_name: string; property_id: string; property_name: string }>).map(property => ({ id: property.property_id, title: property.property_name, subtitle: property.account_name })),
    select: choice => ({ property_id: choice.id, property_name: choice.title }) },
  'google-search-console': { provider: 'google', params: GOOGLE, list: 'sites', key: 'properties', changeable: () => false,
    choices: items => (items as Array<{ site_url: string }>).map(property => ({ id: property.site_url, title: property.site_url })),
    select: choice => ({ site_url: choice.id }) },
  'google-ads': { provider: 'google', params: GOOGLE, list: 'accounts', key: 'accounts', changeable: managed => managed,
    choices: (items, managed) => (items as Array<{ customerId: string; formatted_customer_id: string; descriptiveName: string | null; currencyCode?: string; is_manager?: boolean; not_enabled?: true; error?: string }>).map(account => ({
      id: account.customerId, title: account.descriptiveName || account.formatted_customer_id, subtitle: account.descriptiveName ? account.formatted_customer_id : null,
      unavailable: account.error ? account.error : account.not_enabled ? 'Cancelled or not set up in Google Ads.'
        : account.is_manager ? 'A manager account has no campaigns of its own. Choose one of the accounts it manages.'
          : managed && account.currencyCode !== 'USD' ? `Billed in ${account.currencyCode ?? 'another currency'}. Managed ads needs an account billed in USD.` : null,
    })),
    select: (choice, managed) => ({ customer_id: choice.id, customer_name: choice.title, ...managed ? { service: 'managed-ads' } : {} }) },
  'meta-ads': { provider: 'facebook', list: 'accounts', key: 'accounts', changeable: () => false,
    choices: items => (items as Array<{ id: string; account_id: string; name: string; currency: string; not_enabled?: boolean; error?: string }>).map(account => ({
      id: account.id, title: account.name, subtitle: `${account.account_id} · ${account.currency}`, unavailable: account.error ?? (account.not_enabled ? 'Disabled or not active in Meta Ads.' : null) })),
    select: choice => ({ ad_account_id: choice.id, ad_account_name: choice.title }) },
  'instagram': { provider: 'instagram', list: '', key: '', revisioned: true, changeable: () => false, target: name => `@${name}`,
    // The one account Instagram authorised is the one row, read from the account this sign-in linked.
    read: async (event, accountId) => {
      const info = await createAuth(cloudflareEnv(event)).api.accountInfo({ headers: event.req.headers, query: { accountId } })
      if (!info?.user.name) throw new Error('Instagram did not return the account name.')
      return [{ id: accountId, title: `@${info.user.name}`, image: info.user.image ?? null }]
    },
    choices: () => [], select: () => ({}) },
  'youtube': { provider: 'google', params: GOOGLE, list: 'channels', key: 'choices', revisioned: true, changeable: () => true,
    choices: items => (items as Array<{ id: string; name: string; handle: string | null; image: string | null }>).map(channel => ({ id: channel.id, title: channel.name, subtitle: channel.handle, image: channel.image })),
    select: choice => ({ channel_id: choice.id }) },
}

export const documentedIntegration = (key: string): key is IntegrationKey => key in PROVIDERS || key === 'google-maps' || key === 'vrbo'

/** One connection leaf: connect, then choose the item, then disconnect, all through the endpoints the provider's connection already has. */
export async function readIntegrationScreen(event: H3Event, slug: string, key: IntegrationKey, accountId: string | null, managed: boolean): Promise<CatalogScreenDocument> {
  const spec = PROVIDERS[key]
  if (!spec) throw new HTTPError({ statusCode: 404, message: 'Integration not found' })
  const locale = applicationLocale(event)
  const t = (name: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${name}`, values)
  const context = await getDashboardContext(event, { organizationSlug: slug })
  const { db, env, organization } = context
  const definition = integrationDefinition(key, locale)
  const { effective_plan } = await readDashboardWorkspaceAccess(event, context)
  const locked = Boolean(definition.entitlement && getPlanEntitlements(effective_plan)[definition.entitlement] !== true)
  const summary = await loadConnectionSummary(db, organization.id)
  const connection = summary[key.replaceAll('-', '_') as 'facebook'] ?? null
  const api = `/api/organizations/${encodeURIComponent(organization.id)}/integrations/${key}`
  const base: CatalogScreenDocument = { title: definition.name, presentation: dashboardPresentation, fields: [], rows: [], intro: { title: definition.purpose, rows: [] },
    // Managed ads chooses its Google Ads account here and returns to billing.
    ...managed ? { back_to: `/dashboard/${encodeURIComponent(slug)}/billing/managed-ads` } : {} }
  const row = (id: string, label: string, extra: Partial<CatalogRow> = {}): CatalogRow => ({ id, label, group: 'main', icon: definition.logo, ...extra })
  if (locked) return { ...base, rows: [row('locked', definition.name, { summary: t('not_connected'), icon: 'i-lucide-lock' })] }

  const here = `/dashboard/${encodeURIComponent(slug)}/integrations/${key}`
  const signedIn = accountId && !connection ? accountId : null
  const changeable = Boolean(connection && spec.changeable(managed))
  const reading = signedIn ?? (changeable ? connection?.account_id ?? null : null)
  let choices: Choice[] = []
  let failure: string | null = null
  if (reading && spec.read) choices = await spec.read(event, reading)
  else if (reading) {
    const response = await serverFetch(`${api}/${spec.list}?${new URLSearchParams({ account_id: reading })}`, { headers: event.req.headers })
    const body = await response.json() as Record<string, unknown>
    if (!response.ok) failure = typeof body.error === 'string' ? body.error : t('could_not_load_value_1', { value_1: definition.name })
    else {
      failure = typeof body.error === 'string' ? body.error : null
      choices = spec.choices(Array.isArray(body[spec.key]) ? body[spec.key] as unknown[] : [], managed)
    }
  }
  const revision = connection && 'revision' in connection ? connection.revision : null
  const request = (path: string, body: Record<string, string>) => ({ kind: 'request' as const, requests: [{ path, method: 'POST' as const, body }] })
  const current = connection && 'target_id' in connection ? connection.target_id : null

  const rows: CatalogRow[] = []
  if (connection) {
    const name = 'target_name' in connection ? connection.target_name : definition.name
    rows.push(row('connected', spec.target?.(name) ?? name, { summary: t('active'), status: 'success' }))
  } else if (!signedIn) {
    rows.push(row('connect', t('connect_value_1', { value_1: definition.provider_name }), { icon: 'i-lucide-plug',
      action: { kind: 'connect_integration', label: t('connect_value_1', { value_1: definition.provider_name }), provider: spec.provider, scopes: [...INTEGRATION_SCOPES[key as keyof typeof INTEGRATION_SCOPES] ?? []], params: spec.params ?? {}, return_path: here } }))
  }
  if (connection && key === 'instagram') {
    const response = await serverFetch(`/api/integrations/social-connections?${new URLSearchParams({ organizationId: organization.id })}`, { headers: event.req.headers })
    const health = await response.json() as { channels?: Array<{ channel: string; problems: Array<{ message: string }> }> }
    if (!response.ok || !Array.isArray(health.channels)) throw new HTTPError({ statusCode: 502, message: t('could_not_check_the_value_1_connection', { value_1: definition.name }) })
    const problems = health.channels.find(channel => channel.channel === 'instagram')?.problems ?? []
    if (problems.length) rows.push(row('problems', problems.map(problem => problem.message).join(' '), { icon: 'i-lucide-circle-alert', status: 'error', group: 'choices' }))
  }
  if (failure) rows.push(row('failure', failure, { icon: 'i-lucide-circle-alert', status: 'error', group: 'choices' }))
  if (reading && !failure && !choices.length) rows.push(row('none', t('this_account_has_no_value_1_to_choose_from', { value_1: definition.items?.plural ?? '' }), { group: 'choices', icon: 'i-lucide-info' }))
  for (const choice of choices.filter(choice => choice.id !== current)) {
    rows.push({ id: `choice:${choice.id}`, label: choice.title, summary: choice.unavailable ?? choice.subtitle ?? undefined, image: choice.image, group: 'choices',
      ...choice.unavailable ? {} : { action: { ...request(`${api}/${spec.selectPath ?? 'select'}`, {
        account_id: reading!, ...spec.select(choice, managed), ...spec.revisioned && revision ? { revision } : {}, ...managed && revision ? { revision } : {},
      }), label: managed ? t('use_this_account') : t('connect_this_value_1', { value_1: definition.items?.noun ?? '' }) } } })
  }
  if (connection) {
    rows.push(row('disconnect', t('disconnect_value_1', { value_1: definition.provider_name }), { icon: 'i-lucide-unplug', group: 'disconnect',
      action: { ...request(`${api}/disconnect`, spec.revisioned && revision ? { revision } : {}), label: t('disconnect_value_1', { value_1: definition.provider_name }),
        confirm: { title: t('disconnect_value_1', { value_1: definition.provider_name }), detail: definition.asks, confirm_label: t('disconnect_value_1', { value_1: definition.provider_name }), cancel_label: t('cancel') } } }))
  }
  return { ...base, groups: [{ id: 'main', label: '' }, { id: 'choices', label: choices.length ? t('which_value_1_is_this_business', { value_1: definition.items?.noun ?? '' }) : '' }, { id: 'disconnect', label: '' }], rows,
    intro: { title: definition.purpose, rows: definition.gains.map((gain, index) => ({ id: `gain:${index}`, label: gain.title, summary: gain.text, icon: gain.icon })) } }
}

/** Google Maps is per location: a list of locations, each a leaf that connects, re-imports or changes its one place. */
export async function readGoogleMapsScreen(event: H3Event, slug: string, locationSlug: string | null, search: boolean): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (name: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${name}`, values)
  const context = await getDashboardContext(event, { organizationSlug: slug })
  const { db, organization } = context
  const definition = integrationDefinition('google-maps', locale)
  const { effective_plan } = await readDashboardWorkspaceAccess(event, context)
  const locked = Boolean(definition.entitlement && getPlanEntitlements(effective_plan)[definition.entitlement] !== true)
  const locations = (await loadConnectionSummary(db, organization.id)).google_maps
  const base = `/dashboard/${encodeURIComponent(slug)}/integrations/google-maps`
  const shell = { presentation: dashboardPresentation, fields: [] as CatalogScreenDocument['fields'] }
  const facts = (place: typeof locations[number]) => [
    place.rating === null ? platformText(locale, 'cms_metadata.menu.no_ratings') : `★ ${place.rating} · ${t('value_1_reviews', { value_1: place.review_count ?? 0 })}`, place.address].filter(Boolean).join(' · ')
  if (!locationSlug) {
    const shown = locations.filter(place => !locked || place.google_place_id)
    return { ...shell, title: definition.name, rows: shown.map(place => ({
      id: place.slug, label: place.title, image: place.image, icon: 'i-lucide-map-pin', to: `${base}/${place.slug}`,
      document: { kind: 'catalog_screen' as const, endpoint: googleMapsScreenEndpoint(slug, place.slug) },
      summary: place.google_place_id ? facts(place) : t('not_connected'), status: place.google_place_id ? 'success' as const : 'neutral' as const })),
      ...locations.length ? {} : { empty_title: t('add_a_location_first_then_connect_it_to_its_google_maps_place') } }
  }
  const place = locations.find(candidate => candidate.slug === locationSlug)
  if (!place) throw new HTTPError({ statusCode: 404, message: t('location_not_found') })
  const sync = '/api/integrations/google-places/sync'
  const mine = { organization_id: organization.id, location_id: place.id }
  if (!locked && (search || !place.google_place_id)) {
    return { ...shell, title: place.title, back_to: base, rows: [], place_search: { ...mine, autocomplete_path: '/api/dashboard/google-places/autocomplete', sync_path: sync,
      label: t('find_this_location_on_google_maps'), description: t('picking_it_connects_it_and_imports_its_address_phone_opening_hours_timezone'), connecting_label: t('connecting_to_google_maps'),
      failure: t('google_maps_import_failed'), initial: place.title } }
  }
  const detail = [place.phone, place.website_url, place.last_synced_at ? t('updated_value_1', { value_1: place.last_synced_at.slice(0, 10) }) : t('not_updated_from_google_yet')].filter((line): line is string => Boolean(line))
  return { ...shell, title: place.title, back_to: base, groups: [{ id: 'place', label: '' }, { id: 'actions', label: '' }], rows: [
    { id: 'place', group: 'place', label: place.title, summary: facts(place), image: place.image, icon: 'i-lucide-map-pin', lines: detail, status: 'success' },
    ...locked ? [] : [
      { id: 'reimport', group: 'actions', label: t('re_import_details_from_google_maps'), icon: 'i-lucide-refresh-cw', action: { kind: 'request' as const, label: t('re_import_details_from_google_maps'),
        requests: [{ path: sync, method: 'POST' as const, body: mine }],
        confirm: { title: t('re_import_details_from_google_maps_72a07f'), detail: `${place.title}: ${t('address_phone_website_opening_hours_and_timezone')}`, confirm_label: t('replace_with_google_maps_details'), cancel_label: t('cancel') } } },
      { id: 'different', group: 'actions', label: t('connect_a_different_place'), icon: 'i-lucide-search', to: `${base}/${place.slug}?search=true`,
        document: { kind: 'catalog_screen' as const, endpoint: googleMapsScreenEndpoint(slug, place.slug, true) } },
    ],
  ] }
}

/** Vrbo: each home is authorised on its own in Channex's page, with no account of ours. */
export async function readVrboScreen(event: H3Event, slug: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (name: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${name}`, values)
  const { organization } = await getDashboardContext(event, { organizationSlug: slug })
  const definition = integrationDefinition('vrbo', locale)
  const api = `/api/organizations/${encodeURIComponent(organization.id)}/integrations/vrbo`
  const response = await serverFetch(api, { headers: event.req.headers })
  const data = await response.json() as { entitled?: boolean; homes?: Array<{ product_id: string; name: string; image: string | null; status: 'not_connected' | 'connected' | 'needs_review' }> }
  if (!response.ok || typeof data.entitled !== 'boolean' || !Array.isArray(data.homes)) throw new HTTPError({ statusCode: 502, message: t('could_not_load_value_1', { value_1: definition.name }) })
  const base = { title: definition.name, presentation: dashboardPresentation, fields: [] as CatalogScreenDocument['fields'], intro: { title: definition.purpose, rows: [] as CatalogRow[] } }
  if (!data.entitled) return { ...base, rows: [{ id: 'locked', label: definition.name, summary: t('not_connected'), icon: 'i-lucide-lock' }] }
  const done = t('done_with_channex')
  return { ...base, rows: data.homes.map((home): CatalogRow => {
    const label = platformText(locale, home.status === 'not_connected' ? 'cms_semantics.connect_vrbo' : 'cms_semantics.manage_in_channex')
    return { id: home.product_id, label: home.name, image: home.image, summary: home.status === 'needs_review' ? t('needs_attention') : home.status === 'connected' ? t('active') : t('not_connected'),
      status: home.status === 'connected' ? 'success' : home.status === 'needs_review' ? 'error' : 'neutral',
      action: { kind: 'channex_setup', label, product_id: home.product_id, start_path: `${api}/start`, complete_path: `${api}/complete`, done_label: done, preparing: t('could_not_open_channex_setup') } }
  }), ...data.homes.length ? {} : { empty_title: t('add_a_home_in_catalog_then_return_here_to_connect_it_to') } }
}
