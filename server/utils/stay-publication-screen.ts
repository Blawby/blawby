import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { prepareDashboardProductRead } from '~/server/utils/dashboard-editor-resources'
import { prepareHomesQuote } from '~/server/utils/billing'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { formatPlanPrice } from '~/shared/billing-model'
import { selectPrice } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { listingScreenEndpoint, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

/** Whether a stay is listed and taking bookings: its status index, the listing choice with what it adds to the plan, and the bookings switch. */
export function stayPublicationPane(event: H3Event, slug: string, productId: string, screen: string): MemberPane<CatalogScreenDocument> | null {
  if (screen !== 'publication' && !screen.startsWith('publication/')) return null
  const plan = prepareDashboardProductRead(productId)
  // The listing choice says what listing this home adds to the plan.
  const quote = screen === 'publication/visibility' ? prepareHomesQuote({ sql: BATCH_VIEWER.organization }) : null
  return { slug, statements: [...plan.queries, ...quote?.queries ?? []], read: async resources => {
    const { env, organization, rows } = resources
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    const { product, locations, public_url, public_urls, host_profile_published } = await plan.read(rows.slice(0, plan.queries.length), { ...resources, locale }, null)
    if (product.kind !== 'stay' || !product.stay) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found' })
    const currency = organization.default_currency
    if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
    const owner = organization.role.split(',').some(role => role === 'owner' || role === 'admin')
    const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
    const org = encodeURIComponent(organization.id)
    const published = product.publications.some(row => row.organization_id === organization.id && row.published)
    const live = product.stay.live
    const draft = !published && !live
    const document = (to: string): CatalogRow['document'] => ({ kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to) })
    const leaf = (id: string, label: string, summary: string, extra: Partial<CatalogRow> = {}): CatalogRow =>
      ({ id, label, summary, to: `${base}/publication/${id}`, document: document(`publication/${id}`), ...extra })
    const hasPrice = product.variants.some(variant => variant.active && selectPrice(variant.prices, { currency, location_id: product.stay!.location_id }))
    const form = (title: string, fields: CatalogScreenDocument['fields'], path: string, method: 'PUT' | 'PATCH', baseBody: Record<string, unknown>, lead?: string): CatalogScreenDocument => ({
      title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...(lead ? { lead } : {}),
      commit: { kind: 'submit_request', path, method, return_to: `${base}/publication`, base: baseBody },
    })

    if (screen === 'publication') {
      const place = (locations ?? []).find(entry => entry.id === product.stay!.location_id)
      const urls = public_url ? [['item', public_url] as const] : Object.entries(public_urls)
      const link_cards = urls.map(([id, url]) => ({ id, title: place && urls.length > 1 ? `Link · ${place.title}` : 'Link', url, open_label: t('open'), copy_label: t('copy'), copied_label: t('copied'), copy_error: t('copy_failed_select_the_link') }))
      if (draft) {
        const host = product.stay.assigned_member_id
        return { title: t('complete_steps_to_publish'), presentation: dashboardPresentation, fields: [], back_to: base, link_cards, rows: [
          leaf('price', t('nightly_price'), hasPrice ? t('nightly_price_set') : t('required_to_publish'), { icon: hasPrice ? 'i-lucide-circle-check' : 'i-lucide-circle', status: hasPrice ? 'success' : 'neutral', to: `${base}/price`, document: document('price') }),
          { id: 'host', label: t('host_profile'), summary: host_profile_published ? t('profile_published') : t('required_to_publish'), icon: host_profile_published ? 'i-lucide-circle-check' : 'i-lucide-circle',
            status: host_profile_published ? 'success' : 'neutral',
            to: host ? `/dashboard/${encodeURIComponent(slug)}/team/${encodeURIComponent(host)}/profile` : `${base}/team`, ...(host ? {} : { document: document('team') }) },
          ...(hasPrice && host_profile_published && owner ? [leaf('visibility', t('publish_listing'), t('show_on_your_website'))] : []),
        ] }
      }
      return { title: t('listing_status'), presentation: dashboardPresentation, fields: [], back_to: base, link_cards, rows: [
        ...(owner ? [leaf('visibility', t('listing_status'), published ? t('listed_visible_on_your_website') : t('unlisted_hidden_from_your_website'), { status: published ? 'success' : 'neutral' })] : []),
        leaf('availability', t('accept_bookings'), product.active ? t('accepting_new_bookings') : t('bookings_paused')),
      ] }
    }
    if (screen === 'publication/availability') {
      return form(t('accept_bookings'), [{ key: 'active', label: t('accept_bookings'), kind: 'toggle', value: String(product.active) }],
        `/api/editor/organizations/${org}/products/${encodeURIComponent(productId)}`, 'PATCH', {}, t('your_page_can_stay_visible_while_bookings_are_paused'))
    }
    if (screen === 'publication/visibility' && owner) {
      // What listing this home adds to the plan, priced as Stripe bills it.
      const allowance = await quote!.read(rows.slice(plan.queries.length), env, organization.id, live ? 0 : 1)
      const day = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso))
      const homes = (count: number) => t(count === 1 ? 'home_4ea140' : 'homes_cd6688')
      const billing = (() => {
        if (!allowance.adding.allowed) return t('basic_includes_value_1_live_value_2_choose_growth_or_business_to', { value_1: allowance.homes.included, value_2: homes(allowance.homes.included) })
        const billed = live ? allowance.homes.used > allowance.homes.included : allowance.adding.additional_homes > 0
        if (!billed) return t(live ? 'this_home_is_included_in_basic' : 'published_this_home_is_included_in_basic')
        if (!allowance.homes.additional_price_minor) return t('this_home_is_not_billed_on_your_current_subscription')
        const adds = `${live ? 'This home adds' : 'Published, this home adds'} ${formatPlanPrice(allowance.homes.additional_price_minor)} per month to your plan`
        if (allowance.billing.trial_end) return t('value_1_once_your_free_trial_ends_on_value_2_it_is', { value_1: adds, value_2: day(allowance.billing.trial_end) })
        if (!allowance.billing.period_end) throw new Error(t('a_billed_home_has_no_billing_period'))
        return t('value_1_billed_on_your_next_invoice_on_value_2', { value_1: adds, value_2: day(allowance.billing.period_end) })
      })()
      return form(t('listing_status'), [{ key: 'published', label: t('listing_status'), kind: 'radio', value: published ? 'listed' : 'unlisted', choices: [
        { value: 'listed', label: t('listed'), description: t('your_listing_is_visible_on_your_website'), body: { published: true } },
        { value: 'unlisted', label: t('unlisted'), description: t('your_listing_is_hidden_from_your_website'), body: { published: false } }] }],
      `/api/editor/organizations/${org}/products/${encodeURIComponent(productId)}/publication`, 'PUT', {}, billing)
    }
    throw new HTTPError({ statusCode: 404, message: 'Listing screen not found' })
  } }
}
