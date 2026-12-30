import { HTTPError, type H3Event } from 'nitro'
import { cloudflareEnv } from '~/server/utils/api-response'
import { createAuth } from '~/server/utils/auth'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { platformAccountsEndpoint } from '~/shared/catalog-routes'
import { canOpenPlatformAccounts } from '~/server/utils/platform-admin-access'

export const PLATFORM_ACCOUNTS_PAGE_SIZE = 50

/** Every account on the platform, listed by Better Auth's admin plugin, each with the one action it has: act as that person. */
export async function readPlatformAccountsScreen(event: H3Event, slug: string, offset: number, userId: string | null): Promise<CatalogScreenDocument> {
  const { session, organization } = await readDashboardMemberResources(event, { slug })
  if (!canOpenPlatformAccounts(organization, (session.user as { role?: string | null }).role)) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  const auth = createAuth(cloudflareEnv(event))
  const headers = event.req.headers
  const [page, target] = await Promise.all([
    auth.api.listUsers({ headers, query: { limit: PLATFORM_ACCOUNTS_PAGE_SIZE, offset, sortBy: 'createdAt', sortDirection: 'desc' } }),
    // A link from the onboarding email names one account and the business it opens.
    userId ? auth.api.listUsers({ headers, query: { filterField: 'id', filterValue: userId, filterOperator: 'eq', limit: 1 } }) : null,
  ])
  const t = (key: string, values?: Record<string, string | number>) => platformText(applicationLocale(event), `cms.${key}`, values)
  const base = `/dashboard/${encodeURIComponent(organization.slug)}/platform-accounts`
  const focused = target?.users[0]
  if (userId && !focused) throw new HTTPError({ statusCode: 404, message: t('this_account_no_longer_exists') })
  const person = (user: { id: string; name?: string | null; email: string; role?: string | null; banned?: boolean | null }, group: string, organizationId?: string): CatalogRow => ({
    id: `${group}:${user.id}`, label: user.name || user.email, group,
    summary: [user.email, user.role && user.role !== 'user' ? user.role : null, user.banned ? t('banned') : null].filter(Boolean).join(' · '),
    // A person cannot act as themselves: their row has no action.
    ...(user.id === session.user.id ? {} : { action: { kind: 'impersonate_user' as const, label: organizationId ? t('impersonate_and_open_their_business') : t('impersonate'), user_id: user.id, ...(organizationId ? { organization_id: organizationId } : {}) } }),
  })
  const page_link = (id: string, label: string, next: number): CatalogRow => ({
    id, label, group: 'pages', to: `${base}?offset=${next}`, document: { kind: 'catalog_screen', endpoint: platformAccountsEndpoint(organization.slug, next) },
  })
  const targetOrganization = typeof event.url.searchParams.get('organization') === 'string' ? event.url.searchParams.get('organization') ?? undefined : undefined
  return {
    title: t('platform_accounts'), presentation: dashboardPresentation, fields: [],
    lead: t('every_account_on_the_platform_impersonating_opens_that_person_s_dashboard_exactly'),
    groups: [{ id: 'focused', label: '' }, { id: 'accounts', label: '' }, { id: 'pages', label: '' }],
    rows: [
      ...focused ? [person(focused, 'focused', targetOrganization)] : [],
      ...page.users.map(user => person(user, 'accounts')),
      ...page.total > PLATFORM_ACCOUNTS_PAGE_SIZE ? [{ id: 'showing', group: 'pages', label: t('showing_value_1_value_2_of_value_3', { value_1: offset + 1, value_2: offset + page.users.length, value_3: page.total }) }] : [],
      ...offset > 0 ? [page_link('previous', t('previous'), Math.max(0, offset - PLATFORM_ACCOUNTS_PAGE_SIZE))] : [],
      ...offset + page.users.length < page.total ? [page_link('next', t('next'), offset + PLATFORM_ACCOUNTS_PAGE_SIZE)] : [],
    ],
    empty_title: t('no_accounts_yet'),
  }
}
