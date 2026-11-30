import { authClient } from '~/lib/auth-client'
import { INTEGRATION_SCOPES } from '~/shared/organization-settings'
import type { IntegrationKey } from '~/shared/integrations'
import type { ConnectedIntegration, IntegrationsSummary } from '~/pages/dashboard/[org_slug]/integrations.vue'

/*
  What differs per provider on the one integration leaf
  (pages/dashboard/[org_slug]/integrations/[provider].vue): which Better Auth
  provider signs in, which endpoint lists the choices, how a choice is saved,
  and whether a connected choice can be changed. Everything a host sees —
  title, purpose, what you get, what the provider asks, the noun — is the
  definition in shared/integrations.ts. Airbnb, Google Calendar and Google
  Maps keep their own screens, which render the same leaf.
*/

type DashboardApi = ReturnType<typeof useDashboardApi>

/** One provider item the host can choose: a Page, a property, an ad account, a home. */
export interface IntegrationChoice {
  id: string
  title: string
  subtitle?: string | null
  /** The provider's picture for it, when the list we already read carries one. */
  image?: string | null
  /** Why it cannot be chosen, said on its row. */
  unavailable?: string | null
}

export interface IntegrationChoices {
  /** The linked account the list was read through. */
  account_id: string | null
  choices: IntegrationChoice[]
  /** Why the provider would not list them. */
  error: string | null
  /** The account itself, where the provider names it without another call (Instagram). */
  account?: { name: string; image: string | null } | null
}

export interface IntegrationContext {
  organization_id: string
  /** `/api/organizations/:id/integrations/:provider` */
  api: string
  fetch: DashboardApi
  /** The account the host just signed in with; null reads through the connected one. */
  account_id: string | null
  /** Google Ads opened from managed ads (`?service=managed-ads`). */
  managed: boolean
}

/** A provider connected through Better Auth's linked account and one chosen item. */
export interface ConnectionAdapter {
  kind: 'connection'
  connection: (summary: IntegrationsSummary) => ConnectedIntegration | null
  /** How the connected item's name reads on its row: `#general`, `@shop`. */
  target?: (name: string) => string
  oauth: { provider: string; scopes: readonly string[]; params?: Record<string, string> }
  /** The list is read through the auth client, which carries the session cookie only from the browser. */
  browser?: true
  choices: (context: IntegrationContext) => Promise<IntegrationChoices>
  /** `revision`: the connection the screen shows (null when none), so a change replaces only that one. */
  select: (context: IntegrationContext & { account_id: string }, choice: IntegrationChoice, revision: string | null) => Promise<void>
  /** Disconnect names the revision of the connection shown, which this provider's endpoint checks. */
  revisioned?: true
  /**
   * Where the server takes a new choice for a connected integration; read-only otherwise.
   * The server takes it only through the changer's own linked account, so the page also
   * requires the connection to be the viewer's.
   */
  changeable: (context: { managed: boolean }) => boolean
  /** Problems the provider reports about the connected item, said on its row. */
  problems?: (context: IntegrationContext) => Promise<string | null>
}

export type VrboStatus = 'not_connected' | 'connected' | 'needs_review'
export interface VrboHome { product_id: string; name: string; image: string | null; status: VrboStatus }

/** Homes each authorised on their own, in Channex's page, with no account of ours. */
export interface HomesAdapter {
  kind: 'homes'
  homes: (context: Pick<IntegrationContext, 'api' | 'fetch'>) => Promise<{ entitled: boolean; homes: VrboHome[] }>
  /** Opens the home's setup; null while Channex is still preparing it. */
  start: (context: Pick<IntegrationContext, 'api' | 'fetch'>, productId: string) => Promise<string | null>
  /** Reads the home's connection again once the host is done in Channex. */
  complete: (context: Pick<IntegrationContext, 'api' | 'fetch'>, productId: string) => Promise<void>
}

export type IntegrationAdapter = ConnectionAdapter | HomesAdapter

const isSuccess = (value: unknown): value is { success: true } => isRecord(value) && value.success === true
const nullableString = (value: unknown): value is string | null => value === null || typeof value === 'string'
/** Every list endpoint answers with the account it read through and, failing, the provider's reason. */
const isListing = <K extends string>(key: K) => (value: unknown): value is Record<K, unknown[]> & { account_id: string | null; error: string | null } =>
  isRecord(value) && nullableString(value.account_id) && nullableString(value.error) && Array.isArray(value[key])
/** The connected account, read through; the account just signed in with, named. */
const accountQuery = ({ account_id }: IntegrationContext) => account_id ? { account_id } : {}

const facebook: ConnectionAdapter = {
  kind: 'connection',
  connection: summary => summary.facebook,
  revisioned: true,
  oauth: { provider: 'facebook', scopes: INTEGRATION_SCOPES.facebook },
  async choices(context) {
    const data = await context.fetch(`${context.api}/pages`, { query: accountQuery(context), validate: isListing('choices') })
    const pages = data.choices as Array<{ id: string; name: string; image: string | null }>
    return { account_id: data.account_id, error: data.error, choices: pages.map(page => ({ id: page.id, title: page.name, image: page.image })) }
  },
  async select(context, choice, revision) {
    await context.fetch(`${context.api}/select`, { method: 'POST', body: { account_id: context.account_id, page_id: choice.id, revision: revision ?? undefined }, validate: isSuccess })
  },
  changeable: () => true,
}

const discord: ConnectionAdapter = {
  kind: 'connection',
  connection: summary => summary.discord,
  revisioned: true,
  target: name => `#${name}`,
  oauth: { provider: 'discord', scopes: INTEGRATION_SCOPES.discord },
  async choices(context) {
    const data = await context.fetch(`${context.api}/channels`, { query: accountQuery(context), validate: isListing('choices') })
    const channels = data.choices as Array<{ id: string; name: string; server: string; image: string | null }>
    return { account_id: data.account_id, error: data.error, choices: channels.map(channel => ({ id: channel.id, title: `#${channel.name}`, subtitle: channel.server, image: channel.image })) }
  },
  async select(context, choice, revision) {
    await context.fetch(`${context.api}/channels`, { method: 'POST', body: { account_id: context.account_id, channel_id: choice.id, revision: revision ?? undefined }, validate: isSuccess })
  },
  changeable: () => true,
}

const googleAnalytics: ConnectionAdapter = {
  kind: 'connection',
  connection: summary => summary.google_analytics,
  oauth: { provider: 'google', scopes: INTEGRATION_SCOPES['google-analytics'], params: { access_type: 'offline', prompt: 'consent select_account' } },
  async choices(context) {
    const data = await context.fetch(`${context.api}/properties`, { query: accountQuery(context), validate: isListing('properties') })
    const properties = data.properties as Array<{ account_name: string; property_id: string; property_name: string }>
    return { account_id: data.account_id, error: data.error, choices: properties.map(property => ({ id: property.property_id, title: property.property_name, subtitle: property.account_name })) }
  },
  async select(context, choice) {
    await context.fetch(`${context.api}/select`, { method: 'POST', body: { account_id: context.account_id, property_id: choice.id, property_name: choice.title }, validate: isSuccess })
  },
  // The server refuses a second property until the first is disconnected.
  changeable: () => false,
}

const googleSearchConsole: ConnectionAdapter = {
  kind: 'connection',
  connection: summary => summary.google_search_console,
  oauth: { provider: 'google', scopes: INTEGRATION_SCOPES['google-search-console'], params: { access_type: 'offline', prompt: 'consent select_account' } },
  async choices(context) {
    const data = await context.fetch(`${context.api}/sites`, { query: accountQuery(context), validate: (value): value is { account_id: string | null; error: string | null; site_url: string | null; properties: Array<{ site_url: string }> } =>
      isListing('properties')(value) && nullableString((value as { site_url?: unknown }).site_url) })
    // This website's own address is offered even before the account owns it: Blawby verifies it by serving the tag.
    const owned = data.properties.map(property => ({ id: property.site_url, title: property.site_url }))
    const own = data.site_url
    const choices = own && !owned.some(choice => choice.id === own) ? [{ id: own, title: own, subtitle: 'Blawby verifies it for you' }, ...owned] : owned
    return { account_id: data.account_id, error: data.error, choices }
  },
  async select(context, choice) {
    await context.fetch(`${context.api}/select`, { method: 'POST', body: { account_id: context.account_id, site_url: choice.id }, validate: isSuccess })
  },
  changeable: () => false,
}

const googleAds: ConnectionAdapter = {
  kind: 'connection',
  connection: summary => summary.google_ads,
  oauth: { provider: 'google', scopes: INTEGRATION_SCOPES['google-ads'], params: { access_type: 'offline', prompt: 'consent select_account' } },
  async choices(context) {
    const data = await context.fetch(`${context.api}/accounts`, { query: accountQuery(context), validate: isListing('accounts') })
    const accounts = data.accounts as Array<{ customerId: string; formatted_customer_id: string; descriptiveName: string | null; currencyCode?: string; is_manager?: boolean; not_enabled?: true; error?: string }>
    return {
      account_id: data.account_id, error: data.error,
      choices: accounts.map(account => ({
        id: account.customerId,
        title: account.descriptiveName || account.formatted_customer_id,
        subtitle: account.descriptiveName ? account.formatted_customer_id : null,
        // Each account that cannot be chosen says why on its own row.
        unavailable: account.error ? account.error
          : account.not_enabled ? 'Cancelled or not set up in Google Ads.'
            : account.is_manager ? 'A manager account has no campaigns of its own. Choose one of the accounts it manages.'
              : context.managed && account.currencyCode !== 'USD' ? `Billed in ${account.currencyCode ?? 'another currency'}. Managed ads needs an account billed in USD.` : null,
      })),
    }
  },
  async select(context, choice, revision) {
    await context.fetch(`${context.api}/select`, {
      method: 'POST',
      body: { account_id: context.account_id, customer_id: choice.id, customer_name: choice.title, ...(context.managed ? { service: 'managed-ads', revision } : {}) },
      validate: isSuccess,
    })
  },
  // Managed ads may move to another account billed in USD; otherwise the server refuses a second account.
  changeable: ({ managed }) => managed,
}

const metaAds: ConnectionAdapter = {
  kind: 'connection',
  connection: summary => summary.meta_ads,
  oauth: { provider: 'facebook', scopes: INTEGRATION_SCOPES['meta-ads'] },
  async choices(context) {
    const data = await context.fetch(`${context.api}/accounts`, { query: accountQuery(context), validate: isListing('accounts') })
    const accounts = data.accounts as Array<{ id: string; account_id: string; name: string; currency: string; not_enabled?: boolean; error?: string }>
    return {
      account_id: data.account_id, error: data.error,
      choices: accounts.map(account => ({
        id: account.id, title: account.name, subtitle: `${account.account_id} · ${account.currency}`,
        unavailable: account.error ?? (account.not_enabled ? 'Disabled or not active in Meta Ads.' : null),
      })),
    }
  },
  async select(context, choice) {
    await context.fetch(`${context.api}/select`, { method: 'POST', body: { account_id: context.account_id, ad_account_id: choice.id, ad_account_name: choice.title }, validate: isSuccess })
  },
  changeable: () => false,
}

const instagram: ConnectionAdapter = {
  kind: 'connection',
  connection: summary => summary.instagram,
  revisioned: true,
  target: name => `@${name}`,
  oauth: { provider: 'instagram', scopes: [] },
  browser: true,
  // The one account Instagram authorised is the one row: read from the account this sign-in linked, never every credential.
  async choices(context) {
    if (!context.account_id) return { account_id: null, choices: [], error: null }
    const { data, error } = await authClient.accountInfo({ query: { accountId: context.account_id } })
    if (error) throw new Error(error.message || 'Could not read the Instagram account you authorized.')
    if (!data?.user.name) throw new Error('Instagram did not return the account name.')
    const account = { name: `@${data.user.name}`, image: data.user.image ?? null }
    return { account_id: context.account_id, error: null, account, choices: [{ id: context.account_id, title: account.name, image: account.image }] }
  },
  async select(context) {
    await context.fetch(`${context.api}/select`, { method: 'POST', body: { account_id: context.account_id }, validate: isSuccess })
  },
  changeable: () => false,
  async problems(context) {
    const health = await context.fetch('/api/integrations/social-connections', {
      query: { organizationId: context.organization_id },
      validate: (value): value is { channels: Array<{ channel: string; problems: Array<{ code: string; message: string }> }> } => isRecord(value) && Array.isArray(value.channels),
    })
    const problems = health.channels.find(channel => channel.channel === 'instagram')?.problems ?? []
    return problems.length ? problems.map(problem => problem.message).join(' ') : null
  },
}

const youtube: ConnectionAdapter = {
  kind: 'connection',
  connection: summary => summary.youtube,
  revisioned: true,
  oauth: { provider: 'google', scopes: INTEGRATION_SCOPES.youtube, params: { access_type: 'offline', prompt: 'consent select_account' } },
  async choices(context) {
    const data = await context.fetch(`${context.api}/channels`, { query: accountQuery(context), validate: isListing('choices') })
    const channels = data.choices as Array<{ id: string; name: string; handle: string | null; image: string | null }>
    return { account_id: data.account_id, error: data.error, choices: channels.map(channel => ({ id: channel.id, title: channel.name, subtitle: channel.handle, image: channel.image })) }
  },
  async select(context, choice, revision) {
    await context.fetch(`${context.api}/select`, { method: 'POST', body: { account_id: context.account_id, channel_id: choice.id, revision: revision ?? undefined }, validate: isSuccess })
  },
  // Read again when connected, so the row shows the channel's handle and picture.
  changeable: () => true,
}

const vrboStatuses: readonly VrboStatus[] = ['not_connected', 'connected', 'needs_review']
const vrbo: HomesAdapter = {
  kind: 'homes',
  async homes({ api, fetch }) {
    return await fetch(api, {
      validate: (value): value is { entitled: boolean; homes: VrboHome[] } => isRecord(value) && typeof value.entitled === 'boolean' && Array.isArray(value.homes)
        && value.homes.every(home => isRecord(home) && typeof home.product_id === 'string' && typeof home.name === 'string' && nullableString(home.image)
          && vrboStatuses.includes(home.status as VrboStatus)),
    })
  },
  async start({ api, fetch }, productId) {
    const response = await fetch(`${api}/start`, {
      method: 'POST',
      body: { product_id: productId },
      validate: (value): value is { url: string } | { preparing: true } => isRecord(value)
        && ((typeof value.url === 'string' && value.url.startsWith('https://')) || value.preparing === true),
    })
    return 'url' in response ? response.url : null
  },
  async complete({ api, fetch }, productId) {
    await fetch(`${api}/complete`, { method: 'POST', body: { product_id: productId }, validate: isSuccess })
  },
}

export const INTEGRATION_ADAPTERS: Partial<Record<IntegrationKey, IntegrationAdapter>> = {
  'facebook': facebook,
  'instagram': instagram,
  'discord': discord,
  'google-analytics': googleAnalytics,
  'google-search-console': googleSearchConsole,
  'google-ads': googleAds,
  'meta-ads': metaAds,
  'vrbo': vrbo,
  'youtube': youtube,
}
