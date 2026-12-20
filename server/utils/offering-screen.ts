import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane } from '~/server/utils/dashboard-context'
import type { BatchQuery } from '~/server/db'
import { BATCH_VIEWER, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { editorProductPane, prepareDashboardProductRead } from '~/server/utils/dashboard-editor-resources'
import { stayPriceScreen } from '~/server/utils/stay-home-screen'
import { stayAccessFor } from '~/server/domain/stays'
import { authorizePayments } from '~/server/domain/payments'
import { prepareOrganizationMemberships, readPaidMembers } from '~/server/domain/memberships'
import { offeredPrice, MEMBERSHIP_KINDS, billingCadence } from '~/shared/memberships'
import { formatCalendarDate } from '~/utils/timezone'
import { formatMinorAmount, selectPrice, type PriceBilling } from '~/shared/prices'
import { PRICING_NOTE_HANDLE } from '~/shared/product-details'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { listingScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

/** An offering's price, members, page and shipping screens; a home's price is its nightly price, read with the home. */
export function offeringScreenPane(event: H3Event, slug: string, productId: string, screen: string): MemberPane<CatalogScreenDocument> | null {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  if (screen === 'price' || screen.startsWith('price/')) {
    const pane = editorProductPane(slug, productId)
    return { slug, statements: pane.statements, read: async resources => {
      const { product, places, organization, env } = await pane.read(resources)
      if (product.kind === 'stay') {
        // A home's price is its nightly price, as the guest quote reads it: its one active variant's undated base price at its location, and its calendar rules.
        const [variant, ...others] = product.variants
        if (!variant || others.length || !product.stay) throw new HTTPError({ statusCode: 409, message: `This home has ${product.variants.length} prices; a home has exactly one`, data: { code: 'HOME_PRICE_INVALID', field: 'variants' } })
        const nightly = variant.active ? selectPrice(variant.prices, { currency: organization.default_currency, location_id: product.stay.location_id }) : null
        const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
        return stayPriceScreen(event, slug, productId, screen, { currency: organization.default_currency, base_price_minor: nightly?.unit_amount ?? null, calendar_rules: product.stay.calendar_rules, updated_at: product.updated_at }, access)
      }
      if (screen !== 'price' && !screen.startsWith('price/amounts/')) throw new HTTPError({ statusCode: 404, message: 'Price not found' })
      const currency = organization.default_currency
      if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
      const digits = currencyFractionDigits(currency)
      const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
      const recurring = !product.booking && !product.order_url && (MEMBERSHIP_KINDS as readonly string[]).includes(product.kind)
      const offer = (variant: (typeof product.variants)[number], locationId: string | null) => offeredPrice(variant.prices, { currency, location_id: locationId, at: new Date().toISOString() }, !product.booking && (MEMBERSHIP_KINDS as readonly string[]).includes(product.kind))
      const placed = places
      if (screen === 'price') {
        const row = (id: string, label: string, summary: string, to: string, leaf: string): CatalogRow =>
          ({ id, label, summary, summary_style: 'title', to, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, leaf) } })
        const summary = (variant: (typeof product.variants)[number], locationId: string | null) => {
          const price = offer(variant, locationId)
          if (price) return `${formatMinorAmount(price.unit_amount, currency, locale, 'omit_whole_fraction')}${price.type === 'recurring' ? ` / ${billingCadence(price)}` : ''}`
          // Priced in words, such as "Price on request", is a price the merchant set, and the public page shows it.
          const wording = product.variants.length === 1 ? product.details[PRICING_NOTE_HANDLE] : null
          return typeof wording === 'string' && wording.trim() ? wording : t('no_price_set')
        }
        const rows = placed.length
          ? placed.flatMap(place => product.variants.map(variant => row(`${variant.id}:${place.id}`, product.variants.length > 1 ? `${variant.name} · ${place.title}` : t('price_at_value_1', { value_1: place.title }),
            [summary(variant, place.id), place.status === 'active' ? null : t('location_inactive_de72b0')].filter(Boolean).join(' · '), `${base}/price/amounts/${encodeURIComponent(variant.id)}?location_id=${encodeURIComponent(place.id)}`, `price/amounts/${variant.id}/${place.id}`)))
          : product.variants.map(variant => row(variant.id, product.variants.length > 1 ? variant.name : t('price'), summary(variant, null), `${base}/price/amounts/${encodeURIComponent(variant.id)}`, `price/amounts/${variant.id}`))
        if (rows.length !== 1) return { title: t('price'), presentation: dashboardPresentation, fields: [], back_to: base, row_style: 'cards', rows }
      }
      // One price is edited where it opens, as Airbnb's per-night sheet: the amount itself, not a card that leads to it.
      const single = screen === 'price'
      const [variantId, locationId = null] = single ? [product.variants[0]!.id, placed[0]?.id ?? null] : screen.slice('price/amounts/'.length).split('/')
      const returnTo = single ? base : `${base}/price`
      const variant = product.variants.find(entry => entry.id === variantId)
      const place = locationId === null ? null : placed.find(entry => entry.id === locationId)
      if (!variant || (locationId !== null && !place)) throw new HTTPError({ statusCode: 404, message: 'Price not found' })
      const current = offer(variant, locationId)
      // A price in force in the scope is changed in place; where only a neutral one applies, the location gets its own.
      const own = current && current.location_id === locationId ? current : null
      const major = (minor: number | undefined) => minor === undefined ? '' : (minor / 10 ** digits).toFixed(digits)
      const billingKey = (billing: PriceBilling) => billing.type === 'one_time' ? 'one_time' : `${billing.interval}:${billing.interval_count}`
      const billingOf = (price: NonNullable<typeof current>): PriceBilling => price.type === 'recurring'
        ? { type: 'recurring', interval: price.recurring_interval!, interval_count: price.recurring_interval_count! } : { type: 'one_time' }
      const choices: Array<{ value: string; billing: PriceBilling; label: string }> = recurring ? [
        { value: 'one_time', billing: { type: 'one_time' }, label: t('once') },
        { value: 'month:1', billing: { type: 'recurring', interval: 'month', interval_count: 1 }, label: t('every_month') }] : []
      if (recurring && current && current.type === 'recurring' && !choices.some(choice => choice.value === billingKey(billingOf(current)))) {
        choices.push({ value: billingKey(billingOf(current)), billing: billingOf(current), label: t('every_value_1', { value_1: billingCadence(current) }) })
      }
      const amountKey = (index: number) => `variants.0.prices.${index}.unit_amount`
      const amount = (index: number, extra: Partial<CatalogField> = {}): CatalogField =>
        ({ key: amountKey(index), label: platformText(locale, 'cms.amount'), kind: 'money', suffix: currency, value: major(current?.unit_amount), optional: true, minor_digits: digits, figure: { money: { currency, locale, caption: place ? t('price_at_value_1', { value_1: place.title }) : variant.name } }, ...extra })
      const currentBilling = current ? billingKey(billingOf(current)) : 'one_time'
      const changed = choices.filter(choice => choice.value !== currentBilling).map(choice => choice.value)
      const scoped = { currency, location_id: locationId, ...(current ? { tax_behavior: current.tax_behavior } : {}) }
      const wording = product.variants.length === 1
      const example = product.kind === 'dish' ? t('market_price') : t('price_on_request')
      // The billing of the price being written at index `at`: a recurring one names its period, a one-time one clears it.
      const billed = (at: number, billing: PriceBilling) => billing.type === 'recurring'
        ? { [`variants.0.prices.${at}.type`]: 'recurring', [`variants.0.prices.${at}.recurring_interval`]: billing.interval, [`variants.0.prices.${at}.recurring_interval_count`]: billing.interval_count }
        : { [`variants.0.prices.${at}.type`]: 'one_time' }
      return {
        title: place ? t('price_at_value_1', { value_1: place.title }) : product.variants.length === 1 ? t('price') : variant.name, presentation: dashboardPresentation, rows: [],
        lead: place ? t('set_the_price_at_value_1', { value_1: place.title }) : wording ? t('set_an_amount_or_use_price_wording_such_as_value_1_leave', { value_1: example }) : undefined,
        save_label: t('save'), cancel_label: t('cancel'), allow_unchanged: false, desktop_cancel: true, back_to: returnTo,
        fields: [
          ...(choices.length > 1 ? [
            { key: 'billing', label: t('charged'), kind: 'radio', value: currentBilling, hint: current?.type === 'recurring' ? t('bought_as_a_membership_on_your_website_with_no_date_to_book') : undefined,
              // A price in force is replaced by one billed the new way; a scope with none gets its first price billed as chosen.
              choices: choices.map(choice => ({ value: choice.value, label: choice.label, body: !own ? billed(0, choice.billing) : choice.value === currentBilling ? {} : {
                'variants.0.prices.0.active': false, 'variants.0.prices.1.currency': currency, 'variants.0.prices.1.location_id': locationId, 'variants.0.prices.1.tax_behavior': current?.tax_behavior ?? 'unspecified',
                ...billed(1, choice.billing) } })) } satisfies CatalogField,
            ...own ? [
              amount(0, { visible_when: [{ field: 'billing', values: [currentBilling] }] }),
              amount(1, { visible_when: [{ field: 'billing', values: changed }] }),
            ] : [amount(0)],
          ] : [amount(0)]),
          ...(wording ? [{ key: `details.${PRICING_NOTE_HANDLE}`, label: t(locationId ? 'price_wording_all_locations' : 'price_wording'), kind: 'text', value: String(product.details[PRICING_NOTE_HANDLE] ?? ''),
            optional: true, empty_as_null: true, hint: t('optional'), placeholder: example } satisfies CatalogField] : []),
        ],
        commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}`, method: 'PATCH', return_to: returnTo,
          base: { updated_at: product.updated_at, variants: [{ id: variant.id, prices: [own ? { id: own.id } : scoped] }], ...(wording ? { details_mode: 'merge' } : {}) } },
      }
    } }
  }
  if (screen === 'shipping') {
    const pane = editorProductPane(slug, productId)
    return { slug, statements: pane.statements, read: async resources => {
      const { product } = await pane.read(resources)
      // How a physical item ships: the times to send it, and the packed parcel each variant ships in, which weight-based rates and customs read.
      const parcel = product.variants.flatMap((variant, index): CatalogField[] => {
        const named = (label: string) => product.variants.length > 1 ? `${variant.name} · ${label}` : label
        const measure = (key: 'weight_grams' | 'length_mm' | 'width_mm' | 'height_mm', label: string, suffix: string, digits: number): CatalogField =>
          ({ key: `variants.${index}.${key}`, label: named(label), kind: 'money', suffix, invalid_label: t('enter_a_valid_measurement'), value: variant[key] === null ? '' : String(variant[key] / 10 ** digits), optional: true, minor_digits: digits })
        return [measure('weight_grams', t('packed_weight'), t('kg'), 3), measure('length_mm', `${t('packed_size')} · ${t('length')}`, t('cm'), 1), measure('width_mm', `${t('packed_size')} · ${t('width')}`, t('cm'), 1), measure('height_mm', `${t('packed_size')} · ${t('height')}`, t('cm'), 1),
          { key: `variants.${index}.country_of_origin`, label: named(t('country_of_origin')), kind: 'text', value: variant.country_of_origin ?? '', optional: true, empty_as_null: true, max_length: 2, trim: true, hint: t('two_letter_code_such_as_th') },
          { key: `variants.${index}.hs_code`, label: named(t('hs_code')), kind: 'text', value: variant.hs_code ?? '', optional: true, empty_as_null: true, trim: true, hint: t('the_customs_tariff_code_such_as_6913_90') }]
      })
      const days = (key: 'processing_days' | 'made_to_order_days', label: string): CatalogField =>
        ({ key, label: `${label} (${t('days')})`, kind: 'number', value: product[key] === null ? '' : String(product[key]), optional: true, min: 0, max: 365 })
      return { title: platformText(locale, 'shop.shipping'), presentation: dashboardPresentation, rows: [], fields: [days('processing_days', t('ships_from_stock_in')), days('made_to_order_days', t('made_to_order_in')), ...parcel],
        lead: t('shipping_times_are_business_days_the_parcel_is_the_packed_box_used'), save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
        commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}`, method: 'PATCH',
          return_to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`, base: { updated_at: product.updated_at, variants: product.variants.map(variant => ({ id: variant.id })) } } }
    } }
  }
  if (screen === 'page') {
    const plan = prepareDashboardProductRead(productId)
    return { slug, statements: plan.queries, read: async resources => {
      const { product } = await plan.read(resources.rows, { ...resources, locale }, null)
      const { env, organization } = resources
      // The page is website content: a role that cannot read it has no such section.
      if (!await roleAllows({ ...memberAccessPrincipal(organization, { env, event }), permissions: { content: ['read'] } })) throw new HTTPError({ statusCode: 404, statusMessage: t('page_not_found') })
      const back = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
      if (product.page) return { title: t('page_content'), presentation: dashboardPresentation, fields: [], back_to: back,
        rows: [{ id: 'page', label: product.page.title, summary: t('edit_page_content'), icon: 'i-lucide-file-text', to: `/dashboard/${encodeURIComponent(slug)}/website/pages/${encodeURIComponent(product.page.id)}` }] }
      // A service with no page gets one, bound to it in the same write: its name as the first title and its slug under /services/.
      return { title: t('page_content'), presentation: dashboardPresentation, rows: [], fields: [], allow_unchanged: true, save_label: t('create_page'), cancel_label: t('cancel'), desktop_cancel: true, empty_title: t('no_page'), empty_illustration: '/images/empty-states/pages.webp',
        commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/pages`, method: 'POST', return_to: `${back}/page`,
          base: { product_id: product.id, path: `/services/${product.slug}`, title: product.name, page_type: 'recipe', recipe: 'service-detail', blocks: [] } } }
    } }
  }
  if (screen !== 'members') return null
  const plan = prepareOrganizationMemberships({ query: BATCH_VIEWER.organization, params: [] }, productId)
  // The offering is this business's own, or the screen doesn't exist.
  const offering: BatchQuery = { query: `SELECT id FROM products WHERE organization_id = ${BATCH_VIEWER.organization} AND id = ?`, params: [productId] }
  return { slug, statements: [offering, plan.query], read: async ({ organization, userId, rows }) => {
    await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'read')
    if (!rows[0]!.results.length) throw new HTTPError({ statusCode: 404, message: 'Offering not found', data: { code: 'PRODUCT_NOT_FOUND', field: 'product_id' } })
    const members = readPaidMembers(rows[1]!)
    const day = (at: string) => formatCalendarDate(at.slice(0, 10), locale, { month: 'short', day: 'numeric', year: 'numeric' })
    return { title: t('members'), presentation: dashboardPresentation, fields: [], back_to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`,
      ...(members.length ? {} : { empty_title: t('no_members_yet'), empty_illustration: '/images/empty-states/memberships.webp', lead: t('members_appear_here_once_stripe_takes_their_first_payment') }),
      // What each member last paid and the period it covers; the payment's own page opens the subscription in Stripe.
      rows: members.map(member => ({ id: member.id, label: member.member_name, icon: 'i-lucide-user',
        summary: `${formatMinorAmount(member.amount, member.currency)} · ${t('access_until')} ${day(member.paid_through)}`,
        to: `/dashboard/${encodeURIComponent(slug)}/bookings/payment/${encodeURIComponent(member.payment_id)}` })) }
  } }
}
