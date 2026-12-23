import { HTTPError, type H3Event } from 'nitro'
import { ACCOUNT_SETTINGS_DESTINATION, ACCOUNT_WORKSPACE_PICKER, accountScreenReference, accountSignOutRow } from '~/shared/account-screen'
import { canOpenPlatformAccounts, canOpenPlatformReports, hasPlatformAdminPermission } from '~/server/utils/platform-admin-access'
import { organizationFeaturesQuery, organizationFeaturesFromRow } from '~/server/utils/cms-capabilities'
import { mediaPlacementsQuery } from '~/server/utils/media-asset-manager'
import { ownerPicturesFromRows } from '~/server/notifications/hero'
import { MENU_INSTALL_PROMPT } from '~/shared/dashboard-menu'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { BatchQuery } from '~/server/db'
import { locationIndexTitle } from '~/server/utils/workspace-description'
import { PLATFORM_THEME_IDS } from '~/utils/site-routing'
import { readMemberPane, type DashboardOrganizationRow, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { releasedApp } from '~/server/utils/app-version'
import { applicationLocale } from '~/server/utils/localization'
import { prepareInsightsIndex, insightsReader, insightsReviewEligibility } from '~/server/domain/insights'
import { businessMonth, businessMonthCandidates, earningsYear, earningsYearQueries } from '~/server/domain/payments/earnings'
import { arrivedEarnings } from '~/shared/earnings-display'
import { BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { paymentMoney } from '~/shared/payment-display'
import { hasPayments, nextOffer, offerCard, planUpgradeDestination } from '~/shared/offers'
import { BUSINESS_PLAN_ID } from '~/shared/billing-model'
import { prepareServices } from '~/server/utils/organization-services'
import { stripeConnectedAccountFromRow, stripeConnectedAccountQuery } from '~/server/utils/stripe-connect'
import { normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { platformText } from '~/shared/platform-locales'


export function menuInstallPrompt(locale: string) {
  return {
    ...MENU_INSTALL_PROMPT,
    label: platformText(locale, 'cms.install_blawby_app'),
    detail: platformText(locale, 'cms.add_to_home_screen_for_full_screen_access'),
    button_label: platformText(locale, 'cms.install'),
  }
}

/** The heading each kind of search result sits under. */
const SEARCH_GROUPS = { product: 'Catalog', collection: 'Catalog', location: 'Locations', qa: 'Q&A', post: 'Posts', page: 'Pages', blog: 'Articles', thread: 'Messages', member: 'Team', media: 'Media', doc: 'Guides', faq: 'Help answers' }

/** The search palette a Menu document opens: the business's records when it names one, and always the Menu's own rows. */
export function searchPalette(locale: string, organizationSlug?: string, documents?: string[]): NonNullable<CatalogScreenDocument['palette']> {
  return {
    title: platformText(locale, 'cms.search'), placeholder: platformText(locale, 'cms.search_733626'),
    ...(organizationSlug ? { results_path: `/api/dashboard/search?org=${encodeURIComponent(organizationSlug)}` } : {}),
    ...(documents ? { documents } : {}),
    empty_label: platformText(locale, 'cms.no_results_for_value_1', { value_1: '{value}' }), failure_label: platformText(locale, 'cms.search_could_not_be_completed'), close_label: platformText(locale, 'cms.close'),
    groups: SEARCH_GROUPS, fallback_group: 'Results',
  }
}

/** A business's Menu for its reader; `native` adds the rows only the app shows. */
/** The workspace menu as a pane: the dashboard page's batch carries its statements. */
export function dashboardMenuPane(event: H3Event, slug: string, native: boolean) {
  const plan = prepareDashboardMenu(native, applicationLocale(event), new Date(), releasedApp(event))
  return { slug, statements: plan.queries, read: async ({ organization, userId, rows, env, session }: MemberResources) => {
    if (!env.NUXT_PUBLIC_HELP_URL) throw new HTTPError({ statusCode: 500, message: 'The help link is not configured', data: { code: 'INVALID_MENU_CONTEXT', field: 'NUXT_PUBLIC_HELP_URL' } })
    return plan.read(organization, userId, rows, { help_url: env.NUXT_PUBLIC_HELP_URL, impersonated: Boolean((session.session as { impersonatedBy?: string }).impersonatedBy) })
  } } satisfies MemberPane
}

export function readDashboardMenu(event: H3Event, slug: string, native: boolean) {
  return readMemberPane(event, dashboardMenuPane(event, slug, native))
}

export function prepareDashboardMenu(native = false, locale = 'en', now = new Date(), released = false) {
  const text = (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms_metadata.menu.${key}`, values)
  // The business's year is read with its clock in this batch: each year it can be in now is prepared (two only on New Year's), and the read keeps its own.
  const years = [...new Set(businessMonthCandidates(now).map(month => Number(month.slice(0, 4))))]
  const readsPayments = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['read'] }))
  const readsAnalytics = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ analytics: ['read'] }))
  const scope = { sql: `CASE WHEN ${readsPayments} THEN ${BATCH_VIEWER.organization} END` }
  const insights = prepareInsightsIndex()
  const billing = prepareOrganizationPlan({ sql: BATCH_VIEWER.organization })
  const earned = years.length * 2
  const queries: BatchQuery[] = [...years.flatMap(year => earningsYearQueries(scope, year)), ...insights.queries, {
    query: `SELECT COUNT(*) AS count, ROUND(AVG(r.rating), 2) AS rating FROM reviews r WHERE r.organization_id = CASE WHEN ${readsAnalytics} THEN ${BATCH_VIEWER.organization} END AND ${insightsReviewEligibility}`, params: [],
  }, mediaPlacementsQuery({ organizationId: { sql: `CASE WHEN ${readsAnalytics} THEN ${BATCH_VIEWER.organization} END` }, ownerType: 'product', includeOrganizationFallback: false,
    owners: { sql: `SELECT p.id FROM products p WHERE p.organization_id = ${BATCH_VIEWER.organization} AND p.active = 1 AND EXISTS (SELECT 1 FROM media_placements m WHERE m.organization_id = p.organization_id AND m.owner_type = 'product' AND m.owner_id = p.id AND m.status = 'active' AND m.slot IN ('image', 'gallery')) ORDER BY p.created_at, p.id LIMIT 3` },
  }), { query: `SELECT role, name, image FROM user WHERE id = ${BATCH_VIEWER.user}`, params: [] }, organizationFeaturesQuery({ sql: BATCH_VIEWER.organization }),
  // Support access lists accounts in Blawby's own workspace, which the platform administrator belongs to.
  { query: `SELECT o.slug FROM organization o JOIN member m ON m.organizationId = o.id WHERE m.userId = ${BATCH_VIEWER.user} AND o.theme_id IN (${PLATFORM_THEME_IDS.map(() => '?').join(', ')}) ORDER BY o.slug LIMIT 1`, params: [...PLATFORM_THEME_IDS] },
  stripeConnectedAccountQuery({ sql: BATCH_VIEWER.organization }), prepareServices({ sql: BATCH_VIEWER.organization }).query, billing.query]
  return { queries, async read(organization: DashboardOrganizationRow, userId: string, rows: D1Result[], options: { help_url: string; impersonated: boolean }) {
  const principal = { organizationId: organization.id, role: organization.role }
  const earningsAllowed = await roleAllows({ ...principal, permissions: { payments: ['read'] } })
  const insightsAllowed = await roleAllows({ ...principal, permissions: { analytics: ['read'] } })
  const index = insightsAllowed ? insights.read(await insightsReader(organization, userId, locale), rows.slice(earned, earned + insights.queries.length)) : null
  const month = businessMonth(now, organization.timezone), year = Number(month.slice(0, 4))
  if (!years.includes(year)) throw new HTTPError({ statusCode: 500, message: 'The business’s year was not prepared', data: { code: 'INVALID_MENU_CONTEXT', field: 'timezone' } })
  const [paymentResult, channelResult] = rows.slice(years.indexOf(year) * 2, years.indexOf(year) * 2 + 2) as [D1Result, D1Result]
  const inCurrency = (result: D1Result, currency: string) => ({ ...result, results: (result.results as Array<{ currency: string }>).filter(row => row.currency === currency) })
  const currencies = [...new Set([...paymentResult.results, ...channelResult.results].map(row => (row as { currency: string }).currency))]
  const monthly = earningsAllowed ? (currencies.length ? currencies : [organization.default_currency]).map(currency => ({
    currency, ...earningsYear([inCurrency(paymentResult, currency), inCurrency(channelResult, currency)], year, organization.timezone),
  })) : []
  const reviews = rows[earned + insights.queries.length]!.results[0] as { count: number; rating: number | null }
  const totals = monthly.map(({ currency, months }) => {
    const total = months.find(row => row.month === month)!
    // The money that has arrived this month, as Earnings shows it without future earnings.
    return { currency, amount: arrivedEarnings(total) }
  })
  const media = rows[earned + 1 + insights.queries.length]!.results as Array<{ owner_id: string }>
  const photos = [...ownerPicturesFromRows(organization.id, 'product', [...new Set(media.map(row => row.owner_id))], media, false).values()].flatMap(picture => picture ? [picture.imageUrl] : [])
  const single = totals.length === 1 ? totals[0]! : null
  const user = rows[earned + 2 + insights.queries.length]!.results[0] as { role: string | null; name: string; image: string | null } | undefined
  if (!user) throw new HTTPError({ statusCode: 409, message: 'The Menu viewer could not be read', data: { code: 'INVALID_MENU_CONTEXT', field: 'user' } })
  const features = organizationFeaturesFromRow(rows[earned + 3 + insights.queries.length]!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0])
  const permissions = {
    payments: earningsAllowed, billing: await roleAllows({ ...principal, permissions: { billing: ['read'] } }),
    team: await roleAllows({ ...principal, permissions: { members: ['read'] } }), invite: await roleAllows({ ...principal, permissions: { members: ['invite'] } }),
  }
  const base = `/dashboard/${encodeURIComponent(organization.slug)}`
  const connectsPayments = await roleAllows({ ...principal, permissions: { payments: ['integration'] } })
  const paymentsEntitled = getPlanEntitlements(billing.read(rows.at(-1)!, organization.id)).payments === true
  const agreed = (rows.at(-2)!.results as Array<{ service: string }>).map(row => row.service)
  const vertical = normalizeVertical(organization.vertical) as OrganizationVertical
  const account = stripeConnectedAccountFromRow(rows.at(-3)!.results[0])
  const offered = nextOffer({
    vertical, payments_entitled: paymentsEntitled, payments_status: account?.status ?? null,
    services: { managed_ads: agreed.includes('managed_ads'), strategy: agreed.includes('strategy') },
    can: { update_billing: await roleAllows({ ...principal, permissions: { billing: ['update'] } }), connect_payments: connectsPayments },
  }, locale)
  // The released native Menus draw the offer from here. A released iPhone opens Plan and billing for any of them, so it is given only what is taken up
  // there; Android opens only the billing and payments pages it has screens for.
  const promo = offered && !(released && offered.id === 'payments' && paymentsEntitled) ? { id: offered.id, headline: offered.name, summary: offered.line, illustration: offered.illustration,
    to: offered.id !== 'payments' ? `${base}/${offered.path}` : paymentsEntitled ? `${base}/payments/payout-method` : planUpgradeDestination(base, BUSINESS_PLAN_ID) } : null
  const destination = (id: string, label: string, icon: string, symbol: string, native: string, to = `${base}/${id}`) => ({ id, label, icon, symbol, native, to })
  const groups: CatalogRow[] = [
    ...(await roleAllows({ ...principal, permissions: { content: ['read'] } }) ? [destination('website', text('website'), 'i-lucide-panels-top-left', 'globe', 'website')] : []),
    ...(await roleAllows({ ...principal, permissions: { locations: ['read'] } }) || await roleAllows({ ...principal, permissions: { locations: ['assigned'] } })
      ? [destination('locations', locationIndexTitle(organization.vertical, locale), 'i-lucide-map-pin', 'mappin.and.ellipse', 'business-locations')] : []),
    ...(permissions.team ? [destination('team', text('team'), 'i-lucide-users', 'person.2', 'team')] : []),
    ...(await roleAllows({ ...principal, permissions: { integrations: ['read'] } }) ? [destination('integrations', text('connections'), 'i-lucide-plug', 'link', 'connections')] : []),
    ...(permissions.billing ? [destination('billing', text('billing'), 'i-lucide-receipt', 'doc.text', 'billing')] : []),
    ...(canOpenPlatformAccounts(organization, user.role) ? [destination('platform-accounts', text('platform_accounts'), 'i-lucide-shield-user', 'person.badge.key', 'platform-accounts')] : []),
    ...(canOpenPlatformReports(organization, user.role) ? [destination('platform-reports', text('platform_reports'), 'i-lucide-flag', 'flag', 'platform-reports')] : []),
    { id: 'account', native: 'account', ...ACCOUNT_SETTINGS_DESTINATION, label: text('account'), document: accountScreenReference(ACCOUNT_SETTINGS_DESTINATION.to) },
  ]
  const workspaces: CatalogRow = { id: 'workspaces', label: text('switch_workspace'), summary: organization.name, icon: 'i-lucide-repeat-2',
    symbol: 'arrow.left.arrow.right', native: 'workspaces', to: `${base}/menu/organizations`, document: accountScreenReference(ACCOUNT_WORKSPACE_PICKER.to) }
  const help: CatalogRow = { id: 'help', label: text('help'), icon: 'i-lucide-circle-help', symbol: 'questionmark.circle', native: 'help', external_url: options.help_url }
  const payments = connectsPayments && hasPayments(vertical, Boolean(account))
    ? destination('payments', text('payments'), 'i-lucide-credit-card', 'creditcard', 'payments') : null
  // On Blawby's own workspace the Platform accounts row is already there.
  const platformSlug = (rows[earned + 4 + insights.queries.length]!.results[0] as { slug: string } | undefined)?.slug
  const support = platformSlug && !canOpenPlatformAccounts(organization, user.role) && hasPlatformAdminPermission(user.role, { user: ['list', 'impersonate'] }) && !options.impersonated
    ? { id: 'support-access', label: text('support_access'), icon: 'i-lucide-shield', symbol: 'person.badge.key', native: 'support-access', to: `/dashboard/${encodeURIComponent(platformSlug)}/platform-accounts` } : null
  const personal: CatalogRow = { id: 'switch-personal', label: text('switch_personal'), icon: 'i-lucide-repeat-2', symbol: 'arrow.left.arrow.right',
    native: 'switch-personal', action: { kind: 'switch_workspace', label: text('switch_personal'), organization_id: null, to: '/dashboard/account' } }
  const navigation = [
    ...groups,
    ...native ? [
      { id: workspaces.id, label: workspaces.label, subtitle: workspaces.summary, icon: workspaces.icon, native: workspaces.native, action: {} },
      help, ...(payments ? [payments] : []), ...(support ? [{ ...support, action: {} }] : []),
    ] : [{ ...personal, action: {} }],
    { ...accountSignOutRow(locale), action: {} },
  ]
  const primary_action = features.includes('stays') && await roleAllows({ ...principal, permissions: { products: ['create'] } })
    ? { ...destination('add-listing', text('create_listing'), 'i-lucide-plus', 'plus', 'create-stay', `${base}/products/new?kind=stay&setup=guided`), detail: text('host_home') } : null
  const cards = [
    ...(totals.length ? [{ id: 'earnings', photos: [], title: text('earnings'), value: totals.map(total => `${single ? '' : `${total.currency} `}${paymentMoney(total.amount, total.currency, locale)}`).join(' · '), detail: new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`)), symbol: 'chart.bar.fill', bars: single ? monthly[0]!.months.map(arrivedEarnings) : [], months: single ? monthly[0]!.months : [], month, currency: single?.currency ?? null, amount: single?.amount ?? null, totals }] : []),
    ...(index ? [{ id: 'insights', photos, title: text('insights'), value: reviews.rating === null ? text('no_ratings') : `★ ${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(reviews.rating)}`, detail: text('review_count', { count: reviews.count }), symbol: 'star.bubble.fill', bars: [], months: [] }] : []),
  ]
  const profileTo = `${ACCOUNT_SETTINGS_DESTINATION.to}/personal`
  const screen: CatalogScreenDocument = {
    title: text('menu'), presentation: dashboardPresentation, fields: [], card_image_size: 48, insights: index, permissions,
    rows: [...groups, workspaces, personal, help, ...(payments ? [payments] : []), ...(support ? [support] : []), accountSignOutRow(locale)],
    // Earnings and Insights share a row on a phone, as Airbnb's Menu: Earnings names its month over the month's figure,
    // Insights puts its rating and review count on one line over the listings' photos.
    cards: [
      ...cards.map((card): CatalogRow => ({ id: card.id, label: card.title, symbol: card.symbol, to: `${base}/${card.id}`, native: card.id, photos: card.photos,
        ...(card.id === 'insights' ? { summary: reviews.count ? `${card.value} · ${card.detail}` : card.value } : { value: card.value, value_style: 'figure' as const, summary: card.detail }) })),
      ...(offered ? [offerCard(offered, base, 'menu')] : []),
      ...(primary_action ? [{
        ...primary_action, summary: primary_action.detail, card_style: 'banner' as const, filled: true as const, image: '/images/offers/create-listing.webp',
        image_fit: 'contain' as const, image_size: 64,
      }] : []),
    ],
    header_actions: [{ id: 'profile', label: platformText(locale, 'cms_metadata.account.personal_information'), summary: user.name, native: 'profile', avatar: true, image: user.image,
      image_size: 40, to: profileTo, icon: 'i-lucide-user', symbol: 'person.crop.circle', document: accountScreenReference(profileTo) }],
    footer_links: [{ label: platformText(locale, 'cms.terms_of_service'), to: '/policies/terms' }, { label: platformText(locale, 'cms.privacy_policy'), to: '/policies/privacy' }],
    install_prompt: menuInstallPrompt(locale),
    palette: searchPalette(locale, organization.slug),
  }
  return { title: screen.title, navigation, permissions, primary_action, promo, presentation: dashboardPresentation, cards, insights: index, screen }
  } }
}
