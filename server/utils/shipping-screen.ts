import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { shippingSettingsFrom, shippingSettingsQueries } from '~/server/domain/goods'
import { applicationLocale } from '~/server/utils/localization'
import type { MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { currencyFractionDigits } from '~/shared/currencies'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { shippingScreenEndpoint, type ShippingLeaf } from '~/shared/catalog-routes'
import { platformText } from '~/shared/platform-locales'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'

export const SHIPPING_LEAVES: readonly ShippingLeaf[] = ['index', 'pickup', 'zone']

/** Where the business ships and where buyers collect: the zones each location ships to with their rates, and local pickup, read in one batch. */
export function shippingScreenPane(event: H3Event, slug: string, leaf: ShippingLeaf): MemberPane<CatalogScreenDocument> {
  return { slug, statements: shippingSettingsQueries({ sql: BATCH_VIEWER.organization }), read: resources => shippingScreen(event, slug, leaf, resources) }
}

async function shippingScreen(event: H3Event, slug: string, leaf: ShippingLeaf, { db, env, organization, rows }: MemberResources): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
  const settings = shippingSettingsFrom(rows)
  const base = `/dashboard/${encodeURIComponent(slug)}/shipping`
  const link = (path: string, leaf: ShippingLeaf, params: Record<string, string> = {}) => ({
    to: `${base}${path}${Object.keys(params).length ? `?${new URLSearchParams(params)}` : ''}`,
    document: { kind: 'catalog_screen' as const, endpoint: shippingScreenEndpoint(slug, leaf, params) } })

  if (leaf === 'pickup') {
    return { title: t('cms.local_pickup'), lead: t('cms.buyers_can_choose_free_pickup_at_these_locations'), presentation: dashboardPresentation, fields: [],
      rows: settings.locations.map((location): CatalogRow => ({ id: location.id, label: location.title, checked: location.pickup_enabled,
        action: { kind: 'request', label: location.title, requests: [{ path: `/api/dashboard/shipping/pickup?${new URLSearchParams({ org: slug })}`, method: 'PUT', body: { location_id: location.id, pickup_enabled: !location.pickup_enabled } }] } })) }
  }

  if (leaf === 'zone') {
    const query = getQuery(event)
    const id = typeof query.zone_id === 'string' ? query.zone_id : ''
    const creating = id === 'new'
    const zone = settings.zones.find(entry => entry.id === id)
    if (!creating && !zone) throw new HTTPError({ statusCode: 404, message: t('cms.shipping_zone_not_found') })
    const locationId = creating ? typeof query.location_id === 'string' ? query.location_id : '' : zone!.location_id
    if (!settings.locations.some(location => location.id === locationId)) throw new HTTPError({ statusCode: 400, message: t('cms.choose_the_location_this_zone_ships_from') })
    const currency = organization.default_currency
    if (!currency) throw new HTTPError({ statusCode: 409, message: 'The business has no default currency', data: { code: 'CURRENCY_MISSING', field: 'default_currency' } })
    const digits = currencyFractionDigits(currency)
    const grams = (value: number | null) => value === null ? '' : String(value / 1000)
    const major = (value: number | null) => value === null ? '' : minorAmountToMajor(value, currency)
    const optional = t('cms.optional')
    const columns: NonNullable<CatalogField['records']>['columns'] = [
      { key: 'name', label: t('cms.rate_name'), hint: t('cms.what_buyers_choose_at_checkout_such_as_express'), kind: 'text' },
      { key: 'amount', label: t('cms.price'), kind: 'money', minor_digits: digits, suffix: currency },
      { key: 'delivery_days_min', label: t('cms.delivery_days_at_least'), hint: optional, kind: 'integer', optional: true },
      { key: 'delivery_days_max', label: t('cms.delivery_days_at_most'), hint: optional, kind: 'integer', optional: true },
      { key: 'min_weight_grams', label: t('cms.from_weight'), hint: optional, kind: 'scaled', scale: 1000, suffix: t('cms.kg'), optional: true },
      { key: 'max_weight_grams', label: t('cms.under_weight'), hint: optional, kind: 'scaled', scale: 1000, suffix: t('cms.kg'), optional: true },
      { key: 'min_subtotal', label: t('cms.orders_over'), hint: `${optional}. ${t('cms.offered_only_when_the_order_total_is_at_least_this_amount')}`, kind: 'money', minor_digits: digits, suffix: currency, optional: true },
    ]
    // A new zone starts with one empty rate to fill in.
    const rates = zone ? zone.rates.map(rate => ({ id: rate.id, name: rate.name, amount: major(rate.amount), delivery_days_min: rate.delivery_days_min === null ? '' : String(rate.delivery_days_min),
      delivery_days_max: rate.delivery_days_max === null ? '' : String(rate.delivery_days_max), min_weight_grams: grams(rate.min_weight_grams), max_weight_grams: grams(rate.max_weight_grams), min_subtotal: major(rate.min_subtotal) }))
      : [Object.fromEntries(columns.map(column => [column.key, '']))]
    const path = `/api/dashboard/shipping/zones${creating ? '' : `/${encodeURIComponent(id)}`}?${new URLSearchParams({ org: slug })}`
    return { title: creating ? t('cms.add_zone') : zone!.name, lead: t('cms.buyers_choose_one_rate_at_checkout_weight_is_the_order_s_packed'), presentation: dashboardPresentation,
      fields: [
        { key: 'name', label: t('cms.zone_name'), hint: t('cms.your_name_for_these_countries_such_as_southeast_asia'), kind: 'text', value: zone?.name ?? '', max_length: 100 },
        { key: 'countries', label: t('cms.countries'), hint: t('cms.two_letter_codes_separated_by_commas_such_as_la_vn_kh'), kind: 'tags', value: '', values: zone?.countries ?? [], max_length: 2, max_items: 250 },
        { key: 'rates', label: t('cms.rates'), kind: 'records', value: JSON.stringify(rates), optional: true, records: { item_label: t('cms.rate_value_1'), remove_label: t('cms.remove_value_1'), add_label: t('cms.add_rate'), columns } },
      ],
      rows: creating ? [] : [{ id: 'delete', label: t('cms.delete_zone'), action: { kind: 'request', label: t('cms.delete_zone'), return_to: base,
        requests: [{ path: `/api/dashboard/shipping/zones/${encodeURIComponent(id)}?${new URLSearchParams({ org: slug })}`, method: 'DELETE' }] } }],
      save_label: t('cms.save'),
      // A new zone opens once it is saved, so the next save edits it rather than adding another.
      commit: { kind: 'submit_request', path, method: creating ? 'POST' : 'PUT', base: { location_id: locationId, ...(zone ? { updated_at: zone.updated_at } : {}) },
        ...creating ? { id_key: 'zone.id', return_to: `${base}/zones/{id}` } : { return_to: base } } }
  }

  const rateSummary = (rates: Array<{ name: string; amount: number; currency: string }>) => rates.length ? rates.map(rate => `${rate.name} ${formatMinorAmount(rate.amount, rate.currency, locale)}`).join(' · ') : t('cms.no_rates_yet')
  return { title: t('cms.shipping_and_pickup'), presentation: dashboardPresentation, fields: [],
    // No zone yet: the picture says so above each location's Add zone and Pickup. No row is in `zones`, so the zones decide it.
    ...settings.zones.length ? {} : { empty_group: 'zones', empty_title: t('cms.no_shipping_zones_yet'), empty_illustration: '/images/empty-states/orders.webp' },
    groups: [...settings.locations.map(location => ({ id: `zones-${location.id}`, label: location.title })), { id: 'pickup', label: t('cms.pickup') }],
    rows: [
      ...settings.locations.flatMap(location => [
        ...settings.zones.filter(zone => zone.location_id === location.id).map((zone): CatalogRow => ({ id: zone.id, group: `zones-${location.id}`, label: zone.name, icon: 'globe',
          summary: `${zone.countries.join(', ')} · ${rateSummary(zone.rates)}`, ...link(`/zones/${encodeURIComponent(zone.id)}`, 'zone', { zone_id: zone.id }) })),
        { id: `new-${location.id}`, group: `zones-${location.id}`, label: t('cms.add_zone'), icon: 'plus', ...link('/zones/new', 'zone', { zone_id: 'new', location_id: location.id }) } as CatalogRow,
      ]),
      { id: 'pickup', group: 'pickup', label: t('cms.local_pickup'), icon: 'store', summary: settings.locations.filter(location => location.pickup_enabled).map(location => location.title).join(', ') || t('cms.off_ca7981'), ...link('/pickup', 'pickup') },
    ] }
}
