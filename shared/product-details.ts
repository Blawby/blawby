import { memoize } from './memoize'
import { platformText } from './platform-locales.ts'
import { PRODUCT_KINDS } from './product-kinds.ts'
import { PRODUCT_LIMITS } from './product-limits.ts'
import { staySafetyDetailFields, staySafetyFields, staySafetyDetailKeys } from './stay-safety.ts'
import { STAY_ALARM_AMENITIES, STAY_ALARM_DETAIL_KEYS, stayAmenityAvailability, type StayAmenityAnswer } from './stay-listing.ts'


/** The types a product may become: the ones its business's vertical offers (`VERTICAL_PRODUCT_KINDS`), a place to stay staying one. */
export function editableProductKinds(kind: ProductKind, offered: readonly ProductKind[]) {
  return offered.filter(value => (value === 'stay') === (kind === 'stay'))
}
export const productKindLabels = memoize((locale: string = 'en', voucherItems = false) => ({
  dish: platformText(locale, 'cms_metadata.registry.food_or_drink_2839d6'),
  experience: platformText(locale, 'cms_metadata.registry.experience_or_class_0919ac'),
  service: platformText(locale, 'cms_metadata.registry.practice_area_or_consultation_68658e'),
  stay: platformText(locale, 'cms_metadata.registry.place_to_stay_3a229e'),
  table: platformText(locale, 'cms_metadata.registry.table_reservation_bbbd79'),
  item: platformText(locale, voucherItems ? 'gift_vouchers.singular' : 'cms_metadata.registry.physical_item_9768ab'),
} as const), { getKey: (locale: string = 'en', voucherItems = false) => `${locale}:${voucherItems}` })
export type ProductKind = typeof PRODUCT_KINDS[number]
/** The recognizable kind choices used by the CMS. */
export const PRODUCT_KIND_ICONS = {
  dish: 'i-lucide-utensils', experience: 'i-lucide-compass', service: 'i-lucide-scale', stay: 'i-lucide-house', table: 'i-lucide-armchair', item: 'i-lucide-package',
} as const satisfies Record<ProductKind, string>
export type ProductDetailValue = string | string[] | boolean
export type ProductDetails = Partial<Record<ProductDetailKey, ProductDetailValue>>
/** In an explicit merge, null removes only the named fact. */
export type ProductDetailsPatch = Partial<Record<ProductDetailKey, ProductDetailValue | null>>

export function validateStayAlarmDetails(details: Readonly<Record<string, unknown>>, answers: readonly StayAmenityAnswer[]): void {
  for (const code of STAY_ALARM_AMENITIES) {
    if (details[STAY_ALARM_DETAIL_KEYS[code]] !== undefined && stayAmenityAvailability(answers, code) !== true) throw new ProductDetailError(`details.${STAY_ALARM_DETAIL_KEYS[code]} requires the ${code} amenity to be present`)
  }
}

/** A translation cannot restore details cleared from the source alarm fact. */
export function projectStayAlarmDetails<T extends Record<string, unknown>>(details: T, source: Readonly<Record<string, unknown>>, answers: readonly StayAmenityAnswer[]): T {
  const projected = { ...details }
  for (const code of STAY_ALARM_AMENITIES) if (stayAmenityAvailability(answers, code) !== true || typeof source[STAY_ALARM_DETAIL_KEYS[code]] !== 'string') Reflect.deleteProperty(projected, STAY_ALARM_DETAIL_KEYS[code])
  return projected
}
export interface ProductDetailField {
  id: string
  key: ProductDetailKey
  name: string
  description: string
  /** A pictogram for a recognizable domain concern, rather than a scalar field. */
  icon?: string
  value_type: 'single_line_text' | 'multi_line_text' | 'list.single_line_text' | 'boolean'
  validations: { max_length?: number; max_items?: number; choices?: string[] }
  localizable: boolean
  kinds: readonly ProductKind[]
}
/** Public house rules. A missing choice means the host has not said. */
export const stayHouseRuleToggles = memoize((locale: string = 'en') => ({
  pets_allowed: { name: platformText(locale, 'cms_metadata.registry.pets_allowed_855f4b'), description: platformText(locale, 'cms_metadata.registry.let_guests_know_if_they_can_bring_pets_0570bc'), allowedLabel: platformText(locale, 'cms_metadata.registry.pets_allowed_855f4b'), disallowedLabel: platformText(locale, 'cms_metadata.registry.no_pets_6308a8'), value_type: 'boolean', kinds: ['stay'] },
  events_allowed: { name: platformText(locale, 'cms_metadata.registry.events_allowed_f55f24'), description: platformText(locale, 'cms_metadata.registry.whether_guests_may_host_events_at_the_property_f6fbc7'), allowedLabel: platformText(locale, 'cms_metadata.registry.events_allowed_f55f24'), disallowedLabel: platformText(locale, 'cms_metadata.registry.no_events_2197f6'), value_type: 'boolean', kinds: ['stay'] },
  smoking_allowed: { name: platformText(locale, 'cms_metadata.registry.smoking_vaping_e_cigarettes_allowed_92fd8f'), description: platformText(locale, 'cms_metadata.registry.whether_guests_may_smoke_or_vape_at_the_property_0348f6'), allowedLabel: platformText(locale, 'cms_metadata.registry.smoking_vaping_and_e_cigarettes_allowed_bbc0ec'), disallowedLabel: platformText(locale, 'cms_metadata.registry.no_smoking_vaping_or_e_cigarettes_f968d4'), value_type: 'boolean', kinds: ['stay'] },
  quiet_hours: { name: platformText(locale, 'cms_metadata.registry.quiet_hours_bf0671'), description: platformText(locale, 'cms_metadata.registry.hours_when_guests_should_keep_noise_to_a_minimum_3a46de'), allowedLabel: platformText(locale, 'cms_metadata.registry.quiet_hours_bf0671'), disallowedLabel: platformText(locale, 'cms_metadata.registry.no_quiet_hours_c31b10'), value_type: 'boolean', kinds: ['stay'] },
  commercial_photography_allowed: { name: platformText(locale, 'cms_metadata.registry.commercial_photography_and_filming_allowed_88ecaa'), description: platformText(locale, 'cms_metadata.registry.whether_guests_may_take_commercial_photos_or_film_at_the_property_0da97c'), allowedLabel: platformText(locale, 'cms_metadata.registry.commercial_photography_and_filming_allowed_88ecaa'), disallowedLabel: platformText(locale, 'cms_metadata.registry.no_commercial_photography_or_filming_662f1e'), value_type: 'boolean', kinds: ['stay'] },
} as const), { getKey: (locale: string = 'en') => locale })
export const STAY_QUIET_HOUR_TIMES = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`)

const detailFields = memoize((locale: string = 'en') => ({
  gift_voucher: { name: platformText(locale, 'gift_vouchers.title'), description: platformText(locale, 'gift_vouchers.product_description'), value_type: 'boolean', kinds: ['item'] },
  eligible_product_id: { name: platformText(locale, 'gift_vouchers.eligible_offering'), description: platformText(locale, 'gift_vouchers.eligible_offering_description'), value_type: 'single_line_text', kinds: ['item'], localizable: false },
  pricing_note: { name: platformText(locale, 'cms.price_wording'), description: platformText(locale, 'cms_metadata.registry.an_explicitly_stated_price_such_as_market_price_use_only_when_no_2c94b7'), value_type: 'single_line_text', kinds: PRODUCT_KINDS },
  tagline: { name: platformText(locale, 'cms.short_introduction'), description: platformText(locale, 'cms_metadata.registry.a_short_sentence_shown_below_the_product_title_3bca29'), value_type: 'single_line_text', kinds: PRODUCT_KINDS },
  featured: { name: platformText(locale, 'site.posts.featured'), description: platformText(locale, 'cms.featured_description'), value_type: 'boolean', kinds: PRODUCT_KINDS },
  dietary_notes: { icon: 'i-lucide-leaf', name: platformText(locale, 'cms_metadata.registry.dietary_information_edf9fa'), description: platformText(locale, 'cms_metadata.registry.merchant_stated_dietary_facts_displayed_with_a_dish_66837c'), value_type: 'list.single_line_text', kinds: ['dish'] },
  allergens: { icon: 'i-lucide-triangle-alert', name: platformText(locale, 'cms_metadata.registry.allergens_7e0b7d'), description: platformText(locale, 'cms_metadata.registry.allergens_the_merchant_states_this_dish_contains_fd02eb'), value_type: 'list.single_line_text', kinds: ['dish'] },
  ingredients: { icon: 'i-lucide-carrot', name: platformText(locale, 'cms_metadata.registry.ingredients_87675d'), description: platformText(locale, 'cms_metadata.registry.ingredients_shown_in_the_dish_details_4f97f0'), value_type: 'list.single_line_text', kinds: ['dish'] },
  noodle: { icon: 'i-lucide-soup', name: platformText(locale, 'cms_metadata.registry.noodles_9d9157'), description: platformText(locale, 'cms_metadata.registry.authored_noodle_information_shown_as_dish_facts_these_do_not_establish_purchasable_9d4006'), value_type: 'list.single_line_text', kinds: ['dish'] },
  sizes: { icon: 'i-lucide-ruler', name: platformText(locale, 'cms_metadata.registry.serving_sizes_74f238'), description: platformText(locale, 'cms_metadata.registry.authored_serving_information_priced_choices_belong_in_variants_eab66a'), value_type: 'list.single_line_text', kinds: ['dish'] },
  soup: { icon: 'i-lucide-soup', name: platformText(locale, 'cms_metadata.registry.soup_ee127f'), description: platformText(locale, 'cms_metadata.registry.authored_soup_information_shown_with_the_dish_2733a5'), value_type: 'list.single_line_text', kinds: ['dish'] },
  toppings: { icon: 'i-lucide-salad', name: platformText(locale, 'cms_metadata.registry.toppings_bfe313'), description: platformText(locale, 'cms_metadata.registry.authored_topping_information_priced_choices_belong_in_variants_77505b'), value_type: 'list.single_line_text', kinds: ['dish'] },
  meeting_point: { icon: 'i-lucide-map-pin', name: platformText(locale, 'cms_metadata.registry.where_to_meet_d782d6'), service_name: platformText(locale, 'cms_metadata.registry.office_or_call_details_5f0fc0'), description: platformText(locale, 'cms_metadata.registry.instructions_shown_in_the_meeting_section_meeting_mode_and_video_links_are_113214'), value_type: 'multi_line_text', kinds: ['experience', 'service'] },
  included_items: { icon: 'i-lucide-package-check', name: platformText(locale, 'cms_metadata.registry.what_is_included_06cec1'), service_name: platformText(locale, 'cms_metadata.registry.what_the_consultation_covers_471aea'), description: platformText(locale, 'cms_metadata.registry.items_or_work_included_in_the_stated_price_shown_in_their_own_127fae'), value_type: 'list.single_line_text', kinds: ['experience', 'service'] },
  what_to_bring: { icon: 'i-lucide-backpack', name: platformText(locale, 'site.experience_detail.what_to_bring'), description: platformText(locale, 'cms_metadata.registry.items_customers_should_bring_shown_in_the_preparation_section_fb8f3f'), value_type: 'list.single_line_text', kinds: ['experience', 'service'] },
  preparation: { icon: 'i-lucide-clipboard-check', name: platformText(locale, 'cms_metadata.registry.before_you_arrive_455802'), service_name: platformText(locale, 'cms_metadata.registry.before_your_consultation_a1d604'), description: platformText(locale, 'cms_metadata.registry.preparation_instructions_shown_to_customers_before_a_session_or_appointment_c8f648'), value_type: 'multi_line_text', kinds: ['experience', 'service'] },
  your_property: { name: platformText(locale, 'cms_metadata.registry.your_property_bd0763'), description: platformText(locale, 'cms_metadata.registry.the_spaces_and_features_guests_should_know_about_this_home_ee37c0'), value_type: 'multi_line_text', kinds: ['stay'] },
  guest_access: { name: platformText(locale, 'cms_metadata.registry.guest_access_a96229'), description: platformText(locale, 'cms_metadata.registry.the_spaces_and_facilities_guests_can_use_during_their_stay_15ff75'), value_type: 'multi_line_text', kinds: ['stay'] },
  interaction_with_guests: { name: platformText(locale, 'cms_metadata.registry.interaction_with_guests_d20960'), description: platformText(locale, 'cms_metadata.registry.how_guests_can_contact_the_host_and_what_support_is_available_d53339'), value_type: 'multi_line_text', kinds: ['stay'] },
  other_details_to_note: { name: platformText(locale, 'cms_metadata.registry.other_details_to_note_da103c'), description: platformText(locale, 'cms_metadata.registry.additional_information_guests_should_know_before_booking_dfe157'), value_type: 'multi_line_text', kinds: ['stay'] },
  neighborhood_description: { name: platformText(locale, 'stay.neighborhood_description'), description: platformText(locale, 'cms_metadata.registry.host_authored_information_about_the_neighborhood_around_this_home_6e12f3'), value_type: 'multi_line_text', kinds: ['stay'], localizable: true, validations: { max_length: PRODUCT_LIMITS.description } },
  getting_around: { name: platformText(locale, 'stay.getting_around'), description: platformText(locale, 'cms_metadata.registry.host_authored_transport_and_getting_around_information_for_this_home_c496b7'), value_type: 'multi_line_text', kinds: ['stay'], localizable: true, validations: { max_length: PRODUCT_LIMITS.description } },
  house_rules: { icon: 'i-lucide-notebook-pen', name: platformText(locale, 'cms.house_rules'), description: platformText(locale, 'cms_metadata.registry.the_host_s_rules_for_guests_staying_in_the_home_shown_with_94d406'), value_type: 'multi_line_text', kinds: ['stay'] },
  ...stayHouseRuleToggles(locale),
  quiet_hours_start: { name: platformText(locale, 'cms_metadata.registry.quiet_hours_start_time_4a563b'), description: platformText(locale, 'cms_metadata.registry.local_start_of_quiet_hours_required_with_quiet_hours_and_its_end_a1c963'), value_type: 'single_line_text', localizable: false, validations: { choices: STAY_QUIET_HOUR_TIMES }, kinds: ['stay'] },
  quiet_hours_end: { name: platformText(locale, 'cms_metadata.registry.quiet_hours_end_time_71e5b6'), description: platformText(locale, 'cms_metadata.registry.local_end_of_quiet_hours_required_with_quiet_hours_and_its_start_e3bb1f'), value_type: 'single_line_text', localizable: false, validations: { choices: STAY_QUIET_HOUR_TIMES }, kinds: ['stay'] },
  ...staySafetyDetailFields(locale),
} as const), { getKey: (locale: string = 'en') => locale })
export type ProductDetailKey = keyof ReturnType<typeof detailFields>
/** The additional sections of a home's Description; its introduction is Product.description. */
export const STAY_DESCRIPTION_DETAIL_KEYS = ['your_property', 'guest_access', 'interaction_with_guests', 'other_details_to_note'] as const satisfies readonly ProductDetailKey[]
export const STAY_LOCATION_DETAIL_KEYS = ['neighborhood_description', 'getting_around'] as const satisfies readonly ProductDetailKey[]
export const stayHouseRuleDetailKeys = memoize((): readonly ProductDetailKey[] => [...Object.keys(stayHouseRuleToggles()) as Array<keyof ReturnType<typeof stayHouseRuleToggles>>, 'quiet_hours_start', 'quiet_hours_end', 'house_rules'], { getKey: () => 'en' })
const stayFocusedDetailKeys = memoize((): ReadonlySet<string> => new Set([...STAY_DESCRIPTION_DETAIL_KEYS, ...stayHouseRuleDetailKeys(), ...STAY_LOCATION_DETAIL_KEYS, ...staySafetyDetailKeys()]), { getKey: () => 'en' })
export function isStayFocusedDetail(key: string): boolean { return stayFocusedDetailKeys().has(key) }
export const allProductDetailFields = memoize((locale: string = 'en'): readonly ProductDetailField[] => (Object.entries(detailFields(locale)).map(([key, { service_name: _service, ...field }]: [string, ReturnType<typeof detailFields>[keyof ReturnType<typeof detailFields>] & { service_name?: string }]) => ({ ...field, id: key, key: key as ProductDetailKey, localizable: 'localizable' in field ? field.localizable : field.value_type !== 'boolean', validations: 'validations' in field ? field.validations : {} }))), { getKey: (locale: string = 'en') => locale })
/** A legal practice area names the shared consultation fields in a law office's words. */
const serviceDetailNames = memoize((locale: string = 'en'): Partial<Record<ProductDetailKey, string>> => (Object.fromEntries(Object.entries(detailFields(locale)).flatMap(([key, field]) => 'service_name' in field ? [[key, field.service_name]] : []))), { getKey: (locale: string = 'en') => locale })
export const PRICING_NOTE_HANDLE = 'pricing_note'
export const EXPERIENCE_ATTRIBUTE_HANDLES = { tagline: 'tagline', meetingPoint: 'meeting_point', includedItems: 'included_items', whatToBring: 'what_to_bring' } as const
export function productDetailFields(kind: ProductKind, locale = 'en'): ProductDetailField[] {
  return allProductDetailFields(locale).filter(field => field.kinds.includes(kind)).map(field => kind === 'service' && serviceDetailNames(locale)[field.key] ? { ...field, name: serviceDetailNames(locale)[field.key]! } : field)
}
export function productDetailKey(field: Pick<ProductDetailField, 'key'>): ProductDetailKey { return field.key }
export function assertProductKind(value: unknown): ProductKind {
  if (typeof value !== 'string' || !PRODUCT_KINDS.includes(value as ProductKind)) throw new ProductDetailError(`kind must be one of ${PRODUCT_KINDS.join(', ')}`)
  return value as ProductKind
}
export function validateProductDetails(kind: ProductKind, value: unknown, localizableOnly = false): ProductDetails {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProductDetailError('details must be an object')
  const fields = new Map(productDetailFields(kind).filter(field => !localizableOnly || field.localizable).map(field => [field.key, field]))
  const result: ProductDetails = localizableOnly ? {} : { featured: false }
  for (const [key, entry] of Object.entries(value)) {
    const field = fields.get(key as ProductDetailKey)
    if (!field) throw new ProductDetailError(`details.${key} is not a field for ${kind}`)
    result[field.key] = validateProductDetailValue(field, entry)
  }
  if (kind === 'stay' && !localizableOnly) {
    if (result.quiet_hours === true && (result.quiet_hours_start === undefined || result.quiet_hours_end === undefined)) throw new ProductDetailError('Quiet hours need both a start time and an end time')
    if (result.quiet_hours !== true && (result.quiet_hours_start !== undefined || result.quiet_hours_end !== undefined)) throw new ProductDetailError('Quiet hours must be enabled before setting their start and end times')
    for (const [key, field] of Object.entries(staySafetyFields())) {
      if (result[field.detailsKey] !== undefined && result[key as keyof ReturnType<typeof staySafetyFields>] !== true) throw new ProductDetailError(`details.${field.detailsKey} requires details.${key} to be true`)
    }
  }
  return result
}

/** The filled-in details another kind has no field for: a change to that kind removes them in the same write. */
export function detailsOutsideKind(kind: ProductKind, details: ProductDetails): ProductDetailKey[] {
  const fields = new Set(productDetailFields(kind).map(field => field.key))
  return (Object.keys(details) as ProductDetailKey[]).filter(key => !fields.has(key))
}

/** The canonical detail update: replacement by default, or an explicit focused merge. Under a new kind, only its own details are kept. */
export function patchProductDetails(kind: ProductKind, saved: ProductDetails, patch?: ProductDetailsPatch, mode?: 'merge' | 'replace'): ProductDetails {
  const current = { ...saved }
  for (const key of detailsOutsideKind(kind, saved)) Reflect.deleteProperty(current, key)
  if (mode !== undefined && mode !== 'merge' && mode !== 'replace') throw new ProductDetailError('details_mode must be merge or replace')
  if (patch === undefined) {
    if (mode !== undefined) throw new ProductDetailError('details_mode requires details')
    return validateProductDetails(kind, current)
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new ProductDetailError('details must be an object')
  if (mode !== 'merge') return validateProductDetails(kind, { featured: current.featured ?? false, ...patch })
  const fields = new Set(productDetailFields(kind).map(field => field.key))
  const merged = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (!fields.has(key as ProductDetailKey)) throw new ProductDetailError(`details.${key} is not a field for ${kind}`)
    if (value === null) Reflect.deleteProperty(merged, key)
    else merged[key as ProductDetailKey] = value
  }
  return validateProductDetails(kind, merged)
}

/** One authored rule projection for the listing, saved summaries and team guide. */
export function stayHouseRuleLines(details: ProductDetails, clock: (value: string) => string, locale = 'en'): string[] {
  const lines: string[] = []
  for (const [key, rule] of Object.entries(stayHouseRuleToggles(locale))) {
    const value = details[key as keyof ReturnType<typeof stayHouseRuleToggles>]
    if (typeof value !== 'boolean') continue
    if (key === 'quiet_hours' && value) {
      if (typeof details.quiet_hours_start !== 'string' || typeof details.quiet_hours_end !== 'string') throw new ProductDetailError('Quiet hours need both a start time and an end time')
      lines.push(`${rule.allowedLabel}: ${clock(details.quiet_hours_start)} – ${clock(details.quiet_hours_end)}`)
    } else lines.push(value ? rule.allowedLabel : rule.disallowedLabel)
  }
  if (typeof details.house_rules === 'string') lines.push(details.house_rules)
  return lines
}

export class ProductDetailError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProductDetailError'
  }
}

const DEFAULT_TEXT_MAX_LENGTH = 1_000
const DEFAULT_MULTILINE_MAX_LENGTH = PRODUCT_LIMITS.description
const DEFAULT_LIST_MAX_ITEMS = 100

export function productDetailsSchema(kind?: ProductKind, localizableOnly = false, clearable = false): Record<string, unknown> {
  const fields = kind ? productDetailFields(kind) : allProductDetailFields()
  return { type: 'object', additionalProperties: false, properties: Object.fromEntries(fields.filter(field => !localizableOnly || field.localizable).map(field => {
    if (field.value_type === 'boolean') return [field.key, { type: clearable ? ['boolean', 'null'] : 'boolean' }]
    const multiline = field.value_type === 'multi_line_text'
    const text = { type: 'string', minLength: 1,
      maxLength: field.validations.max_length ?? (multiline ? DEFAULT_MULTILINE_MAX_LENGTH : DEFAULT_TEXT_MAX_LENGTH),
      pattern: multiline ? '^[\\s\\S]*\\S[\\s\\S]*$' : '^(?=[\\s\\S]*\\S)[^\\r\\n]*$',
      ...(field.validations.choices ? { enum: field.validations.choices } : {}),
    }
    const value = field.value_type === 'list.single_line_text'
      ? { type: 'array', maxItems: field.validations.max_items ?? DEFAULT_LIST_MAX_ITEMS, uniqueItems: true, items: text }
      : text
    return [field.key, clearable ? { anyOf: [value, { type: 'null' }] } : value]
  })) }
}

function assertText(value: unknown, rules: ProductDetailField['validations'], fallbackMax: number, label: string): string {
  if (typeof value !== 'string') throw new ProductDetailError(`${label} must be a string`)
  if (value.trim() === '') throw new ProductDetailError(`${label} must not be blank`)
  const max = rules.max_length ?? fallbackMax
  if (value.length > max) throw new ProductDetailError(`${label} must be at most ${max} characters`)
  if (rules.choices && !rules.choices.includes(value)) {
    throw new ProductDetailError(`${label} must be one of: ${rules.choices.join(', ')}`)
  }
  return value
}

/**
 * The single validation implementation. Imports, CMS, MCP, onboarding and
 * every other mutation path call this — there is no second copy that accepts
 * a value this one would reject.
 */
export function validateProductDetailValue(definition: ProductDetailField, value: unknown): ProductDetailValue {
  const rules = definition.validations
  switch (definition.value_type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw new ProductDetailError(`${definition.key} must be a boolean`)
      return value
    case 'single_line_text': {
      const text = assertText(value, rules, DEFAULT_TEXT_MAX_LENGTH, definition.key)
      if (/[\r\n]/.test(text)) throw new ProductDetailError(`${definition.key} must be a single line`)
      return text
    }
    case 'multi_line_text':
      return assertText(value, rules, DEFAULT_MULTILINE_MAX_LENGTH, definition.key)
    case 'list.single_line_text': {
      if (!Array.isArray(value)) throw new ProductDetailError(`${definition.key} must be a list`)
      const max = rules.max_items ?? DEFAULT_LIST_MAX_ITEMS
      if (value.length > max) throw new ProductDetailError(`${definition.key} must have at most ${max} entries`)
      const items = value.map((entry, index) => {
        const text = assertText(entry, rules, DEFAULT_TEXT_MAX_LENGTH, `${definition.key}[${index}]`)
        if (/[\r\n]/.test(text)) throw new ProductDetailError(`${definition.key}[${index}] must be a single line`)
        return text
      })
      if (new Set(items).size !== items.length) throw new ProductDetailError(`${definition.key} entries must be distinct`)
      return items
    }
  }
}
