import type { CatalogField } from '~/shared/catalog-screen'
import { platformText } from '~/shared/platform-locales'
import { listPhoneCountries } from '~/utils/phone'
import { SUBLOCALITY_REGIONS } from '~/utils/postal-address'

/** The name of each part of an address, wherever one is asked for. */
export const ADDRESS_LABELS = { country: 'country_region', street_address: 'street_address', address_line_2: 'apt_suite_unit', sublocality: 'neighbourhood',
  city: 'city_or_town', region: 'province_or_region', postal_code: 'postal_code' } as const
type AddressPart = keyof typeof ADDRESS_LABELS

/** An address in the United States is named in the words of Airbnb's address editor. */
const US_LABELS: Partial<Record<AddressPart, string>> = { address_line_2: 'us_apt_suite_unit', city: 'us_city_town', region: 'us_state_territory', postal_code: 'us_zip_code' }

type PlaceTargets = NonNullable<CatalogField['place']>['targets']

/** The search every address starts from: it fills the fields its targets name. */
export function addressSearch(locale: string, targets: PlaceTargets, place: Partial<NonNullable<CatalogField['place']>> = {}, extra: Partial<CatalogField> = {}): CatalogField {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  return { key: 'address_search', label: t('stay_setup_address_search'), placeholder: t('stay_setup_address_search'), hide_label: true, kind: 'place', value: '', optional: true, display_only: true,
    place: { autocomplete_path: '/api/dashboard/google-places/autocomplete', details_path: '/api/dashboard/google-places/details',
      current_location: { label: t('use_my_current_location'), denied: t('location_access_refused'), failed: t('location_lookup_failed') },
      purpose: 'address', min_length: 3, attribution: 'Google Maps', targets,
      empty_label: t('no_matching_places_on_google_maps'), no_address_label: t('this_result_has_no_street_address_choose_another_result_or_enter_it'),
      search_failed_label: t('google_maps_search_failed_try_again'), details_failed_label: t('could_not_load_that_place_from_google_maps_try_again'), ...place }, ...extra }
}

/** Every country by its name in the reader's language. */
function countryChoices(locale: string) {
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  return listPhoneCountries().map(({ code, name, emoji }) => ({ value: code, label: names.of(code) ?? name, flag: emoji })).sort((a, b) => a.label.localeCompare(b.label, locale))
}

/** The parts of an address in the order they are written, for the released apps' own setup screens, which name them by these keys. */
export function addressParts(locale: string, value: Partial<Record<AddressPart, string | null>>) {
  const parts = Object.keys(ADDRESS_LABELS) as AddressPart[]
  return parts.filter(part => part !== 'sublocality' || value.sublocality != null || SUBLOCALITY_REGIONS.includes(value.country ?? ''))
    .map(part => ({ key: part, label: platformText(locale, `cms.${ADDRESS_LABELS[part]}`), value: value[part] ?? '', ...(part === 'country' ? { choices: countryChoices(locale) } : {}) }))
}

/**
 * An address as every screen asks for it, following Airbnb: "Enter your address" searches, "Use my current location" finds the address there, and the grouped box below it holds the address
 * found or typed. A screen with no address yet shows only the search until a result is chosen or the address is entered manually.
 */
export function addressFields(locale: string, options: {
  /** Where the form keeps each part. */
  keys: Record<Exclude<AddressPart, 'street_address' | 'address_line_2'>, string> & { line(at: number): string }
  value: Partial<Record<Exclude<AddressPart, 'street_address' | 'address_line_2'>, string | null>> & { lines: readonly string[] }
  /** The parts besides the country the save needs. */
  required: readonly AddressPart[]
  /** An address has as many lines as it needs, where the form stores each. */
  more_lines?: boolean
  /** A new address is confirmed under its own heading; a saved one is edited in place. */
  confirm: boolean
  /** Keys a part's change empties: what the address placed, or its country decided. */
  clears?(part: AddressPart): string[]
  clears_note?: string
  targets?: PlaceTargets
  place?: Partial<NonNullable<CatalogField['place']>>
  search?: Partial<CatalogField>
  /** Fields of the screen that follow the address, shown with it. */
  followed_by?: readonly CatalogField[]
}): CatalogField[] {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const { keys, value } = options
  const lines = value.lines
  const field = (part: AddressPart, key: string, stored: string | null | undefined, extra: Partial<CatalogField> = {}): CatalogField => {
    // An address changed by hand is no longer the business listing it was imported from.
    const clears = [...(options.targets?.place_id ? [options.targets.place_id] : []), ...(options.clears?.(part) ?? []), ...(part === 'country' ? [keys.sublocality] : [])]
    const us = US_LABELS[part]
    return { key, label: t(ADDRESS_LABELS[part]), kind: 'text', value: stored ?? '', trim: true, joined: true, ...(options.required.includes(part) ? {} : { optional: true }),
      ...(us ? { per_choice: { field: keys.country, values: { US: { label: t(us) } } } } : {}),
      ...(clears.length ? { clears, ...(options.clears_note ? { clears_note: options.clears_note } : {}) } : {}), ...extra }
  }
  const box: CatalogField[] = [
    field('country', keys.country, value.country, { kind: 'select', trim: undefined, optional: undefined, placeholder: t('select_country'), choices: countryChoices(locale).map(({ value, label }) => ({ value, label })),
      ...(options.confirm ? { section_heading: t('stay_setup_address') } : {}) }),
    field('street_address', keys.line(0), lines[0]),
    field('address_line_2', keys.line(1), options.more_lines ? lines[1] : lines.slice(1).join(', ')),
    // Every other stored line, then one empty line to add another once the line before it is written.
    ...options.more_lines ? Array.from({ length: Math.max(2, lines.length) - 1 }, (_, index) => index + 2).map(at => field('street_address', keys.line(at), lines[at], {
      label: t('address_line_value_1', { value_1: at + 1 }), optional: true, ...(lines[at] ? {} : { visible_when: [{ field: keys.line(at - 1), filled: true }] }) })) : [],
    // Only where addresses are written with one, or one is saved or was cleared before the address is finished.
    field('sublocality', keys.sublocality, value.sublocality, value.sublocality != null ? {} : { visible_when: [{ field: keys.country, values: SUBLOCALITY_REGIONS }] }),
    field('city', keys.city, value.city),
    field('region', keys.region, value.region),
    field('postal_code', keys.postal_code, value.postal_code),
  ]
  const followed = options.followed_by ?? []
  return [addressSearch(locale, { country: keys.country, address: keys.line(0), address_line_2: keys.line(1), sublocality: keys.sublocality, city: keys.city, state: keys.region, zip_code: keys.postal_code, ...options.targets },
    { manual_label: t('stay_setup_address_manual'), fields: [...box, ...followed].map(entry => entry.key), ...options.place }, options.search), ...box, ...followed]
}
