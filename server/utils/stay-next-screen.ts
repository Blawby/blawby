import { HTTPError, type H3Event } from 'nitro'
import { firstHomeSetupPath } from '~/server/utils/dashboard-links'
import { applicationLocale } from '~/server/utils/localization'
import { leaseChoiceRows } from '~/server/utils/lease-setup-screen'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { requireManager, stayAccessFor } from '~/server/domain/stays'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'

export function stayNextPane(event: H3Event, slug: string, productId: string, chooseLease: boolean): MemberPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  return { slug, statements: [{
    query: `SELECT p.name FROM products p JOIN product_stay_configs s ON s.product_id = p.id
      WHERE p.organization_id = ${BATCH_VIEWER.organization} AND p.id = ? AND p.kind = 'stay' AND p.removed_at IS NULL`, params: [productId],
  }], read: async ({ env, organization, rows }) => {
    requireManager(await stayAccessFor(memberAccessPrincipal(organization, { env, event })))
    const home = rows[0]?.results[0] as { name: string } | undefined
    if (!home) throw new HTTPError({ statusCode: 404, message: t('that_home_is_not_available_in_this_organization') })
    const root = `/dashboard/${encodeURIComponent(slug)}`
    const next = `${root}/stay-next/${encodeURIComponent(productId)}`
    const stay = `${root}/bookings/stay/new?${new URLSearchParams({ product_id: productId })}`
    return { title: t(chooseLease ? 'add_a_lease' : 'what_next'), lead: home.name, presentation: dashboardPresentation, fields: [],
      back_to: chooseLease ? next : firstHomeSetupPath(slug),
      rows: chooseLease ? leaseChoiceRows(t, intent => `${stay}&lease=${intent}`) : [
        { id: 'lease', label: t('add_a_lease'), icon: 'i-lucide-file-text', to: `${next}/lease` },
        { id: 'stay', label: t('add_stay'), icon: 'i-lucide-calendar-plus', to: stay },
        { id: 'channel', label: t('sync_a_channel'), icon: 'i-lucide-refresh-cw', to: `${root}/integrations?category=channels` },
      ] }
  } }
}
