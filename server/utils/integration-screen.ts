import { defineHandler, HTTPError, type H3Event } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { isAPIError } from 'better-auth/api'
import { createAuth, linkedAccountAccessToken, readLinkedAccount, requireIntegrationAccount, type CloudflareEnv } from '~/server/utils/auth'
import { DISCORD_GRANTED_SCOPES, listConnectableGuilds, listMessageChannels } from '~/server/utils/discord-bot'
import { listLinkedFacebookPages } from '~/server/utils/facebook-pages'
import { listGa4Properties } from '~/server/utils/google-analytics'
import { listSearchConsoleSites } from '~/server/utils/google-search-console'
import { listGoogleAdsAccounts } from '~/server/utils/google-ads'
import { listMetaAdAccounts } from '~/server/utils/meta-ads'
import { listChannels } from '~/server/utils/youtube'
import { organizationPublicUrl } from '~/server/utils/domains'
import { prepareSocialConnections, presentSocialConnections } from '~/server/utils/social-publication'
import { metaInboxSubscribed } from '~/server/domain/guest-threads/meta-messages'
import { dashboardOrigin } from '~/server/utils/dashboard-notification-links'
import { prepareVrboHomes, vrboEnabled, vrboHomeStatuses } from '~/server/integrations/channex/hosted-channel'
import { applicationLocale } from '~/server/utils/localization'
import { formatTimestamp } from '~/utils/timezone'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { readDashboardMemberResources, requestedFrom, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { organizationFeaturesFromRow, organizationFeaturesQuery } from '~/server/utils/cms-capabilities'
import { prepareConnectionSummary } from '~/server/utils/organization-settings'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { integrationDefinition, type IntegrationKey } from '~/shared/integrations'
import { INTEGRATION_SCOPES, type IntegrationProvider } from '~/shared/organization-settings'
import { jsonResponse } from '~/server/utils/api-response'
import { requireOrganizationAccess } from '~/server/utils/location-access'
import { readIntegration } from '~/server/utils/organization-integrations'
import { platformText } from '~/shared/platform-locales'
import { offerPlanName, planFeature, planUpgradeDestination, planUpgradeLabel } from '~/shared/offers'
import { planIncluding } from '~/server/utils/dashboard-connections'
import type { NewSalePlanId } from '~/shared/billing-model'
import { BATCH_VIEWER, assertOrganizationWideAccess, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import type { CatalogRow, CatalogRowsFrom, CatalogScreenDocument } from '~/shared/catalog-screen'
import { catalogFilterLink, googleMapsScreenEndpoint } from '~/shared/catalog-routes'

const GOOGLE = { access_type: 'offline', prompt: 'consent select_account' }
interface Choice { id: string; title: string; subtitle?: string | null; image?: string | null; unavailable?: string | null; name?: string }

interface Reader { env: CloudflareEnv; db: D1Database; userId: string; organizationId: string; currentAccountId: string | null; event: H3Event }

/** The linked account, checked as the caller's own and holding the provider's scopes, and its access token. */
async function linkedToken(reader: Reader, accountId: string, providerId: string, scopes: readonly string[]): Promise<string> {
  await requireIntegrationAccount(reader.env, accountId, { userId: reader.userId, currentAccountId: reader.currentAccountId, providerId, scopes })
  return (await linkedAccountAccessToken(reader.env, accountId)).accessToken
}

/** What a linked account can choose, listed in the provider's own fields, and each as the leaf's choice. */
const listed = <T extends object>(list: (reader: Reader, accountId: string) => Promise<T[]>, choice: (item: T, managed: boolean, locale: string) => Choice) => ({
  list,
  read: async (reader: Reader, accountId: string, managed: boolean, locale: string) => (await list(reader, accountId)).map(item => choice(item, managed, locale)),
})

const searchConsoleSites = async (reader: Reader, accountId: string) =>
  (await listSearchConsoleSites(await linkedToken(reader, accountId, 'google', INTEGRATION_SCOPES['google-search-console'])))
    .map(site => ({ site_url: site.siteUrl, permission_level: site.permissionLevel }))

/**
 * What differs per provider on the one connection leaf: which Better Auth provider signs in, how the
 * linked account's choices are read from the provider and whether a
 * connected choice can change.
 */
const PROVIDERS: Partial<Record<IntegrationKey, {
  provider: 'google' | 'facebook' | 'discord' | 'instagram'; params?: Record<string, string>; revisioned?: true; target?: (name: string) => string
  /** Absent for Instagram, whose sign-in is the one account it can connect. */
  list?(reader: Reader, accountId: string): Promise<object[]>
  read(reader: Reader, accountId: string, managed: boolean, locale: string): Promise<Choice[]>
  select(choice: Choice, managed: boolean): Record<string, string>
  selectPath?: string; changeable(managed: boolean): boolean
}>> = {
  'facebook': { provider: 'facebook', revisioned: true, changeable: () => true,
    ...listed(async (reader, accountId) => {
      await requireIntegrationAccount(reader.env, accountId, { userId: reader.userId, currentAccountId: reader.currentAccountId, providerId: 'facebook', scopes: INTEGRATION_SCOPES.facebook })
      return (await listLinkedFacebookPages(reader.env, accountId)).map(page => ({ id: page.id, name: page.name, image: page.picture?.data.url ?? null }))
    }, page => ({ id: page.id, title: page.name, image: page.image })),
    select: choice => ({ page_id: choice.id }) },
  'discord': { provider: 'discord', revisioned: true, changeable: () => true, selectPath: 'channels', target: name => `#${name}`,
    ...listed(async (reader, accountId) => {
      const guilds = await listConnectableGuilds(reader.env, await linkedToken(reader, accountId, 'discord', DISCORD_GRANTED_SCOPES))
      return (await Promise.all(guilds.map(async guild => (await listMessageChannels(reader.env, guild.id))
        .map(channel => ({ id: channel.id, name: channel.name, server: guild.name, image: guild.icon }))))).flat()
    }, channel => ({ id: channel.id, title: `#${channel.name}`, subtitle: channel.server, image: channel.image })),
    select: choice => ({ channel_id: choice.id }) },
  'google-analytics': { provider: 'google', params: GOOGLE, changeable: () => false,
    ...listed(async (reader, accountId) => listGa4Properties(await linkedToken(reader, accountId, 'google', INTEGRATION_SCOPES['google-analytics'])),
      property => ({ id: property.property_id, title: property.property_name, subtitle: property.account_name })),
    select: choice => ({ property_id: choice.id, property_name: choice.title }) },
  'google-search-console': { provider: 'google', params: GOOGLE, changeable: () => false,
    list: searchConsoleSites,
    // The business's own site is offered even when the account does not own it yet: Blawby verifies it with Google.
    read: async (reader, accountId, _managed, locale) => {
      const [sites, own] = await Promise.all([
        searchConsoleSites(reader, accountId),
        organizationPublicUrl(reader.env, reader.db, reader.organizationId),
      ])
      const owned = sites.map(site => ({ id: site.site_url, title: site.site_url }))
      return [...own && !owned.some(site => site.id === own) ? [{ id: own, title: own, subtitle: platformText(locale, 'cms_metadata.integrations.verified_for_you') }] : [], ...owned]
    },
    select: choice => ({ site_url: choice.id }) },
  'google-ads': { provider: 'google', params: GOOGLE, changeable: managed => managed,
    ...listed(async (reader, accountId) => listGoogleAdsAccounts(await linkedToken(reader, accountId, 'google', INTEGRATION_SCOPES['google-ads']), reader.env.GOOGLE_ADS_DEVELOPER_TOKEN), (account, managed, locale) => {
      if (account.error) throw new Error(account.error)
      return {
        id: account.customerId, title: account.descriptiveName || account.formatted_customer_id, subtitle: account.descriptiveName ? account.formatted_customer_id : null,
        unavailable: account.not_enabled ? platformText(locale, 'cms.not_active_yet')
          : account.is_manager ? platformText(locale, 'cms.not_available')
            : managed && account.currencyCode !== 'USD' ? platformText(locale, 'cms.choose_the_account_billed_in_usd_that_you_want_chris_to_manage') : null,
      }
    }),
    select: (choice, managed) => ({ customer_id: choice.id, customer_name: choice.title, ...managed ? { service: 'managed-ads' } : {} }) },
  'meta-ads': { provider: 'facebook', changeable: () => false,
    ...listed(async (reader, accountId) => listMetaAdAccounts(reader.env, await linkedToken(reader, accountId, 'facebook', INTEGRATION_SCOPES['meta-ads'])), (account, _managed, locale) => {
      if (account.error) throw new Error(account.error)
      return { id: account.id, title: account.name, subtitle: `${account.account_id} · ${account.currency}`, unavailable: account.not_enabled ? platformText(locale, 'cms.not_active_yet') : null }
    }),
    select: choice => ({ ad_account_id: choice.id, ad_account_name: choice.title }) },
  'instagram': { provider: 'instagram', revisioned: true, changeable: () => false, target: name => `@${name}`,
    // The one account Instagram authorised is the one row, read from the account this sign-in linked.
    read: async (reader, accountId) => {
      const info = await createAuth(reader.env).api.accountInfo({ headers: reader.event.req.headers, query: { accountId } })
      if (!info?.user.name) throw new Error(platformText(applicationLocale(reader.event), 'cms.instagram_did_not_return_the_account_name'))
      return [{ id: accountId, title: `@${info.user.name}`, image: info.user.image ?? null }]
    },
    select: () => ({}) },
  'youtube': { provider: 'google', params: GOOGLE, revisioned: true, changeable: () => true,
    ...listed(async (reader, accountId) => (await listChannels(await linkedToken(reader, accountId, 'google', INTEGRATION_SCOPES.youtube)))
      .map(channel => ({ id: channel.channel_id, name: channel.title, handle: channel.handle, image: channel.thumbnail_url })),
    channel => ({ id: channel.id, title: channel.name, subtitle: channel.handle, image: channel.image })),
    select: choice => ({ channel_id: choice.id }) },
}

/** What a plan-locked connection says: which plan includes it and, for someone who may change the plan, the way there. */
async function planLock(locale: string, slug: string, organization: Omit<Parameters<typeof roleAllows>[0], 'permissions'>, name: string, entitlement: string) {
  const plan = planIncluding(entitlement) as NewSalePlanId
  const planName = offerPlanName(plan)
  const can = await roleAllows({ ...organization, permissions: { billing: ['update'] } })
  const t = (key: string, values: Record<string, string> = {}) => platformText(locale, `cms_metadata.integrations.${key}`, values)
  return {
    intro: { title: t('included_with_plan', { name, plan: planName }), rows: can ? [] : [{ id: 'ask', label: t('ask_owner_to_upgrade') }] },
    upgrade: can ? [{ id: 'upgrade', label: t('upgrade_to_plan', { plan: planName }), group: 'main', icon: 'i-lucide-lock', to: planUpgradeDestination(`/dashboard/${encodeURIComponent(slug)}`, plan) } satisfies CatalogRow] : [],
  }
}

/** Connections are the whole workspace's: a member whose role reaches only their own work is answered as if the page were not there. */
const assertWorkspaceWide = (event: H3Event, { db, env, organization }: Pick<MemberResources, 'db' | 'env' | 'organization'>) =>
  assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))

/** A connection leaf read as a pane: one of the providers whose choices the leaf reads. */
export const integrationProvider = (key: string): key is IntegrationKey => key in PROVIDERS

/** Managed ads chooses its Google Ads account on the connection's own leaf: this step's address and the introduction it goes back to. */
export interface ManagedAdsStep { params: { service: 'managed-ads'; from: string }; intro: string }
export function managedAdsStep(slug: string, query: Record<string, unknown>): ManagedAdsStep | null {
  if (query.service !== 'managed-ads') return null
  const from = requestedFrom(slug, query.from) ?? 'billing'
  return { params: { service: 'managed-ads', from }, intro: `/dashboard/${encodeURIComponent(slug)}/billing/managed-ads?${new URLSearchParams({ from })}` }
}

/** The rows one connection leaf reads in the page's batch: the plan that may lock it, the connections, and Instagram's stored publishing health. */
function prepareIntegrationLeaf(key: IntegrationKey) {
  const organization = { sql: BATCH_VIEWER.organization }
  const plan = prepareOrganizationPlan(organization)
  const summary = prepareConnectionSummary(organization)
  const social = key === 'instagram' ? prepareSocialConnections(organization) : null
  return {
    statements: [plan.query, ...summary.queries, ...social?.queries ?? []],
    read(event: H3Event, slug: string, managed: ManagedAdsStep | null, { env, organization: business, session, rows }: MemberResources) {
      const spec = PROVIDERS[key]
      if (!spec) throw new HTTPError({ statusCode: 404, message: 'Integration not found' })
      const locale = applicationLocale(event)
      const definition = integrationDefinition(key, locale)
      const locked = Boolean(definition.entitlement && getPlanEntitlements(plan.read(rows[0]!, business.id))[definition.entitlement] !== true)
      const connections = summary.read(rows.slice(1, 1 + summary.queries.length))
      const connection = connections[key.replaceAll('-', '_') as 'facebook'] ?? null
      const socialRows = social ? rows.slice(1 + summary.queries.length) : null
      const health = social && socialRows ? presentSocialConnections(business.id, { dashboardBase: dashboardOrigin(env, { orgSlug: business.slug, locationSlug: null }) }, social.read(socialRows, business.id)) : null
      const t = (name: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${name}`, values)
      const api = `/api/organizations/${encodeURIComponent(business.id)}/integrations/${key}`
      const row = (id: string, label: string, extra: Partial<CatalogRow> = {}): CatalogRow => ({ id, label, group: 'main', icon: definition.logo, ...extra })
      const here = `/dashboard/${encodeURIComponent(slug)}/integrations/${key}`
      const connect = (label: string): Partial<CatalogRow> => ({ icon: 'i-lucide-plug',
        action: { kind: 'connect_integration', label, provider: spec.provider, scopes: [...INTEGRATION_SCOPES[key as keyof typeof INTEGRATION_SCOPES] ?? []], params: spec.params ?? {}, return_path: managed ? `${here}?${new URLSearchParams(managed.params)}` : here } })
      return { spec, locale, t, definition, locked, connection, health, api, row, connect, business, session, here }
    },
  }
}

// Comments and messages reach Messages only once Meta sends them; whether Meta does is asked of Meta, after the leaf paints.
const inboxChecked = (key: IntegrationKey, connection: { target_id?: string | null; target_name?: string | null } | null) =>
  Boolean(connection && (key === 'instagram' || key === 'facebook') && connection.target_id && connection.target_name)

/**
 * One connection leaf: connect, then choose the item, then disconnect, all through the endpoints the provider's connection already has. It paints
 * from the stored connection; what only the provider can answer (the account's choices, whether Meta delivers its inbox) is read after it from
 * the one request `rows_from` names.
 */
export function integrationScreenPane(event: H3Event, slug: string, key: IntegrationKey, accountId: string | null, managed: ManagedAdsStep | null): MemberPane<CatalogScreenDocument> {
  const leaf = prepareIntegrationLeaf(key)
  return { slug, statements: leaf.statements, read: async resources => {
    await assertWorkspaceWide(event, resources)
    const { spec, locale, t, definition, locked, connection, health, api, row, connect, business, session } = leaf.read(event, slug, managed, resources)
    const base: CatalogScreenDocument = { title: definition.name, presentation: dashboardPresentation, fields: [], image_size: 48, rows: [], intro: { title: definition.purpose, rows: [] },
      // Managed ads chooses its Google Ads account here and returns to its introduction.
      ...managed ? { back_to: managed.intro } : {} }
    if (locked) { const lock = await planLock(locale, slug, business, definition.name, definition.entitlement!); return { ...base, intro: lock.intro, rows: lock.upgrade } }
    const rows: CatalogRow[] = []
    if (connection) {
      const name = 'target_name' in connection ? connection.target_name : definition.name
      const through = 'connected_through' in connection && connection.connected_through ? connection.connected_through.email ?? connection.connected_through.name : null
      const failing = connection.status === 'error'
      const state = failing ? t('needs_attention') : connection.status === 'disabled' ? t('not_active_yet') : t('active')
      rows.push(row('connected', spec.target?.(name) ?? name, { status: failing ? 'error' : connection.status === 'disabled' ? 'neutral' : 'success',
        summary: [through && t('linked_by_value_1', { value_1: through }), t('connected_value_1', { value_1: formatTimestamp(connection.connected_at, locale, business.timezone, { dateStyle: 'medium' }) }), state].filter(Boolean).join(' ') }))
    } else if (accountId) {
      rows.push(row('account', session.user.name || session.user.email, { image: session.user.image, summary: t('signed_in_just_now_choose_below_to_finish') }))
    } else {
      rows.push(row('connect', t('connect_value_1', { value_1: definition.provider_name }), { button: 'primary', summary: `${definition.asks} ${t('you_can_disconnect_any_time')}`, ...connect(t('connect_value_1', { value_1: definition.provider_name })) }))
    }
    const problems = health?.channels.find(channel => channel.channel === 'instagram')?.problems ?? []
    if (connection && problems.length) rows.push(row('problems', t('needs_attention'), { icon: 'i-lucide-circle-alert', status: 'error', group: 'choices' }))
    if (connection) {
      const revision = 'revision' in connection ? connection.revision : null
      rows.push(row('disconnect', t('disconnect_value_1', { value_1: definition.provider_name }), { icon: 'i-lucide-unplug', group: 'disconnect',
        action: { kind: 'request', requests: [{ path: `${api}/disconnect`, method: 'POST', body: spec.revisioned && revision ? { revision } : {} }], label: t('disconnect_value_1', { value_1: definition.provider_name }),
          confirm: { title: t('disconnect_value_1', { value_1: definition.provider_name }), detail: definition.asks, confirm_label: t('disconnect_value_1', { value_1: definition.provider_name }), cancel_label: t('cancel') } } }))
    }
    const asks = Boolean(accountId) || Boolean(connection && spec.changeable(Boolean(managed))) || inboxChecked(key, connection && 'target_id' in connection ? connection : null)
    return { ...base, groups: [{ id: 'main', label: '' }, { id: 'choices', label: '' }, { id: 'disconnect', label: '' }], rows,
      ...asks ? { rows_from: { path: integrationRowsPath(slug, key, accountId, managed), loading_label: t('loading') } } : {},
      // What the connection gets the business is said only before anything is connected.
      intro: { icon: definition.logo, title: definition.purpose, ...(!connection && !accountId ? { heading: t('what_you_get') } : {}), rows: connection || accountId ? [] : definition.gains.map((gain, index) => ({ id: `gain:${index}`, label: gain.title, summary: gain.text, icon: gain.icon })) } }
  } }
}

const integrationRowsPath = (slug: string, key: IntegrationKey, accountId: string | null, managed: ManagedAdsStep | null) => '/api/dashboard/integrations/rows?'
  + new URLSearchParams({ org: slug, provider: key, ...accountId ? { account_id: accountId } : {}, ...managed?.params })

/** What signing in again would fix, in words; any other failure is thrown. */
function signInProblem(error: unknown, locale: string, providerName: string): string {
  // Better Auth's own error (Instagram's account read) or the one linkedAccountAccessToken rethrows from it.
  const code = isAPIError(error) ? error.body?.code : error instanceof HTTPError ? (error.data as { code?: string } | undefined)?.code : undefined
  if (code === 'FAILED_TO_GET_ACCESS_TOKEN') return platformText(locale, 'cms.value_1_signed_blawby_out_connect_again', { value_1: providerName })
  // A sign-in that gave Blawby nothing to choose (409) says what is missing; signing in again grants it.
  if (error instanceof HTTPError && error.status === 409) return error.message
  throw error
}

/** What a linked account can choose, in the provider's fields under `field`, for the native apps' own connection leaf. */
export const integrationListHandler = (key: Exclude<IntegrationKey, 'instagram'>, field: 'properties' | 'accounts' | 'choices') => defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) throw new HTTPError({ statusCode: 400, message: 'Organization ID is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'organization_id' } })
  const { env, db, session, organization } = await requireOrganizationAccess(event, organizationId)
  const connection = await readIntegration(db, organization.id, key.replaceAll('-', '_') as IntegrationProvider)
  const site = key === 'google-search-console' ? { site_url: await organizationPublicUrl(env, db, organization.id) } : {}
  const account_id = event.url.searchParams.get('account_id') || connection?.account_id || null
  const answer = (items: object[], error: string | null) => jsonResponse({ success: true, account_id, revision: connection?.revision ?? null, ...site, [field]: items, error }, { headers: { 'cache-control': 'private, no-store' } })
  if (!account_id) return answer([], null)
  const locale = applicationLocale(event)
  const definition = integrationDefinition(key, locale)
  const items = await PROVIDERS[key]!.list!({ env, db, userId: session.user.id, organizationId: organization.id, currentAccountId: connection?.account_id ?? null, event }, account_id)
    .catch((error: unknown) => signInProblem(error, locale, definition.provider_name))
  if (typeof items === 'string') return answer([], items)
  return answer(items, items.length || 'site_url' in site ? null : platformText(locale, 'cms.this_account_has_no_value_1_to_choose_from', { value_1: definition.items?.plural ?? '' }))
})

/** The leaf's rows only the provider answers: whether Meta delivers the inbox, and what the account can choose or why the provider refused. */
export async function readIntegrationRows(event: H3Event, slug: string, key: IntegrationKey, accountId: string | null, managed: ManagedAdsStep | null): Promise<CatalogRowsFrom> {
  const leaf = prepareIntegrationLeaf(key)
  const resources = await readDashboardMemberResources(event, { slug }, leaf.statements)
  await assertWorkspaceWide(event, resources)
  const { spec, locale, t, definition, locked, connection, api, row, connect, business, here } = leaf.read(event, slug, managed, resources)
  if (locked) return { rows: [] }
  const { env, db, userId } = resources
  const target = connection && 'target_id' in connection && connection.target_id && connection.target_name ? connection : null
  // A sign-in the provider has ended (Facebook's tokens expire with no refresh), or one that granted nothing to choose, is answered with Connect again.
  const reads = async () => {
    const inbox = target && inboxChecked(key, target)
      ? await readLinkedAccount(env, target.account_id)
        .then(account => metaInboxSubscribed(env, key as 'instagram' | 'facebook', { account_id: target.account_id, target_id: target.target_id!, target_name: target.target_name! }, account?.scope ?? null))
        .then(subscribed => subscribed ? null : t('comments_and_messages_do_not_reach_messages_yet'))
      : null
    // Signing in again offers the connected account or Page again: choosing it stores the new sign-in's selection
    // and, for Instagram and Facebook, subscribes it, which Meta lets no one read back for an Instagram account.
    const signedIn = accountId ?? null
    const reading = signedIn ?? (connection && spec.changeable(Boolean(managed)) ? connection.account_id ?? null : null)
    const choices = reading ? await spec.read({ env, db, userId, organizationId: business.id, currentAccountId: connection?.account_id ?? null, event }, reading, Boolean(managed), locale) : []
    return { inbox, signedIn, reading, choices }
  }
  const read = await reads().catch((error: unknown) => signInProblem(error, locale, definition.provider_name))
  if (typeof read === 'string') return { rows: [row('signed-out', read, { ...connect(t('connect_value_1', { value_1: definition.provider_name })), icon: 'i-lucide-circle-alert', status: 'error', group: 'choices' })], group_labels: { choices: '' } }
  const { inbox, signedIn, reading, choices } = read
  const revision = connection && 'revision' in connection ? connection.revision : null
  const current = connection && 'target_id' in connection ? connection.target_id : null
  const rows: CatalogRow[] = []
  if (inbox) rows.push(row('inbox', inbox, { ...connect(t('connect_value_1', { value_1: definition.provider_name })), icon: 'i-lucide-circle-alert', status: 'error', group: 'choices' }))
  if (reading && !choices.length) rows.push(row('none', t('this_account_has_no_value_1_to_choose_from', { value_1: definition.items?.plural ?? '' }), { group: 'choices', icon: 'i-lucide-info' }))
  for (const choice of choices.filter(choice => signedIn || choice.id !== current)) {
    rows.push({ id: `choice:${choice.id}`, label: choice.title, summary: choice.unavailable ?? choice.subtitle ?? undefined, image: choice.image, group: 'choices',
      ...choice.unavailable ? {} : { action: { kind: 'request', requests: [{ path: `${api}/${spec.selectPath ?? 'select'}`, method: 'POST', body: {
        account_id: reading!, ...spec.select(choice, Boolean(managed)), ...spec.revisioned && revision ? { revision } : {}, ...managed && revision ? { revision } : {},
      } }], label: managed ? t('use_this_account') : t('connect_this_value_1', { value_1: definition.items?.noun ?? '' }),
      // Managed ads goes on from its introduction; any other choice made after signing in returns to the connection itself, which no longer asks.
      ...managed ? { return_to: managed.intro } : signedIn ? { return_to: here } : {} } } })
  }
  // An account with nothing it can choose signs in with another.
  if (signedIn && !connection && !choices.some(choice => !choice.unavailable)) rows.push(row('another-account', t('use_another_account'), { group: 'choices', ...connect(t('use_another_account')) }))
  return { rows, group_labels: { choices: choices.length ? t('which_value_1_is_this_business', { value_1: definition.items?.noun ?? '' }) : '' } }
}

/** Google Maps is per location: a list of locations, each a leaf that connects, re-imports or changes its one place. */
export function googleMapsScreenPane(event: H3Event, slug: string, locationSlug: string | null, search: boolean): MemberPane<CatalogScreenDocument> {
  const plan = prepareOrganizationPlan({ sql: BATCH_VIEWER.organization })
  const summary = prepareConnectionSummary({ sql: BATCH_VIEWER.organization })
  // A home's address is a location with no photo of its own: its row shows the home's cover photo, as the Vue list did.
  const covers = { query: `SELECT pl.location_id, ma.kind, ma.public_url, ma.thumbnail_url FROM product_locations pl
      JOIN products p ON p.organization_id = pl.organization_id AND p.id = pl.product_id AND p.kind = 'stay' AND p.active = 1
      JOIN media_placements mp ON mp.organization_id = p.organization_id AND mp.owner_type = 'product' AND mp.owner_id = p.id AND mp.slot = 'image' AND mp.sort_order = 0 AND mp.status = 'active'
      JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.status = 'active'
     WHERE pl.organization_id = ${BATCH_VIEWER.organization} AND pl.active = 1 ORDER BY pl.location_id, p.created_at, p.id`, params: [] }
  const statements = [plan.query, ...summary.queries, covers]
  return { slug, statements, read: async resources => {
    await assertWorkspaceWide(event, resources)
    const { organization, rows } = resources
    const locale = applicationLocale(event)
    const t = (name: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${name}`, values)
    const definition = integrationDefinition('google-maps', locale)
    const locked = Boolean(definition.entitlement && getPlanEntitlements(plan.read(rows[0]!, organization.id))[definition.entitlement] !== true)
    const cover = (locationId: string) => (rows.at(-1)!.results as Array<{ location_id: string; kind: string; public_url: string | null; thumbnail_url: string | null }>)
      .filter(row => row.location_id === locationId).map(row => mediaStillUrl(row)).find(Boolean) ?? null
    const locations = summary.read(rows.slice(1, 1 + summary.queries.length)).google_maps.map(place => ({ ...place, image: place.image ?? cover(place.id) }))
    const base = `/dashboard/${encodeURIComponent(slug)}/integrations/google-maps`
    const shell = { presentation: dashboardPresentation, fields: [] as CatalogScreenDocument['fields'], image_size: 48 }
    const facts = (place: typeof locations[number]) => [
      place.rating === null ? platformText(locale, 'cms_metadata.menu.no_ratings') : `★ ${place.rating} · ${t('value_1_reviews', { value_1: place.review_count ?? 0 })}`, place.address].filter(Boolean).join(' · ')
    const lock = locked ? await planLock(locale, slug, organization, definition.name, definition.entitlement!) : null
    if (!locationSlug) {
      const shown = locations.filter(place => !locked || place.google_place_id)
      return { ...shell, title: definition.name, ...lock ? { intro: lock.intro } : {}, rows: [...lock?.upgrade ?? [], ...shown.map(place => ({
        id: place.slug, label: place.title, image: place.image, icon: 'i-lucide-map-pin', to: `${base}/${place.slug}`,
        document: { kind: 'catalog_screen' as const, endpoint: googleMapsScreenEndpoint(slug, place.slug) },
        summary: place.google_place_id ? facts(place) : t('not_connected'), status: place.google_place_id ? 'success' as const : 'neutral' as const }))],
        ...locations.length ? {} : { empty_title: t('add_a_location_first_then_connect_it_to_its_google_maps_place') } }
    }
    const place = locations.find(candidate => candidate.slug === locationSlug)
    if (!place) throw new HTTPError({ statusCode: 404, message: t('location_not_found') })
    const sync = '/api/integrations/google-places/sync'
    const mine = { organization_id: organization.id, location_id: place.id }
    if (!locked && (search || !place.google_place_id)) {
      return { ...shell, title: place.title, back_to: base, rows: [], place_search: { ...mine, autocomplete_path: '/api/dashboard/google-places/autocomplete', sync_path: sync,
        label: t('find_this_location_on_google_maps'), description: t('picking_it_connects_it_and_imports_its_address_phone_opening_hours_timezone'), connecting_label: t('connecting_to_google_maps'),
        failure: t('google_maps_import_failed'), retry_label: t('retry'), initial: place.title } }
    }
    const detail = [place.phone, place.website_url, place.last_synced_at ? t('updated_value_1', { value_1: formatTimestamp(place.last_synced_at, locale, place.timezone, { dateStyle: 'medium' }) }) : t('not_updated_from_google_yet')].filter((line): line is string => Boolean(line))
    return { ...shell, title: place.title, back_to: base, ...lock ? { intro: lock.intro } : {}, groups: [{ id: 'place', label: '' }, { id: 'actions', label: '' }], rows: [
      ...lock?.upgrade.map(row => ({ ...row, group: 'actions' })) ?? [],
      { id: 'place', group: 'place', label: place.title, summary: facts(place), image: place.image, icon: 'i-lucide-map-pin', lines: detail, status: 'success' },
      ...locked ? [] : [
        { id: 'reimport', group: 'actions', label: t('re_import_details_from_google_maps'), icon: 'i-lucide-refresh-cw', action: { kind: 'request' as const, label: t('re_import_details_from_google_maps'),
          requests: [{ path: sync, method: 'POST' as const, body: mine }],
          confirm: { title: t('re_import_details_from_google_maps_72a07f'), detail: `${place.title}: ${t('address_phone_website_opening_hours_and_timezone')}`, confirm_label: t('replace_with_google_maps_details'), cancel_label: t('cancel') } } },
        { id: 'different', group: 'actions', label: t('connect_a_different_place'), icon: 'i-lucide-search', to: `${base}/${place.slug}?search=true`,
          document: { kind: 'catalog_screen' as const, endpoint: googleMapsScreenEndpoint(slug, place.slug, true) } },
      ],
    ] }
  } }
}

/** The Vrbo leaf's batch: the plan that may lock it and the homes with their Channex mappings. */
function prepareVrboLeaf(event: H3Event, slug: string) {
  const plan = prepareOrganizationPlan({ sql: BATCH_VIEWER.organization })
  const homes = prepareVrboHomes({ sql: BATCH_VIEWER.organization })
  return {
    statements: [plan.query, ...homes.queries],
    read({ env, organization, rows }: MemberResources) {
      if (!vrboEnabled(env)) throw new HTTPError({ statusCode: 404, message: 'Vrbo setup is unavailable', data: { code: 'VRBO_UNAVAILABLE' } })
      const locale = applicationLocale(event)
      const entitled = getPlanEntitlements(plan.read(rows[0]!, organization.id)).channel_sync === true
      const t = (name: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${name}`, values)
      const api = `/api/organizations/${encodeURIComponent(organization.id)}/integrations/vrbo`
      const home = (mapping: { product_id: string; name: string; image: string | null }, status: 'connected' | 'needs_review' | 'not_connected'): CatalogRow => ({
        id: mapping.product_id, label: mapping.name, image: mapping.image,
        summary: status === 'needs_review' ? t('needs_attention') : status === 'connected' ? t('active') : t('not_connected'),
        status: status === 'connected' ? 'success' : status === 'needs_review' ? 'error' : 'neutral',
        action: { kind: 'channex_setup', label: platformText(locale, status === 'not_connected' ? 'cms_semantics.connect_vrbo' : 'cms_semantics.manage_in_channex'), product_id: mapping.product_id,
          start_path: `${api}/start`, complete_path: `${api}/complete`, done_label: t('done_with_channex'), preparing: t('could_not_open_channex_setup') } })
      return { locale, t, entitled, mappings: entitled ? homes.read(rows.slice(1)) : [], home, slug }
    },
  }
}

/**
 * Vrbo: each home is authorised on its own in Channex's page, with no account of ours. A home never set up paints as it is; whether a set-up
 * home's Vrbo channel sells it only Channex knows, so those rows are read after the screen paints.
 */
export function vrboScreenPane(event: H3Event, slug: string): MemberPane<CatalogScreenDocument> {
  const leaf = prepareVrboLeaf(event, slug)
  return { slug, statements: leaf.statements, read: async resources => {
    await assertWorkspaceWide(event, resources)
    const { locale, t, entitled, mappings, home } = leaf.read(resources)
    const definition = integrationDefinition('vrbo', locale)
    const base = { title: definition.name, presentation: dashboardPresentation, fields: [] as CatalogScreenDocument['fields'], image_size: 48, intro: { title: definition.purpose, rows: [] as CatalogRow[] } }
    if (!entitled) { const lock = await planLock(locale, slug, resources.organization, definition.name, definition.entitlement!); return { ...base, intro: lock.intro, rows: lock.upgrade } }
    const asks = mappings.some(mapping => mapping.property_id !== null && mapping.rate_plan_id !== null)
    return { ...base, rows: mappings.map((mapping): CatalogRow => mapping.property_id === null || mapping.rate_plan_id === null ? home(mapping, 'not_connected')
      : { id: mapping.product_id, label: mapping.name, image: mapping.image }),
    ...asks ? { rows_from: { path: '/api/dashboard/integrations/rows?' + new URLSearchParams({ org: slug, provider: 'vrbo' }), loading_label: t('loading') } } : {},
    ...mappings.length ? {} : { empty_title: t('add_a_home_in_catalog_then_return_here_to_connect_it_to'),
      primary_action: { id: 'catalog', label: t('catalog'), icon: 'i-lucide-package', ...catalogFilterLink(slug, 'stay') } } }
  } }
}

/** Each set-up home's Vrbo state, from Channex. */
export async function readVrboRows(event: H3Event, slug: string): Promise<CatalogRowsFrom> {
  const leaf = prepareVrboLeaf(event, slug)
  const resources = await readDashboardMemberResources(event, { slug }, leaf.statements)
  await assertWorkspaceWide(event, resources)
  const { entitled, mappings, home } = leaf.read(resources)
  if (!entitled) return { rows: [] }
  const statuses = await vrboHomeStatuses(resources.env, mappings.filter(mapping => mapping.property_id !== null && mapping.rate_plan_id !== null))
  return { rows: statuses.map(status => home(status, status.status)) }
}

const AIRBNB_LABELS = {
  connect_another: 'cms.connect_another_airbnb_account', account: 'cms.account', accounts: 'cms.accounts', linked: 'cms.value_1_linked', select_all: 'cms.select_all',
  select_none: 'cms.select_none', status_syncing: 'cms.syncing', status_not_syncing: 'cms.not_syncing', status_waiting: 'cms.waiting_to_sync', status_attention: 'cms.needs_attention', backup: 'cms.looks_like_a_backup_listing', selected_count: 'cms.value_1_of_value_2_selected', disconnect: 'cms.disconnect_airbnb_account', disconnect_detail: 'cms.disconnect_airbnb_account_detail', booking_settings: 'cms.airbnb_listing_booking_settings', retry_disconnecting: 'cms.retry_disconnecting', airbnb: 'cms.airbnb', missing_title: 'cms.missing_from_airbnb',
  missing_detail: 'cms.airbnb_no_longer_lists_these_homes_on_this_account_stopping_airbnb_sync', stop_sync: 'cms.stop_airbnb_sync', checked_lead: 'cms.checked_listings_keep_their_calendar_prices_and_guest_messages_in_sync_with',
  empty: 'cms.airbnb_returned_no_listings_for_this_account_check_that_you_connected_your', add_details: 'cms.add_details', draft: 'cms.draft', done: 'cms.done',
  cancel: 'cms.cancel', retry: 'cms.retry', details_intro: 'cms.airbnb_didn_t_include_these_details_add_them_once_they_re_saved', location: 'cms.location', contact: 'cms.contact', team: 'cms.team',
  syncing_count: 'cms.value_1_of_value_2_syncing', updating: 'cms.updating_value_1', needs_attention: 'cms.needs_attention_value_1', sync_items: 'cms_metadata.integrations.sync_items',
  read_connection: 'cms.the_airbnb_connection_could_not_be_read', read_progress: 'cms.the_sync_progress_could_not_be_read', read_details: 'cms.the_listing_details_could_not_be_read',
  start_change: 'cms.the_change_could_not_be_started', disconnect_failed: 'cms.airbnb_could_not_be_disconnected', stop_items: 'cms_metadata.integrations.stop_syncing_items',
  update_items: 'cms_metadata.integrations.update_items', reviews_imported: 'cms.airbnb_reviews_imported',
  reviews_updated: 'cms.airbnb_reviews_updated', reviews_failed: 'cms.airbnb_reviews_failed',
} as const

/** Airbnb sync: the checklist reads and writes through the connection's own endpoints; the document names them and says every word. */
export function airbnbScreenPane(event: H3Event, slug: string): MemberPane<CatalogScreenDocument> {
  const plan = prepareOrganizationPlan({ sql: BATCH_VIEWER.organization })
  const business = organizationFeaturesQuery({ sql: BATCH_VIEWER.organization })
  const channel = { query: `SELECT status FROM channex_connections WHERE organization_id = ${BATCH_VIEWER.organization} ORDER BY status = 'connected' DESC, connected_at, id LIMIT 1`, params: [] }
  return { slug, statements: [plan.query, business, channel], read: async resources => {
    await assertWorkspaceWide(event, resources)
    const { organization, rows: batch } = resources
    const locale = applicationLocale(event)
    const definition = integrationDefinition('airbnb', locale)
    const effective_plan = plan.read(batch[0]!, organization.id)
    const features = organizationFeaturesFromRow(batch[1]!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0])
    const connected = (batch[2]!.results[0] as { status: string } | undefined)?.status === 'connected'
    // Counts and names reach the client as markers it replaces, since they change while the screen is open.
    const labels = Object.fromEntries(Object.entries(AIRBNB_LABELS).map(([name, key]) => [name, platformText(locale, key, { value_1: '§1§', value_2: '§2§', items: '§1§' })]))
    const canManage = await roleAllows({ ...organization, permissions: { integrations: ['update'] } })
    const canBill = await roleAllows({ ...organization, permissions: { billing: ['update'] } })
    const entitled = getPlanEntitlements(effective_plan).channel_sync === true
    Object.assign(labels, {
      connect: platformText(locale, 'cms.connect_value_1', { value_1: definition.provider_name }),
      airbnb_declined: platformText(locale, 'cms.could_not_start_the_airbnb_connection'), billing: planUpgradeLabel(planFeature('airbnb_sync').plan, locale),
      locked: platformText(locale, 'cms.an_owner_of_value_1_can_turn_this_on_from_plan_and', { value_1: organization.name }),
      stopping: platformText(locale, 'cms.stopping_sync'), preparing: platformText(locale, 'cms.preparing_your_home'), unfinished: platformText(locale, 'cms.setup_didn_t_finish_it_finishes_when_you_apply'),
    })
    const migrates = features.includes('stays') && await roleAllows({ ...organization, permissions: { operations: ['update'] } })
    const rows: CatalogRow[] = [
      { id: 'homes', label: platformText(locale, 'cms.manage_value_1', { value_1: platformText(locale, 'cms.homes_cd6688') }), icon: 'i-lucide-house', ...catalogFilterLink(slug, 'stay') },
      ...migrates ? [{ id: 'hostaway-migration', label: platformText(locale, 'cms.migrate_from_hostaway'), icon: 'i-lucide-arrow-right-left', to: `/dashboard/${encodeURIComponent(slug)}/integrations/hostaway-migration` }] : [],
    ]
    // Airbnb sync opens like every other connection: its mark and purpose, and what it gets the business until it is connected.
    return { title: definition.name, presentation: dashboardPresentation, fields: [], rows,
      intro: { icon: definition.logo, title: definition.purpose, ...connected ? {} : { heading: platformText(locale, 'cms.what_you_get') },
        rows: connected ? [] : definition.gains.map((gain, index) => ({ id: `gain:${index}`, label: gain.title, summary: gain.text, icon: gain.icon })) },
      airbnb_sync: { api_path: `/api/organizations/${encodeURIComponent(organization.id)}/integrations/airbnb`, entitled, can_manage: canManage,
        products_to: `/dashboard/${encodeURIComponent(slug)}/products`, ...canBill ? { billing_to: planUpgradeDestination(`/dashboard/${encodeURIComponent(slug)}`, planFeature('airbnb_sync').plan), quote_path: `/api/organizations/${encodeURIComponent(organization.id)}/billing/homes` } : {},
        noun: definition.items?.noun ?? '', plural: definition.items?.plural ?? '', labels } }
  } }
}
