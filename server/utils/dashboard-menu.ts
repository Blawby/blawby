import { HTTPError } from 'nitro'
import { ACCOUNT_SETTINGS_DESTINATION, ACCOUNT_WORKSPACE_PICKER, accountScreenReference, accountSignOutRow } from '~/shared/account-screen'
import { canOpenPlatformAccounts, canOpenPlatformReports, hasPlatformAdminPermission } from '~/utils/platform-admin-access'
import { organizationFeaturesQuery, organizationFeaturesFromRow } from '~/server/utils/cms-capabilities'
import { mediaPlacementsQuery } from '~/server/utils/media-asset-manager'
import { ownerPicturesFromRows } from '~/server/notifications/hero'
import { MENU_INSTALL_PROMPT } from '~/shared/dashboard-menu'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { earningsParts, earningsSourceTint, type EarningsMonth } from '~/shared/earnings-display'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { BatchQuery } from '~/server/db'
import { locationIndexTitle } from '~/utils/workspace-description'
import type { DashboardOrganizationRow } from '~/server/utils/dashboard-context'
import { prepareInsightsIndex, insightsReader, insightsReviewEligibility } from '~/server/domain/insights'
import { earningsYear, earningsYearQueries } from '~/server/domain/payments/earnings'
import { BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { paymentMoney } from '~/shared/payment-display'
import { offerActionLabel, offerDestination, offerDialogTitle, offerPriceLine, offerSummary, planOffers } from '~/shared/offers'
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

function reportChart(months: EarningsMonth[]): NonNullable<CatalogRow['chart']> {
  const { light, dark } = dashboardPresentation
  const tint = (accent: string, card: string, percent: number) => '#' + [1, 3, 5].map(offset => {
    const amount = Number.parseInt(accent.slice(offset, offset + 2), 16)
    const background = Number.parseInt(card.slice(offset, offset + 2), 16)
    return Math.round((amount * percent + background * (100 - percent)) / 100).toString(16).padStart(2, '0')
  }).join('')
  const periods = months.map(month => {
    const parts = earningsParts(month).filter(part => part.amount > 0)
    return { parts, total: parts.reduce((sum, part) => sum + part.amount, 0) }
  })
  const maximum = Math.max(1, ...periods.map(period => period.total))
  return { height: 40, gap: 4, bars: periods.map(({ parts, total }) => ({
    height: Math.max(1, total / maximum * 100),
    segments: parts.map(part => {
      const percent = earningsSourceTint(part.key) ?? 100
      return { height: part.amount / total * 100, light: tint(light.accent, light.card, percent), dark: tint(dark.accent, dark.card, percent) }
    }),
  })) }
}

export function prepareDashboardMenu(native = false, locale = 'en') {
  const text = (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms_metadata.menu.${key}`, values)
  const month = new Date().toISOString().slice(0, 7), year = Number(month.slice(0, 4))
  const readsPayments = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['read'] }))
  const readsAnalytics = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ analytics: ['read'] }))
  const scope = { sql: `CASE WHEN ${readsPayments} THEN ${BATCH_VIEWER.organization} END` }
  const insights = prepareInsightsIndex()
  const billing = prepareOrganizationPlan({ sql: BATCH_VIEWER.organization })
  const queries: BatchQuery[] = [...earningsYearQueries(scope, year), ...insights.queries, {
    query: `SELECT COUNT(*) AS count, ROUND(AVG(r.rating), 2) AS rating FROM reviews r WHERE r.organization_id = CASE WHEN ${readsAnalytics} THEN ${BATCH_VIEWER.organization} END AND ${insightsReviewEligibility}`, params: [],
  }, mediaPlacementsQuery({ organizationId: { sql: `CASE WHEN ${readsAnalytics} THEN ${BATCH_VIEWER.organization} END` }, ownerType: 'product', includeOrganizationFallback: false,
    owners: { sql: `SELECT p.id FROM products p WHERE p.organization_id = ${BATCH_VIEWER.organization} AND p.active = 1 AND EXISTS (SELECT 1 FROM media_placements m WHERE m.organization_id = p.organization_id AND m.owner_type = 'product' AND m.owner_id = p.id AND m.status = 'active' AND m.slot IN ('image', 'gallery')) ORDER BY p.created_at, p.id LIMIT 3` },
  }), { query: `SELECT role, name, image FROM user WHERE id = ${BATCH_VIEWER.user}`, params: [] }, organizationFeaturesQuery({ sql: BATCH_VIEWER.organization }), billing.query]
  return { queries, async read(organization: DashboardOrganizationRow, userId: string, rows: D1Result[], options: { help_url: string; impersonated: boolean }) {
  const principal = { organizationId: organization.id, role: organization.role }
  const earningsAllowed = await roleAllows({ ...principal, permissions: { payments: ['read'] } })
  const insightsAllowed = await roleAllows({ ...principal, permissions: { analytics: ['read'] } })
  const index = insightsAllowed ? insights.read(await insightsReader(organization, userId, locale), rows.slice(2, 2 + insights.queries.length)) : null
  const [paymentResult, channelResult] = [rows[0]!, rows[1]!]
  const inCurrency = (result: D1Result, currency: string) => ({ ...result, results: (result.results as Array<{ currency: string }>).filter(row => row.currency === currency) })
  const currencies = [...new Set([...paymentResult.results, ...channelResult.results].map(row => (row as { currency: string }).currency))]
  const monthly = earningsAllowed ? (currencies.length ? currencies : [organization.default_currency]).map(currency => ({
    currency, ...earningsYear([inCurrency(paymentResult, currency), inCurrency(channelResult, currency)], year),
  })) : []
  const reviews = rows[2 + insights.queries.length]!.results[0] as { count: number; rating: number | null }
  const totals = monthly.map(({ currency, months }) => {
    const total = months.find(row => row.month === month)!
    return { currency, amount: total.total }
  })
  const media = rows[3 + insights.queries.length]!.results as Array<{ owner_id: string }>
  const photos = [...ownerPicturesFromRows(organization.id, 'product', [...new Set(media.map(row => row.owner_id))], media, false).values()].flatMap(picture => picture ? [picture.imageUrl] : [])
  const single = totals.length === 1 ? totals[0]! : null
  const user = rows[4 + insights.queries.length]!.results[0] as { role: string | null; name: string; image: string | null } | undefined
  if (!user) throw new HTTPError({ statusCode: 409, message: 'The Menu viewer could not be read', data: { code: 'INVALID_MENU_CONTEXT', field: 'user' } })
  const features = organizationFeaturesFromRow(rows[5 + insights.queries.length]!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0])
  const permissions = {
    payments: earningsAllowed, billing: await roleAllows({ ...principal, permissions: { billing: ['read'] } }),
    team: await roleAllows({ ...principal, permissions: { members: ['read'] } }), invite: await roleAllows({ ...principal, permissions: { members: ['invite'] } }),
  }
  const base = `/dashboard/${encodeURIComponent(organization.slug)}`
  const offered = await roleAllows({ ...principal, permissions: { billing: ['update'] } })
    ? planOffers(getPlanEntitlements(billing.read(rows.at(-1)!, organization.id)), locale)[0] : null
  const promo = offered && 'plan' in offered.unlock ? { id: offered.id, headline: offered.headline, summary: offerSummary(offered, locale),
    illustration: offered.illustration, to: offerDestination(offered, base) } : null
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
    symbol: 'arrow.left.arrow.right', native: 'workspaces', to: ACCOUNT_WORKSPACE_PICKER.to, document: accountScreenReference(ACCOUNT_WORKSPACE_PICKER.to) }
  const help: CatalogRow = { id: 'help', label: text('help'), icon: 'i-lucide-circle-help', symbol: 'questionmark.circle', native: 'help', external_url: options.help_url }
  const payments = await roleAllows({ ...principal, permissions: { payments: ['integration'] } })
    ? destination('payments', text('payments'), 'i-lucide-credit-card', 'creditcard', 'payments') : null
  const support = hasPlatformAdminPermission(user.role, { user: ['impersonate'] }) && !options.impersonated
    ? { id: 'support-access', label: text('support_access'), icon: 'i-lucide-shield', symbol: 'person.badge.key', native: 'support-access' } : null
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
    ...(totals.length ? [{ id: 'earnings', photos: [], title: text('earnings'), value: totals.map(total => `${single ? '' : `${total.currency} `}${paymentMoney(total.amount, total.currency, locale)}`).join(' · '), detail: text('total_for', { month: new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`)) }), symbol: 'chart.bar.fill', bars: single ? monthly[0]!.months.map(row => row.total) : [], months: single ? monthly[0]!.months : [], month, currency: single?.currency ?? null, amount: single?.amount ?? null, totals }] : []),
    ...(index ? [{ id: 'insights', photos, title: text('insights'), value: reviews.rating === null ? text('no_ratings') : `★ ${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(reviews.rating)}`, detail: text('review_count', { count: reviews.count }), symbol: 'star.bubble.fill', bars: [], months: [] }] : []),
  ]
  const profileTo = `${ACCOUNT_SETTINGS_DESTINATION.to}/personal`
  const screen: CatalogScreenDocument = {
    title: text('menu'), presentation: dashboardPresentation, fields: [], card_image_size: 48, insights: index, permissions,
    rows: [...groups, workspaces, personal, help, ...(payments ? [payments] : []), ...(support ? [support] : []), accountSignOutRow(locale)],
    cards: [
      ...cards.map((card): CatalogRow => ({
        id: card.id, label: card.title, value: card.value, summary: card.detail, symbol: card.symbol,
        to: `${base}/${card.id}`, native: card.id, photos: card.photos, card_style: 'report',
        ...(card.months.length ? { chart: reportChart(card.months) } : {}),
      })),
      ...(primary_action ? [{
        ...primary_action, summary: primary_action.detail, card_style: 'banner' as const, image: '/images/offers/create-listing.webp',
        image_fit: 'contain' as const, image_size: 64,
      }] : []),
      ...(promo && offered ? [{
        id: promo.id, label: promo.headline, summary: promo.summary, card_style: 'offer' as const, image: promo.illustration,
        image_fit: 'contain' as const, image_size: 80,
        dialog: {
          title: offerDialogTitle(offered, locale), steps: offered.steps.map(step => ({ label: step.title, detail: step.text, icon: step.icon, symbol: step.symbol })),
          action: { label: offerActionLabel(offered, locale), to: promo.to, native: 'billing' }, price_line: offerPriceLine(offered, locale),
        },
      }] : []),
    ],
    header_action: { id: 'profile', label: platformText(locale, 'cms_metadata.account.personal_information'), summary: user.name, native: 'profile', avatar: true, image: user.image,
      image_size: 40, to: profileTo, icon: 'i-lucide-user', symbol: 'person.crop.circle', document: accountScreenReference(profileTo) },
    footer_links: [{ label: platformText(locale, 'cms.terms_of_service'), to: '/policies/terms' }, { label: platformText(locale, 'cms.privacy_policy'), to: '/policies/privacy' }],
    install_prompt: menuInstallPrompt(locale),
  }
  return { title: screen.title, navigation, permissions, primary_action, promo, presentation: dashboardPresentation, cards, insights: index, screen }
  } }
}
