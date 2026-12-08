import { memoize } from './memoize'
import { platformText } from './platform-locales.ts'
import { STAY_ALARM_AMENITIES, stayAlarmDetails, STAY_ALARM_DETAIL_KEYS, stayAmenities, stayAmenityAvailability, type StayAmenityAnswer } from './stay-listing.ts'

/** Public disclosures authored by a host. Unanswered choices are not a No. */
export const STAY_SAFETY_DETAILS_LIMIT = 300
export const staySafetyFields = memoize((locale: string = 'en') => ({
  unsecured_pool: { name: platformText(locale, 'cms_metadata.registry.unsecured_pool_or_hot_tub_5f4aba'), description: platformText(locale, 'cms_metadata.registry.guests_can_reach_a_pool_or_hot_tub_without_a_gate_or_afd5cb'), detailsKey: 'unsecured_pool_details' },
  nearby_water: { name: platformText(locale, 'cms_metadata.registry.nearby_water_967cf9'), description: platformText(locale, 'cms_metadata.registry.guests_can_reach_a_body_of_water_on_or_next_to_the_beb5a5'), detailsKey: 'nearby_water_details' },
  climbing_structures: { name: platformText(locale, 'cms_metadata.registry.climbing_or_play_structures_ac58c8'), description: platformText(locale, 'cms_metadata.registry.play_or_climbing_structures_are_available_to_guests_bb8c86'), detailsKey: 'climbing_structures_details' },
  unprotected_heights: { name: platformText(locale, 'cms_metadata.registry.unprotected_heights_7ae3e6'), description: platformText(locale, 'cms_metadata.registry.elevated_areas_are_accessible_without_a_railing_or_other_protection_ac6f1e'), detailsKey: 'unprotected_heights_details' },
  dangerous_animals: { name: platformText(locale, 'cms_metadata.registry.potentially_dangerous_animals_cf7a72'), description: platformText(locale, 'cms_metadata.registry.animals_that_could_cause_harm_live_on_or_near_the_property_35750f'), detailsKey: 'dangerous_animals_details' },
  exterior_security_cameras: { name: platformText(locale, 'cms_metadata.registry.exterior_security_cameras_6fe150'), description: platformText(locale, 'cms_metadata.registry.describe_exterior_cameras_what_they_monitor_and_whether_they_record_audio_or_56620e'), detailsKey: 'exterior_security_cameras_details', disallowedLabel: platformText(locale, 'cms_metadata.registry.no_exterior_security_cameras_b40954') },
  noise_decibel_monitors: { name: platformText(locale, 'cms_metadata.registry.noise_decibel_monitors_44814c'), description: platformText(locale, 'cms_metadata.registry.devices_measure_sound_levels_without_recording_conversations_5485f5'), detailsKey: 'noise_decibel_monitors_details', disallowedLabel: platformText(locale, 'cms_metadata.registry.no_noise_decibel_monitors_0bdba4') },
  stairs_required: { name: platformText(locale, 'cms_metadata.registry.guests_must_climb_stairs_4b02e9'), description: platformText(locale, 'cms_metadata.registry.guests_need_to_use_stairs_during_their_stay_06dc79'), detailsKey: 'stairs_required_details' },
  potential_noise: { name: platformText(locale, 'cms_metadata.registry.potential_noise_during_stays_4a064f'), description: platformText(locale, 'cms_metadata.registry.guests_may_hear_traffic_construction_or_other_noise_570d3a'), detailsKey: 'potential_noise_details' },
  resident_pets: { name: platformText(locale, 'cms_metadata.registry.pets_live_on_the_property_fffb2a'), description: platformText(locale, 'cms_metadata.registry.guests_may_encounter_animals_that_live_here_484177'), detailsKey: 'resident_pets_details' },
  no_property_parking: { name: platformText(locale, 'cms_metadata.registry.no_parking_on_the_property_7d4be4'), description: platformText(locale, 'cms_metadata.registry.dedicated_guest_parking_is_not_available_on_the_property_0021f9'), detailsKey: 'no_property_parking_details' },
  shared_spaces: { name: platformText(locale, 'cms_metadata.registry.shared_spaces_bdf7e3'), description: platformText(locale, 'cms_metadata.registry.guests_share_some_spaces_with_other_people_1ab547'), detailsKey: 'shared_spaces_details' },
  limited_essentials: { name: platformText(locale, 'cms_metadata.registry.limited_essential_amenities_49adba'), description: platformText(locale, 'cms_metadata.registry.tell_guests_which_everyday_essentials_are_unavailable_da591a'), detailsKey: 'limited_essentials_details' },
  weapons_on_property: { name: platformText(locale, 'cms_metadata.registry.weapons_on_the_property_1f6a8c'), description: platformText(locale, 'cms_metadata.registry.tell_guests_about_weapons_stored_on_the_property_3bf054'), detailsKey: 'weapons_on_property_details' },
} as const), { getKey: (locale: string = 'en') => locale })

export const staySafetySections = memoize((locale: string = 'en') => ({
  considerations: { label: platformText(locale, 'cms_metadata.registry.safety_considerations_f1e973'), fields: ['unsecured_pool', 'nearby_water', 'climbing_structures', 'unprotected_heights', 'dangerous_animals'], textKey: 'special_safety_considerations' },
  devices: { label: platformText(locale, 'cms_metadata.registry.safety_devices_e745cd'), fields: ['exterior_security_cameras', 'noise_decibel_monitors'] },
  'property-info': { label: platformText(locale, 'cms_metadata.registry.property_info_5f6884'), fields: ['stairs_required', 'potential_noise', 'resident_pets', 'no_property_parking', 'shared_spaces', 'limited_essentials', 'weapons_on_property'] },
} as const), { getKey: (locale: string = 'en') => locale })
export type StaySafetySection = keyof ReturnType<typeof staySafetySections>
export type StaySafetyFlag = keyof ReturnType<typeof staySafetyFields>
export type StaySafetyDetailKey = ReturnType<typeof staySafetyFields>[StaySafetyFlag]['detailsKey'] | 'special_safety_considerations' | typeof STAY_ALARM_DETAIL_KEYS[keyof typeof STAY_ALARM_DETAIL_KEYS]
export type StaySafetyKey = StaySafetyFlag | StaySafetyDetailKey

/** The registry consumed by the one Product details validator and schema. */
export const staySafetyDetailFields = memoize((locale: string = 'en') => ({
  ...Object.fromEntries(Object.entries(staySafetyFields(locale)).flatMap(([key, field]) => [
    [key, { name: field.name, description: field.description, value_type: 'boolean', kinds: ['stay'], localizable: false, validations: {} }],
    [field.detailsKey, { name: platformText(locale, 'cms_metadata.registry.value_1_details_740a89', { value_1: field.name }), description: platformText(locale, 'cms_metadata.registry.host_authored_details_about_value_1_requires_its_disclosure_to_be_yes_112740', { value_1: field.name.toLowerCase() }), value_type: 'multi_line_text', kinds: ['stay'], localizable: true, validations: { max_length: STAY_SAFETY_DETAILS_LIMIT } }],
  ])) as Record<StaySafetyFlag | ReturnType<typeof staySafetyFields>[StaySafetyFlag]['detailsKey'], { name: string; description: string; value_type: 'boolean' | 'multi_line_text'; kinds: readonly ['stay']; localizable: boolean; validations: { max_length?: number } }>,
  [STAY_ALARM_DETAIL_KEYS.carbon_monoxide_detector]: { name: stayAlarmDetails(locale).carbon_monoxide_detector.name, description: stayAlarmDetails(locale).carbon_monoxide_detector.description, value_type: 'multi_line_text', kinds: ['stay'], localizable: true, validations: { max_length: STAY_SAFETY_DETAILS_LIMIT } },
  [STAY_ALARM_DETAIL_KEYS.smoke_detector]: { name: stayAlarmDetails(locale).smoke_detector.name, description: stayAlarmDetails(locale).smoke_detector.description, value_type: 'multi_line_text', kinds: ['stay'], localizable: true, validations: { max_length: STAY_SAFETY_DETAILS_LIMIT } },
  special_safety_considerations: { name: platformText(locale, 'cms_metadata.registry.special_safety_considerations_70351a'), description: platformText(locale, 'cms_metadata.registry.other_property_features_that_guests_should_know_could_be_unsafe_and_why_8fd216'), value_type: 'multi_line_text', kinds: ['stay'], localizable: true, validations: { max_length: STAY_SAFETY_DETAILS_LIMIT } },
} as const), { getKey: (locale: string = 'en') => locale })
export const staySafetyDetailKeys = memoize(() => Object.keys(staySafetyDetailFields()) as StaySafetyKey[], { getKey: () => 'en' })

export function staySafetySectionKeys(section: StaySafetySection): StaySafetyKey[] {
  const group = staySafetySections()[section]
  return [...group.fields.flatMap(key => [key, staySafetyFields()[key].detailsKey]), ...('textKey' in group ? [group.textKey] : []), ...(section === 'devices' ? Object.values(STAY_ALARM_DETAIL_KEYS) : [])]
}
/** One projection for saved summaries, the guest listing and the team guide. */
export function staySafetyLines(details: Readonly<Record<string, unknown>>, options: { section?: StaySafetySection; includeNo?: boolean } = {}, locale = 'en'): string[] {
  const sections = options.section ? [options.section] : Object.keys(staySafetySections(locale)) as StaySafetySection[]
  return sections.flatMap((section) => {
    const group = staySafetySections(locale)[section]
    const lines: string[] = []
    for (const key of group.fields) {
      const field = staySafetyFields(locale)[key]
      if (details[key] === true) {
        const extra = details[field.detailsKey]
        lines.push(`${field.name}${typeof extra === 'string' ? `\n${extra}` : ''}`)
      } else if (details[key] === false && ('disallowedLabel' in field || options.includeNo)) {
        lines.push('disallowedLabel' in field ? field.disallowedLabel : platformText(locale, 'cms_metadata.registry.value_1_no_e9942e', { value_1: field.name }))
      }
    }
    if ('textKey' in group && typeof details[group.textKey] === 'string') lines.push(details[group.textKey] as string)
    return lines
  })
}
/** The same authored alarm facts in host summaries and the guest listing. */
export function stayAlarmLines(answers: readonly StayAmenityAnswer[], details: Readonly<Record<string, unknown>>, options: { includeUnknown?: boolean; absent?: (label: string) => string; unknown?: (label: string) => string } = {}, locale = 'en'): string[] {
  return STAY_ALARM_AMENITIES.flatMap(code => {
    const available = stayAmenityAvailability(answers, code)
    const label = stayAmenities(locale)[code].label
    if (available === true) {
      const extra = details[STAY_ALARM_DETAIL_KEYS[code]]
      return [`${label}${typeof extra === 'string' ? `\n${extra}` : ''}`]
    }
    if (available === false) return [options.absent?.(label) ?? platformText(locale, 'cms_metadata.registry.value_1_not_installed_84a785', { value_1: label })]
    return options.includeUnknown ? [options.unknown?.(label) ?? platformText(locale, 'cms_metadata.registry.value_1_not_reported_e72360', { value_1: label })] : []
  })
}
