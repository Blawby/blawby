import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { prepareDashboardProductRead } from '~/server/utils/dashboard-editor-resources'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { minorAmountToMajor, selectPrice } from '~/shared/prices'
import { mediaStillUrl, uniqueMediaAssets } from '~/shared/media-placement-contract'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'

/** A physical item's options, the variants they multiply into and their stock: one product save that carries the counts. */
export function optionsScreenPane(event: H3Event, slug: string, productId: string, screen: string): MemberPane<CatalogScreenDocument> | null {
  if (screen !== 'options') return null
  const plan = prepareDashboardProductRead(productId)
  return { slug, statements: plan.queries, read: async resources => {
    const { organization } = resources
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    // Templates keep their {value_1} slot for the control to fill.
    const template = (key: string) => platformText(locale, `cms.${key}`, { value_1: '{value_1}' })
    const { product, locations } = await plan.read(resources.rows, { ...resources, locale }, null)
    if (product.kind !== 'item') throw new HTTPError({ statusCode: 404, message: 'Only a physical item has options' })
    const currency = organization.default_currency
    if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
    const photos = uniqueMediaAssets([...(product.image ? [product.image] : []), ...product.gallery])
    const placed = (locations ?? []).filter(place => product.locations.some(binding => binding.location_id === place.id))
    return { title: t('options'), lead: t('each_combination_is_a_variant_with_its_own_photo_price_sku_and'), presentation: dashboardPresentation, rows: [], save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
      fields: [{ key: 'options', label: t('options'), kind: 'options', value: '', optional: true, goods_options: {
        currency, minor_digits: currencyFractionDigits(currency),
        locations: placed.map(place => ({ id: place.id, title: place.title })),
        photos: photos.map((photo, index) => ({ id: photo.asset_id, label: t('photo_value_1', { value_1: index + 1 }), url: mediaStillUrl(photo) })),
        options: product.options.map(option => ({ name: option.name, values: option.values, ...(option.swatches ? { swatches: option.swatches } : {}) })),
        variants: product.variants.map(variant => {
          const price = selectPrice(variant.prices, { currency, location_id: null })
          return { id: variant.id, option_values: variant.option_values, name: variant.name, price_id: price?.id ?? null, price: price ? minorAmountToMajor(price.unit_amount, price.currency) : '', sku: variant.sku ?? '',
            media_asset_id: variant.media_asset_id ?? null, inventory_tracked: variant.inventory_tracked, inventory_policy: variant.inventory_policy }
        }),
        levels: product.variants.flatMap(variant => variant.inventory_levels.map(level => ({ variant_id: variant.id, location_id: level.location_id, available: level.available }))),
        labels: Object.fromEntries(Object.entries({
          option: 'option_45aaac', name_placeholder: 'colour', values_placeholder: 'ruby_reds_celadon_tenmoku', separate_values: 'separate_values_with_commas', swatches_note: 'swatches_optional_one_colour_or_two_for_a_pair',
          add_option: 'add_option_such_as_size_or_colour', variants: 'variants', stock_at: 'stock_at', no_photo: 'no_photo_a13be0', sku: 'sku', in_stock: 'in_stock', track_stock: 'track_stock', track_stock_hint: 'count_how_many_are_on_hand_at_each_location',
          made_to_order: 'make_to_order_when_out_of_stock', made_to_order_hint: 'buyers_can_still_order_it_ships_after_the_made_to_order_time', offer_at_location: 'offer_this_item_at_a_location_before_counting_its_stock', too_many_variants: 'too_many_variants',
          valid_price: 'enter_a_valid_price', valid_stock: 'enter_a_valid_stock_count', valid_colour: 'enter_every_colour_as_hex',
          option_name: 'option_value_1_name', remove: 'remove_value_1', values_of: 'value_1_values', swatch_color_of: 'value_1_colour', swatch_second_color_of: 'value_1_second_colour', remove_swatch: 'remove_value_1_swatch',
          variant_photo: 'value_1_photo', variant_price: 'value_1_price', variant_sku: 'value_1_sku', variant_stock: 'value_1_in_stock', price: 'price_value_1', stock_at_one: 'stock_at_value_1',
        }).map(([key, id]) => [key, template(id)])),
      } }],
      commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/products/${encodeURIComponent(productId)}`, method: 'PATCH', base: { updated_at: product.updated_at }, return_to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}` } }
  } }
}
