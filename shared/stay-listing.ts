import { memoize } from './memoize'
import { platformText } from './platform-locales.ts'
/**
 * The fixed vocabularies a place to stay is described in: what kind of place
 * it is, what it offers, how it cancels, how guests get in and what they do
 * before they leave. Each is a code list; the database stores the code, every
 * surface shows the label. Property types and amenities are Airbnb's own
 * catalog, codes included, read from Airbnb's listing editor, so a home
 * described here maps one to one onto its Airbnb listing.
 */

/** Public map precision for the homes at a location; neither mode shares their street address. */
export const STAY_MAP_SHARING_MODES = ['general', 'specific'] as const
export type StayMapSharing = typeof STAY_MAP_SHARING_MODES[number]

export function parseStayMapSharing(value: unknown): StayMapSharing {
  if (typeof value !== 'string' || !STAY_MAP_SHARING_MODES.includes(value as StayMapSharing)) throw new TypeError('stay_map_sharing must be general or specific')
  return value as StayMapSharing
}

/** The privacy of the accommodation offered, independently of its building type. */
export const stayListingTypes = memoize((locale: string = 'en') => ({
  entire_place: { label: platformText(locale, 'cms_metadata.registry.entire_place_d19187'), description: platformText(locale, 'cms_metadata.registry.guests_have_the_whole_property_to_themselves_4d479e'), schemaType: 'EntirePlace' },
  private_room: { label: platformText(locale, 'cms_metadata.registry.room_911ea8'), description: platformText(locale, 'cms_metadata.registry.guests_have_a_private_room_and_may_share_other_areas_be215d'), schemaType: 'PrivateRoom' },
  shared_room: { label: platformText(locale, 'cms_metadata.registry.shared_room_cf4e87'), description: platformText(locale, 'cms_metadata.registry.guests_share_the_sleeping_area_with_other_people_6ce5ec'), schemaType: 'SharedRoom' },
} as const), { getKey: (locale: string = 'en') => locale })
export type StayListingType = keyof ReturnType<typeof stayListingTypes>

export const stayPropertySizeUnits = memoize((locale: string = 'en') => ({
  square_meters: { label: platformText(locale, 'cms_metadata.registry.square_meters_b13197'), symbol: 'm²' },
  square_feet: { label: platformText(locale, 'cms_metadata.registry.square_feet_b07a07'), symbol: 'sq ft' },
} as const), { getKey: (locale: string = 'en') => locale })
export type StayPropertySizeUnit = keyof ReturnType<typeof stayPropertySizeUnits>

/** Airbnb's property types ("Which is most like your place?"), with Airbnb's description of each. */
export const stayPropertyTypes = memoize((locale: string = 'en') => ({
  apartment: { icon: 'i-lucide-building-2', label: platformText(locale, 'cms_metadata.registry.rental_unit_2e5a36'), description: platformText(locale, 'cms_metadata.registry.a_rented_place_within_a_multi_unit_residential_building_or_complex_71195f') },
  condominium: { icon: 'i-lucide-building', label: platformText(locale, 'cms_metadata.registry.condo_edb9d1'), description: platformText(locale, 'cms_metadata.registry.a_place_within_a_multi_unit_building_or_complex_owned_by_the_0818dd') },
  serviced_apartment: { icon: 'i-lucide-concierge-bell', label: platformText(locale, 'cms_metadata.registry.serviced_apartment_664efd'), description: platformText(locale, 'cms_metadata.registry.an_apartment_with_hotel_like_amenities_serviced_by_a_professional_management_company_8b0cf7') },
  loft: { icon: 'i-lucide-warehouse', label: platformText(locale, 'cms_metadata.registry.loft_85aef4'), description: platformText(locale, 'cms_metadata.registry.an_open_layout_apartment_or_condo_which_may_have_short_interior_walls_ccc94e') },
  house: { icon: 'i-lucide-house', label: platformText(locale, 'cms_metadata.registry.stay_property_home'), description: platformText(locale, 'cms_metadata.registry.a_home_that_may_stand_alone_or_have_shared_walls_546ebf') },
  townhouse: { icon: 'i-lucide-building-2', label: platformText(locale, 'cms_metadata.registry.townhouse_305d33'), description: platformText(locale, 'cms_metadata.registry.a_multi_level_row_or_terrace_house_that_shares_walls_and_possibly_58de2c') },
  bungalow: { icon: 'i-lucide-house', label: platformText(locale, 'cms_metadata.registry.bungalow_4dcb6b'), description: platformText(locale, 'cms_metadata.registry.a_single_level_house_with_a_wide_front_porch_and_a_sloping_436477') },
  cabin: { icon: 'i-lucide-house', label: platformText(locale, 'cms_metadata.registry.cabin_dfab94'), description: platformText(locale, 'cms_metadata.registry.a_house_made_with_natural_materials_like_wood_and_built_in_a_75f2ec') },
  chalet: { icon: 'i-lucide-mountain-snow', label: platformText(locale, 'cms_metadata.registry.chalet_6b2986'), description: platformText(locale, 'cms_metadata.registry.a_wooden_house_with_a_sloped_roof_popular_for_skiing_or_summer_778553') },
  earthhouse: { icon: 'i-lucide-mountain', label: platformText(locale, 'cms_metadata.registry.earthen_home_8703d2'), description: platformText(locale, 'cms_metadata.registry.a_home_built_in_the_ground_or_made_from_materials_like_rammed_af6e5f') },
  hut: { icon: 'i-lucide-tent', label: platformText(locale, 'cms_metadata.registry.hut_caf054'), description: platformText(locale, 'cms_metadata.registry.a_home_made_of_wood_or_mud_that_may_have_a_thatched_44ce9e') },
  lighthouse: { icon: 'i-blawby-lighthouse', label: platformText(locale, 'cms_metadata.registry.lighthouse_68bd57'), description: platformText(locale, 'cms_metadata.registry.a_tower_near_water_with_a_bright_light_used_at_any_point_cab5a5') },
  villa: { icon: 'i-lucide-house-heart', label: platformText(locale, 'cms_metadata.registry.villa_afad4c'), description: platformText(locale, 'cms_metadata.registry.a_luxury_home_that_may_have_indoor_outdoor_spaces_gardens_and_pools_efa9dc') },
  dome: { icon: 'i-blawby-dome', label: platformText(locale, 'cms_metadata.registry.dome_8baccb'), description: platformText(locale, 'cms_metadata.registry.a_home_with_a_domed_roof_or_spherical_shape_such_as_a_ba9ee7') },
  cottage: { icon: 'i-lucide-house', label: platformText(locale, 'cms_metadata.registry.cottage_353cc6'), description: platformText(locale, 'cms_metadata.registry.a_cozy_house_built_in_a_rural_area_or_near_a_lake_17155a') },
  farmstay: { icon: 'i-lucide-tractor', label: platformText(locale, 'cms_metadata.registry.farm_stay_6bd067'), description: platformText(locale, 'cms_metadata.registry.a_rural_stay_where_guests_may_spend_time_in_an_agricultural_setting_23133b') },
  houseboat: { icon: 'i-lucide-ship', label: platformText(locale, 'cms_metadata.registry.houseboat_1896c7'), description: platformText(locale, 'cms_metadata.registry.a_floating_home_constructed_from_similar_materials_as_a_land_based_home_ba6841') },
  tiny_house: { icon: 'i-lucide-house', label: platformText(locale, 'cms_metadata.registry.tiny_home_7e5124'), description: platformText(locale, 'cms_metadata.registry.a_stand_alone_house_that_s_usually_less_than_400_square_feet_f3f922') },
  guesthouse: { icon: 'i-lucide-house-plus', label: platformText(locale, 'cms_metadata.registry.guesthouse_b113bb'), description: platformText(locale, 'cms_metadata.registry.a_separate_building_from_the_main_house_6aee45') },
  private_suite: { icon: 'i-lucide-door-open', label: platformText(locale, 'cms_metadata.registry.guest_suite_c8b750'), description: platformText(locale, 'cms_metadata.registry.a_space_with_a_private_entrance_inside_of_or_attached_to_a_d1cc77') },
  boat: { icon: 'i-lucide-sailboat', label: platformText(locale, 'cms_metadata.registry.boat_90406b'), description: platformText(locale, 'cms_metadata.registry.a_boat_sailboat_or_yacht_moored_during_guest_visits_not_a_houseboat_4d123a') },
  castle: { icon: 'i-lucide-castle', label: platformText(locale, 'cms_metadata.registry.castle_419fb3'), description: platformText(locale, 'cms_metadata.registry.a_majestic_possibly_historical_building_that_may_have_towers_and_moats_f9c5d4') },
  cave: { icon: 'i-lucide-mountain', label: platformText(locale, 'cms_metadata.registry.cave_9530bf'), description: platformText(locale, 'cms_metadata.registry.a_natural_or_carved_dwelling_on_a_hillside_or_cliff_37efda') },
  igloo: { icon: 'i-blawby-dome', label: platformText(locale, 'cms_metadata.registry.ice_dome_e9b6dd'), description: platformText(locale, 'cms_metadata.registry.a_dome_shaped_structure_made_of_snow_and_ice_found_in_cold_b03ca2') },
  island: { icon: 'i-lucide-tree-palm', label: platformText(locale, 'cms_metadata.registry.island_730f50'), description: platformText(locale, 'cms_metadata.registry.a_piece_of_land_surrounded_by_water_ae57db') },
  plane: { icon: 'i-lucide-plane', label: platformText(locale, 'cms_metadata.registry.plane_c66523'), description: platformText(locale, 'cms_metadata.registry.an_aircraft_that_s_been_converted_into_a_place_to_stay_9f2d3e') },
  rv: { icon: 'i-lucide-caravan', label: platformText(locale, 'cms_metadata.registry.camper_rv_5d69a8'), description: platformText(locale, 'cms_metadata.registry.a_motorhome_or_camping_trailer_that_s_half_home_and_half_vehicle_33240f') },
  tent: { icon: 'i-lucide-tent', label: platformText(locale, 'cms_metadata.registry.tent_180aca'), description: platformText(locale, 'cms_metadata.registry.a_usually_portable_collapsible_structure_made_from_fabric_and_poles_2b4d02') },
  tipi: { icon: 'i-lucide-tent', label: platformText(locale, 'cms_metadata.registry.tipi_e7ff26'), description: platformText(locale, 'cms_metadata.registry.a_cone_shaped_tent_supported_by_poles_with_a_flap_door_and_8ad50f') },
  train: { icon: 'i-lucide-train-front', label: platformText(locale, 'cms_metadata.registry.train_e99c90'), description: platformText(locale, 'cms_metadata.registry.a_caboose_boxcar_or_other_railroad_car_converted_to_a_living_space_31cae6') },
  treehouse: { icon: 'i-blawby-treehouse', label: platformText(locale, 'cms_metadata.registry.treehouse_301b7d'), description: platformText(locale, 'cms_metadata.registry.a_dwelling_built_into_the_trunk_or_branches_of_a_tree_or_1f137b') },
  yurt: { icon: 'i-blawby-yurt', label: platformText(locale, 'cms_metadata.registry.yurt_3ba8fc'), description: platformText(locale, 'cms_metadata.registry.a_round_tent_built_on_a_collapsible_wooden_framework_4ad884') },
  other: { icon: 'i-lucide-shapes', label: platformText(locale, 'cms.other'), description: "" },
  barn: { icon: 'i-lucide-warehouse', label: platformText(locale, 'cms_metadata.registry.barn_84113c'), description: platformText(locale, 'cms_metadata.registry.a_converted_space_in_a_building_used_at_any_time_for_grain_b6903c') },
  campsite: { icon: 'i-lucide-tent-tree', label: platformText(locale, 'cms_metadata.registry.campsite_d84ed9'), description: platformText(locale, 'cms_metadata.registry.an_area_of_land_where_guests_can_set_up_a_tent_yurt_79ecc6') },
  windmill: { icon: 'i-blawby-windmill', label: platformText(locale, 'cms_metadata.registry.windmill_d09d61'), description: platformText(locale, 'cms_metadata.registry.a_living_space_in_a_structure_used_at_any_point_to_generate_5dea0e') },
  bus: { icon: 'i-lucide-bus', label: platformText(locale, 'cms_metadata.registry.bus_bb3d83'), description: platformText(locale, 'cms_metadata.registry.a_converted_multi_passenger_vehicle_with_a_creatively_reimagined_interior_6eeaf2') },
  holiday_park: { icon: 'i-lucide-tent-tree', label: platformText(locale, 'cms_metadata.registry.holiday_park_1c2bc8'), description: platformText(locale, 'cms_metadata.registry.a_plot_of_land_with_cabins_or_campsites_in_australia_or_new_cf43b4') },
  ranch: { icon: 'i-lucide-tractor', label: platformText(locale, 'cms_metadata.registry.ranch_d64517'), description: platformText(locale, 'cms_metadata.registry.a_home_on_a_large_area_of_land_used_to_raise_livestock_9a1541') },
  religious_building: { icon: 'i-lucide-church', label: platformText(locale, 'cms_metadata.registry.religious_building_7322d5'), description: platformText(locale, 'cms_metadata.registry.a_converted_space_in_a_former_place_of_worship_like_a_church_cafee5') },
  riad: { icon: 'i-lucide-house', label: platformText(locale, 'cms_metadata.registry.riad_7a4414'), description: platformText(locale, 'cms_metadata.registry.a_traditional_home_with_an_open_air_courtyard_or_garden_in_morocco_257ad5') },
  shipping_container: { icon: 'i-lucide-container', label: platformText(locale, 'cms_metadata.registry.shipping_container_093db4'), description: platformText(locale, 'cms_metadata.registry.a_converted_steel_container_once_used_to_transport_goods_31a253') },
  tower: { icon: 'i-lucide-building', label: platformText(locale, 'cms_metadata.registry.tower_aeb110'), description: platformText(locale, 'cms_metadata.registry.a_free_standing_structure_that_s_several_stories_tall_with_a_view_9dde0d') },
  bnb: { icon: 'i-lucide-coffee', label: platformText(locale, 'cms_metadata.registry.bed_and_breakfast_90ba03'), description: platformText(locale, 'cms_metadata.registry.a_hospitality_business_offering_guests_breakfast_with_a_host_on_site_c3b2b0') },
  nature_eco_lodge: { icon: 'i-lucide-trees', label: platformText(locale, 'cms_metadata.registry.nature_lodge_91153d'), description: platformText(locale, 'cms_metadata.registry.a_business_offering_stays_near_natural_settings_like_forests_or_mountains_0cc66e') },
  boutique_hotel: { icon: 'i-lucide-hotel', label: platformText(locale, 'cms_metadata.registry.boutique_hotel_f6371b'), description: platformText(locale, 'cms_metadata.registry.a_hospitality_business_with_a_unique_style_or_theme_defining_its_identity_48b54d') },
  hostel: { icon: 'i-lucide-bed-single', label: platformText(locale, 'cms_metadata.registry.hostel_62fefd'), description: platformText(locale, 'cms_metadata.registry.a_hospitality_business_that_rents_beds_in_shared_dorms_and_private_rooms_1a7ebc') },
  aparthotel: { icon: 'i-lucide-building-2', label: platformText(locale, 'cms_metadata.registry.aparthotel_6c8daf'), description: platformText(locale, 'cms_metadata.registry.a_place_with_hotel_like_amenities_and_rooms_that_feel_like_apartments_d91ae7') },
  hotel: { icon: 'i-lucide-hotel', label: platformText(locale, 'cms_metadata.registry.hotel_509b3c'), description: platformText(locale, 'cms_metadata.registry.a_business_offering_private_rooms_suites_or_unique_stays_for_guests_a5c9ca') },
  resort: { icon: 'i-lucide-tree-palm', label: platformText(locale, 'cms_metadata.registry.resort_9361c2'), description: platformText(locale, 'cms_metadata.registry.a_hospitality_business_with_more_amenities_and_services_than_a_hotel_5748a3') },
} as const satisfies Record<string, { icon: string; label: string; description: string }>), { getKey: (locale: string = 'en') => locale })

export type StayPropertyType = keyof ReturnType<typeof stayPropertyTypes>

/** Airbnb's property groups and the types each offers; a type can sit in several groups. */
export const stayPropertyTypeGroups = memoize((locale: string = 'en') => ({
  apartments: { icon: 'i-lucide-building-2', label: platformText(locale, 'cms_metadata.registry.apartment_3fc028'), types: ['apartment', 'condominium', 'serviced_apartment', 'loft'] },
  houses: { icon: 'i-lucide-house', label: platformText(locale, 'cms_metadata.registry.house_2526c6'), types: ['house', 'townhouse', 'bungalow', 'cabin', 'chalet', 'earthhouse', 'hut', 'lighthouse', 'villa', 'dome', 'cottage', 'farmstay', 'houseboat', 'tiny_house'] },
  secondary_units: { icon: 'i-lucide-house-plus', label: platformText(locale, 'cms_metadata.registry.secondary_unit_2def50'), types: ['guesthouse', 'private_suite', 'farmstay'] },
  unique_homes: { icon: 'i-lucide-tent-tree', label: platformText(locale, 'cms_metadata.registry.unique_space_537f86'), types: ['boat', 'castle', 'cave', 'earthhouse', 'hut', 'igloo', 'island', 'lighthouse', 'plane', 'rv', 'tent', 'tipi', 'train', 'treehouse', 'yurt', 'other', 'dome', 'barn', 'campsite', 'farmstay', 'houseboat', 'tiny_house', 'windmill', 'bus', 'holiday_park', 'ranch', 'religious_building', 'riad', 'shipping_container', 'tower'] },
  bnb: { icon: 'i-lucide-coffee', label: platformText(locale, 'cms_metadata.registry.bed_and_breakfast_90ba03'), types: ['bnb', 'nature_eco_lodge', 'farmstay'] },
  boutique_hotels_and_more: { icon: 'i-lucide-hotel', label: platformText(locale, 'cms_metadata.registry.boutique_hotel_f6371b'), types: ['boutique_hotel', 'nature_eco_lodge', 'hostel', 'serviced_apartment', 'aparthotel', 'hotel', 'resort'] },
} as const satisfies Record<string, { icon: string; label: string; types: readonly StayPropertyType[] }>), { getKey: (locale: string = 'en') => locale })
export type StayPropertyTypeGroup = keyof ReturnType<typeof stayPropertyTypeGroups>

/** The groups Airbnb offers a type in: one for most types, several for a few such as farmstay. */
export function stayPropertyTypeGroupsOf(type: unknown): StayPropertyTypeGroup[] {
  return (Object.entries(stayPropertyTypeGroups()) as [StayPropertyTypeGroup, { types: readonly string[] }][]).filter(([, group]) => group.types.includes(type as string)).map(([code]) => code)
}

export function isStayPropertyType(group: unknown, type: unknown): group is StayPropertyTypeGroup {
  return typeof group === 'string' && Object.hasOwn(stayPropertyTypeGroups(), group)
    && (stayPropertyTypeGroups()[group as StayPropertyTypeGroup].types as readonly string[]).includes(type as string)
}

/**
 * Airbnb's cancellation policies for stays shorter than 28 nights, in Airbnb's
 * words: the summary, the two terms and the partial-refund detail its listing
 * editor shows the host, and the summary and detail a guest reads addressed to
 * them. Strict is Airbnb's invitation-only policy, worded as its Help Center
 * states it.
 */
export const stayCancellationPolicies = memoize((locale: string = 'en') => ({
  flexible: {
    label: platformText(locale, 'cms.flexible'), summary: platformText(locale, 'cms_metadata.registry.guests_get_a_full_refund_if_they_cancel_up_to_a_day_9689f3'),
    terms: [platformText(locale, 'cms_metadata.stay.full_refund_at_least_1_day_before_check_in'), platformText(locale, 'cms_metadata.stay.partial_refund_within_1_day_of_check_in')],
    detail: platformText(locale, 'cms_metadata.stay.guests_who_cancel_within_1_day_of_check_in_will_be_charged_for_1_night_if_guests_cancel_during_their'),
    guest: { summary: platformText(locale, 'cms_metadata.registry.get_a_full_refund_if_you_cancel_up_to_a_day_before_check_in'), detail: platformText(locale, 'cms_metadata.stay.if_you_cancel_within_1_day_of_check_in_you_are_charged_for_1_night') },
  },
  moderate: {
    label: platformText(locale, 'cms_metadata.registry.moderate_5c42af'), summary: platformText(locale, 'cms_metadata.registry.guests_get_a_full_refund_if_they_cancel_up_to_5_days_bd621f'),
    terms: [platformText(locale, 'cms_metadata.stay.full_refund_at_least_5_days_before_check_in'), platformText(locale, 'cms_metadata.stay.partial_refund_within_5_days_of_check_in')],
    detail: platformText(locale, 'cms_metadata.stay.guests_who_cancel_within_5_days_of_check_in_or_during_their_trip_will_be_charged_1_extra_night_and_r'),
    guest: { summary: platformText(locale, 'cms_metadata.registry.get_a_full_refund_if_you_cancel_up_to_5_days_before_check_in'), detail: platformText(locale, 'cms_metadata.stay.if_you_cancel_within_5_days_of_check_in_or_during_your_trip') },
  },
  limited: {
    label: platformText(locale, 'cms_metadata.registry.limited_e5125d'), summary: platformText(locale, 'cms_metadata.registry.full_refund_at_least_14_days_before_check_in_3618c8'),
    terms: [platformText(locale, 'cms_metadata.registry.full_refund_at_least_14_days_before_check_in_3618c8'), platformText(locale, 'cms_metadata.stay.partial_refund_7_14_days_before_check_in')],
    detail: platformText(locale, 'cms_metadata.stay.guests_who_cancel_7_14_days_before_check_in_get_50_back_after_that_their_trip_is_non_refundable'),
    guest: { summary: platformText(locale, 'cms_metadata.registry.full_refund_at_least_14_days_before_check_in_3618c8'), detail: platformText(locale, 'cms_metadata.stay.if_you_cancel_7_14_days_before_check_in_you_get_50_back') },
  },
  firm: {
    label: platformText(locale, 'cms_metadata.registry.firm_cf2643'), summary: platformText(locale, 'cms_metadata.registry.guests_get_a_full_refund_if_they_cancel_up_to_30_days_2e743d'),
    terms: [platformText(locale, 'cms_metadata.stay.full_refund_at_least_30_days_before_check_in'), platformText(locale, 'cms_metadata.stay.partial_refund_7_30_days_before_check_in')],
    detail: platformText(locale, 'cms_metadata.stay.guests_who_cancel_7_30_days_before_check_in_get_50_back_after_that_their_trip_is_non_refundable'),
    guest: { summary: platformText(locale, 'cms_metadata.registry.get_a_full_refund_if_you_cancel_up_to_30_days_before_check_in'), detail: platformText(locale, 'cms_metadata.stay.if_you_cancel_7_30_days_before_check_in_you_get_50_back') },
  },
  strict: {
    label: platformText(locale, 'cms_metadata.registry.strict_2e1a4c'), summary: platformText(locale, 'cms_metadata.registry.guests_get_a_50_refund_if_they_cancel_at_least_7_days_378f33'),
    terms: [platformText(locale, 'cms_metadata.stay.50_refund_at_least_7_days_before_check_in'), platformText(locale, 'cms_metadata.stay.no_refund_within_7_days_of_check_in')],
    detail: platformText(locale, 'cms_metadata.stay.guests_who_cancel_at_least_7_days_before_check_in_get_50_back_after_that_their_trip_is_non_refundabl'),
    guest: { summary: platformText(locale, 'cms_metadata.registry.get_a_50_refund_if_you_cancel_at_least_7_days_before_check_in'), detail: platformText(locale, 'cms_metadata.stay.if_you_cancel_at_least_7_days_before_check_in_you_get_50_back') },
  },
} as const satisfies Record<string, { label: string; summary: string; terms: readonly string[]; detail: string; guest: { summary: string; detail: string } }>), { getKey: (locale: string = 'en') => locale })
export type StayCancellationPolicy = keyof ReturnType<typeof stayCancellationPolicies>

/** Airbnb's cancellation policies for stays of 28 nights or more, in Airbnb's words. */
export const stayLongTermCancellationPolicies = memoize((locale: string = 'en') => ({
  firm: {
    label: platformText(locale, 'cms_metadata.registry.firm_long_term_337a45'), summary: platformText(locale, 'cms_metadata.registry.full_refund_up_to_30_days_before_check_in_after_that_the_0cd490'),
    terms: [platformText(locale, 'cms_metadata.stay.full_refund_up_to_30_days_before_check_in'), platformText(locale, 'cms_metadata.stay.after_that_the_first_30_days_of_the_stay_are_non_refundable')],
  },
  strict: {
    label: platformText(locale, 'cms_metadata.registry.strict_long_term_58616e'), summary: platformText(locale, 'cms_metadata.registry.full_refund_if_cancelled_within_48_hours_of_booking_and_at_least_0e5f1d'),
    terms: [platformText(locale, 'cms_metadata.stay.full_refund_if_canceled_within_48_hours_of_booking_and_at_least_28_days_before_check_in'), platformText(locale, 'cms_metadata.stay.after_that_the_first_30_days_of_the_stay_are_non_refundable')],
  },
} as const satisfies Record<string, { label: string; summary: string; terms: readonly string[] }>), { getKey: (locale: string = 'en') => locale })
export type StayLongTermCancellationPolicy = keyof ReturnType<typeof stayLongTermCancellationPolicies>

/** The additional rate a host can offer for stays under 28 nights. */
export const stayAdditionalCancellationOptions = memoize((locale: string = 'en') => ({
  none: { label: platformText(locale, 'cms.none'), description: platformText(locale, 'cms.don_t_offer_an_additional_policy_option') },
  non_refundable: { label: platformText(locale, 'cms.non_refundable'), description: [platformText(locale, 'cms.non_refundable_rate_discount'), platformText(locale, 'cms.non_refundable_rate_terms')].join(' ') },
} as const), { getKey: (locale: string = 'en') => locale })

/** The terms a guest books under when they choose the non-refundable rate. */
export const stayNonRefundableTerms = memoize((locale: string = 'en') => ({
  label: platformText(locale, 'cms.non_refundable'), summary: platformText(locale, 'cms.non_refundable_rate_terms'),
  terms: [platformText(locale, 'cms.non_refundable_rate_terms')],
  guest: { summary: platformText(locale, 'cms.non_refundable_rate_terms_for_you') },
}), { getKey: (locale: string = 'en') => locale })

/**
 * What Airbnb gives a new listing until the host chooses: Flexible and Firm
 * Long Term (an untouched draft in Airbnb's listing editor, read 2026-10-29).
 * A home always has both policies; a new one starts on these.
 */
export const NEW_HOME_CANCELLATION_POLICIES = { cancellation_policy: 'flexible', long_term_cancellation_policy: 'firm' } as const satisfies {
  cancellation_policy: StayCancellationPolicy
  long_term_cancellation_policy: StayLongTermCancellationPolicy
}

/**
 * Each policy's code in Airbnb's `booking_settings.cancellation_policy_settings`,
 * as Channex reads and writes it (`cancellation_policy_category`,
 * `lts_cancellation_policy_id`). Airbnb offers no Strict to set or read.
 */
export const AIRBNB_CANCELLATION_CATEGORIES = {
  flexible: 'flexible', moderate: 'moderate', limited: 'firm_14', firm: 'better_strict_with_grace_period',
} as const satisfies Partial<Record<StayCancellationPolicy, string>>
export const AIRBNB_LONG_TERM_CANCELLATION_IDS = {
  firm: 'CANCEL_LONG_TERM_FAIR', strict: 'CANCEL_LONG_TERM_WITH_GRACE_PERIOD',
} as const satisfies Record<StayLongTermCancellationPolicy, string>

/** How guests get in (Airbnb's check-in method cards), with the SF Symbol the app shows. */
export const stayCheckInMethods = memoize((locale: string = 'en') => ({
  smart_lock: { label: platformText(locale, 'cms_metadata.registry.smart_lock_34b32e'), description: platformText(locale, 'cms_metadata.registry.guests_unlock_the_door_with_an_app_or_a_code_822164'), icon: 'i-lucide-smartphone', symbol: 'lock.iphone' },
  keypad: { label: platformText(locale, 'cms_metadata.registry.keypad_d8bd27'), description: platformText(locale, 'cms_metadata.registry.guests_enter_a_code_on_a_keypad_645fc5'), icon: 'i-lucide-grid-3x3', symbol: 'circle.grid.3x3' },
  lockbox: { label: platformText(locale, 'cms_metadata.registry.lockbox_d4e3a6'), description: platformText(locale, 'cms_metadata.registry.guests_collect_a_key_from_a_lockbox_6c4c4d'), icon: 'i-lucide-vault', symbol: 'lock.square' },
  building_staff: { label: platformText(locale, 'cms_metadata.registry.building_staff_a554b9'), description: platformText(locale, 'cms_metadata.registry.a_member_of_the_building_staff_lets_guests_in_bc497b'), icon: 'i-lucide-concierge-bell', symbol: 'person.badge.key' },
  in_person: { label: platformText(locale, 'cms_metadata.registry.in_person_greeting_eab516'), description: platformText(locale, 'cms_metadata.registry.you_or_your_co_host_greet_guests_and_let_them_in_55c776'), icon: 'i-lucide-hand', symbol: 'hand.wave' },
  other: { label: platformText(locale, 'cms.other'), description: platformText(locale, 'cms_metadata.registry.describe_another_way_guests_can_get_inside_6b9040'), icon: 'i-lucide-key-round', symbol: 'key' },
} as const satisfies Record<string, { label: string; description: string; icon: string; symbol: string }>), { getKey: (locale: string = 'en') => locale })
export type StayCheckInMethod = keyof ReturnType<typeof stayCheckInMethods>

/** What guests are asked to do before they leave (Airbnb's checkout instructions), with the SF Symbol the app shows. */
export const stayCheckoutTasks = memoize((locale: string = 'en') => ({
  gather_towels: { label: platformText(locale, 'cms_metadata.registry.gather_used_towels_251e17'), icon: 'i-blawby-towels', symbol: 'basket' },
  throw_trash: { label: platformText(locale, 'cms_metadata.registry.throw_trash_away_75cfad'), icon: 'i-lucide-trash-2', symbol: 'trash' },
  turn_off: { label: platformText(locale, 'cms_metadata.registry.turn_things_off_939a2a'), icon: 'i-lucide-power', symbol: 'power' },
  lock_up: { label: platformText(locale, 'cms_metadata.registry.lock_up_c6b424'), icon: 'i-lucide-lock-keyhole', symbol: 'lock' },
  return_keys: { label: platformText(locale, 'cms_metadata.registry.return_keys_1c2827'), icon: 'i-lucide-key-round', symbol: 'key' },
  additional: { label: platformText(locale, 'cms_metadata.registry.additional_requests_e698d3'), icon: 'i-lucide-message-square-text', symbol: 'text.bubble' },
} as const satisfies Record<string, { label: string; icon: string; symbol: string }>), { getKey: (locale: string = 'en') => locale })
export type StayCheckoutTask = keyof ReturnType<typeof stayCheckoutTasks>

/** Every amenity Airbnb's editor offers, by Airbnb's code, with web and native glyphs for the same meaning. */
export const stayAmenities = memoize((locale: string = 'en') => ({
  ac: { icon: 'i-lucide-snowflake', label: platformText(locale, 'cms_metadata.registry.air_conditioning_312860'), description: platformText(locale, 'cms_metadata.registry.a_system_for_cooling_the_indoor_space_783807'), symbol: 'snowflake' },
  dryer: { icon: 'i-blawby-dryer', label: platformText(locale, 'cms_metadata.registry.dryer_0a5e40'), description: platformText(locale, 'cms_metadata.registry.a_machine_for_drying_laundry_c05fc6'), symbol: 'dryer' },
  essentials: { icon: 'i-lucide-towel-rack', label: platformText(locale, 'cms_metadata.registry.essentials_98d94f'), description: platformText(locale, 'cms_metadata.registry.basic_supplies_such_as_towels_bed_linens_soap_and_toilet_paper_ae577f'), symbol: 'shippingbox' },
  heating: { icon: 'i-lucide-heater', label: platformText(locale, 'cms_metadata.registry.heating_fd1f32'), description: platformText(locale, 'cms_metadata.registry.a_system_for_warming_the_indoor_space_c6319a'), symbol: 'heater.vertical' },
  hot_water: { icon: 'i-lucide-thermometer-sun', label: platformText(locale, 'cms_metadata.registry.hot_water_653689'), description: platformText(locale, 'cms_metadata.registry.hot_water_for_washing_and_bathing_19ed6a'), symbol: 'drop.degreesign' },
  kitchen: { icon: 'i-lucide-cooking-pot', label: platformText(locale, 'cms_metadata.registry.kitchen_d98e82'), description: platformText(locale, 'cms_metadata.registry.a_space_for_preparing_and_cooking_meals_0963fb'), symbol: 'fork.knife' },
  tv: { icon: 'i-lucide-tv', label: platformText(locale, 'cms_metadata.registry.tv_ca62d5'), description: platformText(locale, 'cms_metadata.registry.a_television_for_guests_to_watch_d493c1'), symbol: 'tv' },
  washer: { icon: 'i-lucide-washing-machine', label: platformText(locale, 'cms_metadata.registry.washer_feb6a9'), description: platformText(locale, 'cms_metadata.registry.a_machine_for_washing_laundry_54fa87'), symbol: 'washer' },
  wireless_internet: { icon: 'i-lucide-wifi', label: platformText(locale, 'cms_metadata.registry.wifi_24188c'), description: platformText(locale, 'cms_metadata.registry.a_wireless_internet_connection_03ea4c'), symbol: 'wifi' },
  bathtub: { icon: 'i-lucide-bath', label: platformText(locale, 'cms_metadata.registry.bathtub_618b61'), description: platformText(locale, 'cms_metadata.registry.a_tub_for_bathing_d49e7f'), symbol: 'bathtub' },
  bidet: { icon: 'i-lucide-toilet', label: platformText(locale, 'cms_metadata.registry.bidet_056cbd'), description: platformText(locale, 'cms_metadata.registry.a_fixture_for_washing_after_using_the_toilet_a78225'), symbol: 'toilet' },
  body_soap: { icon: 'i-lucide-soap-dispenser-droplet', label: platformText(locale, 'cms_metadata.registry.body_soap_472409'), description: platformText(locale, 'cms_metadata.registry.soap_for_washing_the_body_dfb73a'), symbol: 'bubbles.and.sparkles' },
  cleaning_products: { icon: 'i-lucide-spray-can', label: platformText(locale, 'cms_metadata.registry.cleaning_products_8237d1'), description: platformText(locale, 'cms_metadata.registry.supplies_for_cleaning_the_space_4c1c05'), symbol: 'hands.and.sparkles' },
  conditioner: { icon: 'i-lucide-soap-dispenser-droplet', label: platformText(locale, 'cms_metadata.registry.conditioner_cbd249'), description: platformText(locale, 'cms_metadata.registry.hair_conditioner_for_guests_to_use_467099'), symbol: 'drop.halffull' },
  hair_dryer: { icon: 'i-blawby-hair-dryer', label: platformText(locale, 'cms_metadata.registry.hair_dryer_fd2011'), symbol: 'wind' },
  alfresco_shower: { icon: 'i-lucide-shower-head', label: platformText(locale, 'cms_metadata.registry.outdoor_shower_6f70cf'), description: platformText(locale, 'cms_metadata.registry.a_shower_located_outdoors_30b601'), symbol: 'shower' },
  shampoo: { icon: 'i-lucide-soap-dispenser-droplet', label: platformText(locale, 'cms_metadata.registry.shampoo_d2d7a8'), symbol: 'drop' },
  shower_gel: { icon: 'i-lucide-bubbles', label: platformText(locale, 'cms_metadata.registry.shower_gel_ff72b0'), description: platformText(locale, 'cms_metadata.registry.body_wash_for_use_in_the_shower_d07e05'), symbol: 'drop.circle' },
  bed_linens: { icon: 'i-lucide-bed-double', label: platformText(locale, 'cms_metadata.registry.bed_linens_0ba267'), description: platformText(locale, 'cms_metadata.registry.sheets_and_other_linen_for_the_beds_f2d162'), symbol: 'bed.double' },
  wardrobe_or_closet: { icon: 'i-lucide-shelving-unit', label: platformText(locale, 'cms_metadata.registry.clothing_storage_0debf7'), description: platformText(locale, 'cms_metadata.registry.a_place_to_store_clothing_8b82e6'), symbol: 'cabinet' },
  clothes_drying_rack: { icon: 'i-lucide-shirt', label: platformText(locale, 'cms_metadata.registry.drying_rack_for_clothing_29475c'), description: platformText(locale, 'cms_metadata.registry.a_rack_for_air_drying_laundry_c758b3'), symbol: 'tshirt' },
  extra_pillows_and_blankets: { icon: 'i-lucide-bed-double', label: platformText(locale, 'cms_metadata.registry.extra_pillows_and_blankets_3f6d09'), description: platformText(locale, 'cms_metadata.registry.additional_pillows_and_blankets_96773f'), symbol: 'bed.double.circle' },
  hangers: { icon: 'i-blawby-hanger', label: platformText(locale, 'cms_metadata.registry.hangers_b21f14'), symbol: 'hanger' },
  iron: { icon: 'i-blawby-iron', label: platformText(locale, 'cms_metadata.registry.iron_bd223c'), symbol: 'flame' },
  mosquito_net: { icon: 'i-lucide-bug-off', label: platformText(locale, 'cms_metadata.registry.mosquito_net_91af4d'), description: platformText(locale, 'cms_metadata.registry.netting_to_keep_mosquitoes_away_while_sleeping_04e630'), symbol: 'ant' },
  room_darkening_shades: { icon: 'i-lucide-blinds', label: platformText(locale, 'cms_metadata.registry.room_darkening_shades_8e1e82'), description: platformText(locale, 'cms_metadata.registry.window_coverings_that_reduce_incoming_light_919d75'), symbol: 'blinds.horizontal.closed' },
  safe: { icon: 'i-lucide-vault', label: platformText(locale, 'cms_metadata.registry.safe_4f9f0d'), description: platformText(locale, 'cms_metadata.registry.a_secure_compartment_for_valuables_f0219b'), symbol: 'lock.square.stack' },
  arcade_machine: { icon: 'i-lucide-joystick', label: platformText(locale, 'cms_metadata.registry.arcade_games_8a2bc3'), description: platformText(locale, 'cms_metadata.registry.arcade_games_for_guests_to_play_4d7e7b'), symbol: 'arcade.stick' },
  batting_cage: { icon: 'i-lucide-fence', label: platformText(locale, 'cms_metadata.registry.batting_cage_6a5d47'), description: platformText(locale, 'cms_metadata.registry.an_enclosed_area_for_practicing_batting_0545de'), symbol: 'figure.baseball' },
  books: { icon: 'i-lucide-book-open', label: platformText(locale, 'cms_metadata.registry.books_and_reading_material_a0f636'), description: platformText(locale, 'cms_metadata.registry.books_and_other_material_for_reading_82d878'), symbol: 'books.vertical' },
  bowling_alley: { icon: 'i-blawby-bowling', label: platformText(locale, 'stay.photo_room_types.bowling_alley'), description: platformText(locale, 'cms_metadata.registry.a_lane_for_playing_bowling_35d577'), symbol: 'figure.bowling' },
  climbing_wall: { icon: 'i-lucide-mountain', label: platformText(locale, 'cms_metadata.registry.climbing_wall_33728d'), description: platformText(locale, 'cms_metadata.registry.a_wall_equipped_for_climbing_21f1d0'), symbol: 'figure.climbing' },
  ethernet_connection: { icon: 'i-lucide-ethernet-port', label: platformText(locale, 'cms_metadata.registry.ethernet_connection_2766ff'), description: platformText(locale, 'cms_metadata.registry.a_wired_internet_connection_ddc08e'), symbol: 'cable.connector' },
  exercise_equipment: { icon: 'i-lucide-dumbbell', label: platformText(locale, 'cms_metadata.registry.exercise_equipment_9d1db4'), description: platformText(locale, 'cms_metadata.registry.equipment_for_exercising_f9e89f'), symbol: 'dumbbell' },
  game_console: { icon: 'i-lucide-gamepad-2', label: platformText(locale, 'cms_metadata.registry.game_console_a0c764'), description: platformText(locale, 'cms_metadata.registry.a_video_game_console_ec04b6'), symbol: 'gamecontroller' },
  laser_tag: { icon: 'i-lucide-target', label: platformText(locale, 'cms_metadata.registry.laser_tag_2c48dc'), description: platformText(locale, 'cms_metadata.registry.equipment_or_a_space_for_playing_laser_tag_6994ff'), symbol: 'scope' },
  life_size_games: { icon: 'i-lucide-dices', label: platformText(locale, 'cms_metadata.registry.life_size_games_ea6c20'), description: platformText(locale, 'cms_metadata.registry.large_games_for_guests_to_play_603268'), symbol: 'checkerboard.rectangle' },
  mini_golf: { icon: 'i-lucide-flag-triangle-right', label: platformText(locale, 'cms_metadata.registry.mini_golf_37f158'), description: platformText(locale, 'cms_metadata.registry.a_course_for_playing_miniature_golf_ae2f31'), symbol: 'figure.golf' },
  home_theater: { icon: 'i-lucide-projector', label: platformText(locale, 'stay.photo_room_types.movie_theater'), description: platformText(locale, 'cms_metadata.registry.a_space_set_up_for_watching_movies_a4c7ab'), symbol: 'film' },
  piano: { icon: 'i-lucide-piano', label: platformText(locale, 'cms_metadata.registry.piano_fa2bd1'), description: platformText(locale, 'cms_metadata.registry.a_piano_for_guests_to_play_82e7d2'), symbol: 'pianokeys' },
  ping_pong_table: { icon: 'i-blawby-table-tennis', label: platformText(locale, 'cms_metadata.registry.ping_pong_table_9e3462'), description: platformText(locale, 'cms_metadata.registry.a_table_for_playing_table_tennis_998e30'), symbol: 'figure.table.tennis' },
  pool_table: { icon: 'i-blawby-pool-table', label: platformText(locale, 'cms_metadata.registry.pool_table_c7b24b'), description: platformText(locale, 'cms_metadata.registry.a_table_for_playing_pool_4c4a7c'), symbol: 'circle.grid.cross' },
  record_player: { icon: 'i-lucide-turntable', label: platformText(locale, 'cms_metadata.registry.record_player_894357'), description: platformText(locale, 'cms_metadata.registry.a_player_for_vinyl_records_71bbaa'), symbol: 'opticaldisc' },
  skate_ramp: { icon: 'i-blawby-skate-ramp', label: platformText(locale, 'cms_metadata.registry.skate_ramp_de3dc0'), description: platformText(locale, 'cms_metadata.registry.a_ramp_for_skateboarding_f73914'), symbol: 'figure.skateboarding' },
  sound_system: { icon: 'i-lucide-speaker', label: platformText(locale, 'cms_metadata.registry.sound_system_4fd65a'), description: platformText(locale, 'cms_metadata.registry.audio_equipment_for_listening_to_music_7c5714'), symbol: 'hifispeaker' },
  theme_room: { icon: 'i-lucide-drama', label: platformText(locale, 'stay.photo_room_types.theme_room'), description: platformText(locale, 'cms_metadata.registry.a_room_designed_around_a_particular_theme_099513'), symbol: 'theatermasks' },
  baby_bath: { icon: 'i-lucide-bath', label: platformText(locale, 'cms_metadata.registry.baby_bath_f8ea97'), description: platformText(locale, 'cms_metadata.registry.a_small_tub_for_bathing_babies_a77ca2'), symbol: 'bathtub.fill' },
  baby_monitor: { icon: 'i-lucide-video', label: platformText(locale, 'cms_metadata.registry.baby_monitor_d3d7af'), description: platformText(locale, 'cms_metadata.registry.a_device_for_monitoring_a_baby_from_another_room_60bf87'), symbol: 'video.circle' },
  childrens_bike: { icon: 'i-lucide-bike', label: platformText(locale, 'cms_metadata.registry.children_s_bikes_be0b00'), description: platformText(locale, 'cms_metadata.registry.bicycles_sized_for_children_70155a'), symbol: 'bicycle' },
  playroom: { icon: 'i-lucide-toy-brick', label: platformText(locale, 'cms_metadata.registry.children_s_playroom_a09b7f'), description: platformText(locale, 'cms_metadata.registry.a_room_for_children_to_play_in_a69a24'), symbol: 'teddybear' },
  stair_gates: { icon: 'i-lucide-fence', label: platformText(locale, 'cms_metadata.registry.baby_safety_gates_822039'), description: platformText(locale, 'cms_metadata.registry.gates_that_restrict_access_to_stairs_1fa346'), symbol: 'square.split.2x1' },
  babysitter_recommendations: { icon: 'i-lucide-users', label: platformText(locale, 'cms_metadata.registry.babysitter_recommendations_fdc3a0'), description: platformText(locale, 'cms_metadata.registry.information_about_babysitters_in_the_area_90c1ab'), symbol: 'person.2' },
  board_games: { icon: 'i-lucide-dices', label: platformText(locale, 'cms_metadata.registry.board_games_ba991e'), description: platformText(locale, 'cms_metadata.registry.tabletop_games_for_guests_to_play_ab658a'), symbol: 'die.face.5' },
  changing_table: { icon: 'i-lucide-baby', label: platformText(locale, 'cms_metadata.registry.changing_table_cdaec8'), description: platformText(locale, 'cms_metadata.registry.a_surface_for_changing_a_baby_s_diapers_51dd4f'), symbol: 'table.furniture' },
  childrens_books_and_toys: { icon: 'i-lucide-book-open', label: platformText(locale, 'cms_metadata.registry.children_s_books_and_toys_3579c0'), description: platformText(locale, 'cms_metadata.registry.reading_material_and_toys_for_children_3a38d3'), symbol: 'book.closed' },
  childrens_dinnerware: { icon: 'i-lucide-utensils', label: platformText(locale, 'cms_metadata.registry.children_s_dinnerware_4e6a40'), description: platformText(locale, 'cms_metadata.registry.plates_cups_or_utensils_intended_for_children_8bc9f6'), symbol: 'fork.knife.circle' },
  crib: { icon: 'i-blawby-crib', label: platformText(locale, 'cms_metadata.registry.crib_5b049e'), description: platformText(locale, 'cms_metadata.registry.a_bed_designed_for_an_infant_4b4d6d'), symbol: 'bed.double.circle.fill' },
  fireplace_guards: { icon: 'i-lucide-fence', label: platformText(locale, 'cms_metadata.registry.fireplace_guards_2e5123'), description: platformText(locale, 'cms_metadata.registry.a_barrier_around_the_fireplace_df584e'), symbol: 'fireplace.fill' },
  high_chair: { icon: 'i-blawby-high-chair', label: platformText(locale, 'cms_metadata.registry.high_chair_72e2ea'), description: platformText(locale, 'cms_metadata.registry.a_raised_chair_for_feeding_a_young_child_f21782'), symbol: 'chair' },
  playground: { icon: 'i-blawby-playground', label: platformText(locale, 'cms_metadata.registry.outdoor_playground_10c718'), description: platformText(locale, 'cms_metadata.registry.an_outdoor_space_with_play_equipment_a57e2e'), symbol: 'figure.play' },
  outlet_covers: { icon: 'i-lucide-plug', label: platformText(locale, 'cms_metadata.registry.outlet_covers_11ea5f'), description: platformText(locale, 'cms_metadata.registry.covers_that_restrict_access_to_electrical_outlets_1b2a0f'), symbol: 'poweroutlet.type.b' },
  pack_n_play_travel_crib: { icon: 'i-blawby-crib', label: platformText(locale, 'cms_metadata.registry.pack_n_play_travel_crib_c9fc71'), description: platformText(locale, 'cms_metadata.registry.a_portable_crib_for_infants_d5fbae'), symbol: 'square.on.square' },
  table_corner_guards: { icon: 'i-lucide-square-round-corner', label: platformText(locale, 'cms_metadata.registry.table_corner_guards_06ea87'), description: platformText(locale, 'cms_metadata.registry.protective_covers_for_table_corners_e1567d'), symbol: 'square.dashed' },
  window_guards: { icon: 'i-lucide-panels-top-left', label: platformText(locale, 'cms_metadata.registry.window_guards_c72cb8'), description: platformText(locale, 'cms_metadata.registry.barriers_that_restrict_access_through_windows_350ee5'), symbol: 'window.vertical.closed' },
  ceiling_fan: { icon: 'i-blawby-ceiling-fan', label: platformText(locale, 'cms_metadata.registry.ceiling_fan_e9b2bb'), description: platformText(locale, 'cms_metadata.registry.a_fan_mounted_to_the_ceiling_f2c881'), symbol: 'fan.ceiling' },
  fireplace: { icon: 'i-lucide-flame-kindling', label: platformText(locale, 'cms_metadata.registry.indoor_fireplace_982bc8'), description: platformText(locale, 'cms_metadata.registry.a_fireplace_inside_the_home_2bb2ee'), symbol: 'fireplace' },
  portable_fans: { icon: 'i-lucide-fan', label: platformText(locale, 'cms_metadata.registry.portable_fans_4187f1'), description: platformText(locale, 'cms_metadata.registry.fans_that_can_be_moved_between_rooms_a1bc0c'), symbol: 'fan' },
  carbon_monoxide_detector: { icon: 'i-lucide-alarm-smoke', label: platformText(locale, 'cms_metadata.registry.carbon_monoxide_alarm_3065cd'), description: platformText(locale, 'cms_metadata.registry.a_device_that_alerts_occupants_to_carbon_monoxide_ee47f3'), symbol: 'sensor' },
  fire_extinguisher: { icon: 'i-lucide-fire-extinguisher', label: platformText(locale, 'cms_metadata.registry.fire_extinguisher_7125e8'), symbol: 'flame.circle' },
  first_aid_kit: { icon: 'i-lucide-briefcase-medical', label: platformText(locale, 'cms_metadata.registry.first_aid_kit_f2efa6'), symbol: 'cross.case' },
  smoke_detector: { icon: 'i-lucide-alarm-smoke', label: platformText(locale, 'cms_metadata.registry.smoke_alarm_0f119d'), description: platformText(locale, 'cms_metadata.registry.a_device_that_alerts_occupants_to_smoke_d112a3'), symbol: 'smoke' },
  laptop_friendly_workspace: { icon: 'i-lucide-lamp-desk', label: platformText(locale, 'cms_metadata.registry.dedicated_workspace_91bee1'), description: platformText(locale, 'cms_metadata.registry.a_space_set_aside_for_working_d0bb5e'), symbol: 'desktopcomputer' },
  pocket_wifi: { icon: 'i-lucide-router', label: platformText(locale, 'cms_metadata.registry.pocket_wifi_6d095b'), description: platformText(locale, 'cms_metadata.registry.a_portable_device_that_provides_a_wifi_connection_ee9e29'), symbol: 'antenna.radiowaves.left.and.right' },
  baking_sheet: { icon: 'i-lucide-rectangle-horizontal', label: platformText(locale, 'cms_metadata.registry.baking_sheet_77f772'), description: platformText(locale, 'cms_metadata.registry.a_tray_for_baking_food_in_the_oven_fa1765'), symbol: 'square.grid.3x3' },
  barbeque_utensils: { icon: 'i-lucide-utensils', label: platformText(locale, 'cms_metadata.registry.barbecue_utensils_402d49'), description: platformText(locale, 'cms_metadata.registry.tools_for_cooking_on_a_barbecue_878927'), symbol: 'fork.knife' },
  bread_maker: { icon: 'i-lucide-croissant', label: platformText(locale, 'cms_metadata.registry.bread_maker_dd2f90'), description: platformText(locale, 'cms_metadata.registry.an_appliance_for_making_bread_34c206'), symbol: 'birthday.cake' },
  blender: { icon: 'i-lucide-cup-soda', label: platformText(locale, 'cms_metadata.registry.blender_f333db'), description: platformText(locale, 'cms_metadata.registry.an_appliance_for_blending_food_and_drinks_c4aa21'), symbol: 'cup.and.heat.waves' },
  coffee: { icon: 'i-lucide-coffee', label: platformText(locale, 'cms_metadata.registry.coffee_b0e1f0'), description: platformText(locale, 'cms_metadata.registry.coffee_for_guests_to_prepare_2819b1'), symbol: 'cup.and.saucer.fill' },
  coffee_maker: { icon: 'i-lucide-coffee', label: platformText(locale, 'cms_metadata.registry.coffee_maker_3e2b8d'), description: platformText(locale, 'cms_metadata.registry.equipment_for_brewing_coffee_95526b'), symbol: 'cup.and.saucer' },
  cooking_basics: { icon: 'i-lucide-cooking-pot', label: platformText(locale, 'cms_metadata.registry.cooking_basics_b7b41a'), description: platformText(locale, 'cms_metadata.registry.basic_equipment_and_supplies_for_cooking_4ae336'), symbol: 'frying.pan' },
  dining_table: { icon: 'i-blawby-dining-table', label: platformText(locale, 'cms_metadata.registry.dining_table_ca1a2d'), description: platformText(locale, 'cms_metadata.registry.a_table_for_eating_meals_25192e'), symbol: 'table.furniture.fill' },
  dishes_and_silverware: { icon: 'i-lucide-utensils', label: platformText(locale, 'cms_metadata.registry.dishes_and_silverware_98a0c2'), description: platformText(locale, 'cms_metadata.registry.plates_bowls_glasses_and_eating_utensils_423eb9'), symbol: 'fork.knife.circle.fill' },
  dishwasher: { icon: 'i-blawby-dishwasher', label: platformText(locale, 'cms_metadata.registry.dishwasher_db60f9'), description: platformText(locale, 'cms_metadata.registry.a_machine_for_washing_dishes_dcf3b9'), symbol: 'dishwasher' },
  freezer: { icon: 'i-lucide-snowflake', label: platformText(locale, 'cms_metadata.registry.freezer_828548'), description: platformText(locale, 'cms_metadata.registry.an_appliance_or_compartment_for_keeping_food_frozen_831a2b'), symbol: 'snowflake.circle' },
  hot_water_kettle: { icon: 'i-lucide-coffee', label: platformText(locale, 'cms_metadata.registry.hot_water_kettle_3366c4'), description: platformText(locale, 'cms_metadata.registry.an_appliance_for_boiling_water_068e48'), symbol: 'mug' },
  kitchenette: { icon: 'i-lucide-cooking-pot', label: platformText(locale, 'stay.photo_room_types.kitchenette'), description: platformText(locale, 'cms_metadata.registry.a_compact_space_for_preparing_meals_e86aeb'), symbol: 'stove.fill' },
  microwave: { icon: 'i-lucide-microwave', label: platformText(locale, 'cms_metadata.registry.microwave_43f466'), description: platformText(locale, 'cms_metadata.registry.an_appliance_for_heating_food_with_microwaves_863128'), symbol: 'microwave' },
  mini_fridge: { icon: 'i-lucide-refrigerator', label: platformText(locale, 'cms_metadata.registry.mini_fridge_0c594e'), description: platformText(locale, 'cms_metadata.registry.a_compact_refrigerator_3c83f1'), symbol: 'refrigerator.fill' },
  oven: { icon: 'i-blawby-oven', label: platformText(locale, 'cms_metadata.registry.oven_47e7bd'), description: platformText(locale, 'cms_metadata.registry.an_appliance_for_baking_and_roasting_food_016e8d'), symbol: 'oven' },
  refrigerator: { icon: 'i-lucide-refrigerator', label: platformText(locale, 'cms_metadata.registry.refrigerator_6e5f45'), description: platformText(locale, 'cms_metadata.registry.an_appliance_for_keeping_food_and_drinks_cold_924c6b'), symbol: 'refrigerator' },
  rice_maker: { icon: 'i-lucide-cooking-pot', label: platformText(locale, 'cms_metadata.registry.rice_maker_9c609b'), description: platformText(locale, 'cms_metadata.registry.an_appliance_for_cooking_rice_062baf'), symbol: 'takeoutbag.and.cup.and.straw' },
  stove: { icon: 'i-lucide-cooking-pot', label: platformText(locale, 'cms_metadata.registry.stove_a9b5a4'), description: platformText(locale, 'cms_metadata.registry.a_cooktop_for_preparing_meals_753bbd'), symbol: 'stove' },
  toaster: { icon: 'i-blawby-toaster', label: platformText(locale, 'cms_metadata.registry.toaster_8a56e5'), description: platformText(locale, 'cms_metadata.registry.an_appliance_for_toasting_bread_6b79c9'), symbol: 'rectangle.split.2x1' },
  trash_compacter: { icon: 'i-lucide-trash-2', label: platformText(locale, 'cms_metadata.registry.trash_compactor_6d320d'), description: platformText(locale, 'cms_metadata.registry.an_appliance_for_compressing_household_waste_f26dac'), symbol: 'trash' },
  wine_glasses: { icon: 'i-lucide-wine', label: platformText(locale, 'cms_metadata.registry.wine_glasses_fb9b5e'), description: platformText(locale, 'cms_metadata.registry.glasses_intended_for_serving_wine_7adfcf'), symbol: 'wineglass' },
  beach_access: { icon: 'i-lucide-tree-palm', label: platformText(locale, 'cms_metadata.registry.beach_access_33b2f5'), description: platformText(locale, 'cms_metadata.registry.access_to_a_beach_from_the_property_7b5e15'), symbol: 'beach.umbrella' },
  lake_access: { icon: 'i-lucide-waves', label: platformText(locale, 'cms_metadata.registry.lake_access_ca0a2c'), description: platformText(locale, 'cms_metadata.registry.access_to_a_lake_from_the_property_e2c47a'), symbol: 'water.waves' },
  laundromat_nearby: { icon: 'i-lucide-washing-machine', label: platformText(locale, 'cms_metadata.registry.laundromat_nearby_bafd20'), description: platformText(locale, 'cms_metadata.registry.a_laundromat_near_the_property_0296e9'), symbol: 'washer.fill' },
  private_entrance: { icon: 'i-lucide-door-open', label: platformText(locale, 'cms_metadata.registry.private_entrance_f976bd'), description: platformText(locale, 'cms_metadata.registry.an_entrance_for_the_space_that_guests_are_booking_8452df'), symbol: 'door.left.hand.open' },
  resort_access: { icon: 'i-lucide-hotel', label: platformText(locale, 'cms_metadata.registry.resort_access_f405ec'), description: platformText(locale, 'cms_metadata.registry.access_to_resort_facilities_b304ed'), symbol: 'building.2' },
  ski_in_ski_out: { icon: 'i-lucide-mountain-snow', label: platformText(locale, 'cms_metadata.registry.ski_in_ski_out_837811'), description: platformText(locale, 'cms_metadata.registry.access_between_the_property_and_ski_terrain_1667cb'), symbol: 'figure.skiing.downhill' },
  waterfront: { icon: 'i-lucide-waves', label: platformText(locale, 'cms_metadata.registry.waterfront_e0a09f'), description: platformText(locale, 'cms_metadata.registry.a_property_located_alongside_a_body_of_water_e29e99'), symbol: 'water.waves.and.arrow.trianglehead.up' },
  garden_or_backyard: { icon: 'i-lucide-trees', label: platformText(locale, 'stay.photo_room_types.backyard'), description: platformText(locale, 'cms_metadata.registry.an_outdoor_garden_or_backyard_fb2c3f'), symbol: 'tree' },
  bbq_area: { icon: 'i-blawby-barbecue', label: platformText(locale, 'cms_metadata.registry.bbq_grill_2c7825'), description: platformText(locale, 'cms_metadata.registry.a_grill_for_cooking_outdoors_e70644'), symbol: 'flame.fill' },
  beach_essentials: { icon: 'i-lucide-umbrella', label: platformText(locale, 'cms_metadata.registry.beach_essentials_ba1775'), description: platformText(locale, 'cms_metadata.registry.supplies_for_a_visit_to_the_beach_7a5d78'), symbol: 'sun.max' },
  bicycle: { icon: 'i-lucide-bike', label: platformText(locale, 'cms_metadata.registry.bikes_43a363'), description: platformText(locale, 'cms_metadata.registry.bicycles_for_guests_to_use_11ad3a'), symbol: 'bicycle' },
  boat_slip: { icon: 'i-lucide-anchor', label: platformText(locale, 'cms_metadata.registry.boat_slip_88af11'), description: platformText(locale, 'cms_metadata.registry.a_place_for_mooring_a_boat_448e62'), symbol: 'ferry' },
  fire_pit: { icon: 'i-lucide-flame-kindling', label: platformText(locale, 'cms_metadata.registry.fire_pit_e6a926'), description: platformText(locale, 'cms_metadata.registry.an_outdoor_area_for_a_contained_fire_0b2bfa'), symbol: 'fireplace.fill' },
  hammock: { icon: 'i-blawby-hammock', label: platformText(locale, 'cms_metadata.registry.hammock_de1ef5'), description: platformText(locale, 'cms_metadata.registry.a_suspended_sling_for_resting_outdoors_62554c'), symbol: 'figure.mind.and.body' },
  kayak: { icon: 'i-lucide-kayak', label: platformText(locale, 'cms_metadata.registry.kayak_2ddffe'), description: platformText(locale, 'cms_metadata.registry.a_kayak_for_guests_to_use_caeaed'), symbol: 'figure.outdoor.rowing' },
  alfresco_dining: { icon: 'i-blawby-dining-table', label: platformText(locale, 'cms_metadata.registry.outdoor_dining_area_3135b0'), description: platformText(locale, 'cms_metadata.registry.a_place_for_eating_meals_outdoors_fec0cd'), symbol: 'table.furniture' },
  outdoor_seating: { icon: 'i-lucide-armchair', label: platformText(locale, 'cms_metadata.registry.outdoor_furniture_51f50c'), description: platformText(locale, 'cms_metadata.registry.furniture_for_sitting_outdoors_146619'), symbol: 'chair.lounge' },
  outdoor_kitchen: { icon: 'i-lucide-cooking-pot', label: platformText(locale, 'cms_metadata.registry.outdoor_kitchen_930760'), description: platformText(locale, 'cms_metadata.registry.a_cooking_space_outdoors_8e9a40'), symbol: 'frying.pan.fill' },
  patio_or_belcony: { icon: 'i-lucide-fence', label: platformText(locale, 'cms_metadata.registry.patio_or_balcony_db6c2e'), description: platformText(locale, 'cms_metadata.registry.a_patio_or_balcony_at_the_property_03cd62'), symbol: 'sun.max.fill' },
  sun_loungers: { icon: 'i-lucide-armchair', label: platformText(locale, 'cms_metadata.registry.sun_loungers_42634a'), description: platformText(locale, 'cms_metadata.registry.reclining_seats_for_relaxing_outdoors_3f85d6'), symbol: 'chair.lounge.fill' },
  free_parking: { icon: 'i-lucide-square-parking', label: platformText(locale, 'cms_metadata.registry.free_parking_on_premises_b0bf4f'), description: platformText(locale, 'cms_metadata.registry.parking_on_the_property_at_no_additional_charge_02877c'), symbol: 'parkingsign' },
  street_parking: { icon: 'i-lucide-car-front', label: platformText(locale, 'cms_metadata.registry.free_street_parking_516f0f'), description: platformText(locale, 'cms_metadata.registry.street_parking_at_no_additional_charge_35f6dd'), symbol: 'parkingsign.square' },
  paid_parking_on_premises: { icon: 'i-lucide-circle-parking', label: platformText(locale, 'cms_metadata.registry.paid_parking_on_premises_b6e635'), description: platformText(locale, 'cms_metadata.registry.parking_on_the_property_for_an_additional_charge_645f0f'), symbol: 'parkingsign.circle' },
  paid_parking: { icon: 'i-lucide-circle-parking', label: platformText(locale, 'cms_metadata.registry.paid_parking_off_premises_7b2610'), description: platformText(locale, 'cms_metadata.registry.parking_away_from_the_property_for_an_additional_charge_7b6bee'), symbol: 'parkingsign.circle.fill' },
  free_parking_off_premises: { icon: 'i-lucide-car', label: platformText(locale, 'cms_metadata.registry.free_parking_off_premises_9d64ce'), description: platformText(locale, 'cms_metadata.registry.parking_away_from_the_property_at_no_additional_charge_468177'), symbol: 'car' },
  elevator: { icon: 'i-blawby-elevator', label: platformText(locale, 'cms_metadata.registry.elevator_77bca2'), description: platformText(locale, 'cms_metadata.registry.a_lift_for_moving_between_floors_25cda5'), symbol: 'arrow.up.arrow.down.square' },
  ev_charger: { icon: 'i-lucide-ev-charger', label: platformText(locale, 'cms_metadata.registry.ev_charger_3905fd'), description: platformText(locale, 'cms_metadata.registry.a_charging_point_for_an_electric_vehicle_616db0'), symbol: 'ev.charger' },
  hockey_rink: { icon: 'i-blawby-hockey-rink', label: platformText(locale, 'cms_metadata.registry.hockey_rink_2002b5'), description: platformText(locale, 'cms_metadata.registry.a_rink_for_playing_hockey_5acdea'), symbol: 'figure.hockey' },
  gym: { icon: 'i-lucide-dumbbell', label: platformText(locale, 'stay.photo_room_types.gym'), description: platformText(locale, 'cms_metadata.registry.a_space_equipped_for_exercise_e2f5b8'), symbol: 'figure.strengthtraining.traditional' },
  jacuzzi: { icon: 'i-lucide-bath', label: platformText(locale, 'stay.photo_room_types.hot_tub'), description: platformText(locale, 'cms_metadata.registry.a_tub_with_heated_water_for_soaking_ea0506'), symbol: 'bathtub.fill' },
  pool: { icon: 'i-lucide-waves-ladder', label: platformText(locale, 'stay.photo_room_types.pool'), description: platformText(locale, 'cms_metadata.registry.a_swimming_pool_7c6854'), symbol: 'figure.pool.swim' },
  private_living_room: { icon: 'i-lucide-sofa', label: platformText(locale, 'cms_metadata.registry.private_living_room_b9f54d'), description: platformText(locale, 'cms_metadata.registry.a_living_room_for_the_guests_booking_this_space_04b596'), symbol: 'sofa' },
  sauna: { icon: 'i-blawby-sauna', label: platformText(locale, 'cms_metadata.registry.sauna_ab971e'), description: platformText(locale, 'cms_metadata.registry.a_heated_room_for_relaxation_450a4e'), symbol: 'heat.waves' },
  single_level_home: { icon: 'i-lucide-house', label: platformText(locale, 'cms_metadata.registry.single_level_home_e6032d'), description: platformText(locale, 'cms_metadata.registry.a_home_with_living_spaces_on_one_level_6a6995'), symbol: 'house' },
  ebike_charger: { icon: 'i-lucide-bike', label: platformText(locale, 'cms_metadata.registry.ebike_charger_92b320'), description: platformText(locale, 'cms_metadata.registry.a_charging_point_for_an_electric_bicycle_83a3e5'), symbol: 'bicycle.circle' },
  solar_power: { icon: 'i-lucide-solar-panel', label: platformText(locale, 'cms_metadata.registry.solar_panels_b634fc'), description: platformText(locale, 'cms_metadata.registry.solar_panels_at_the_property_401a0b'), symbol: 'sun.max.circle' },
  recycling: { icon: 'i-lucide-recycle', label: platformText(locale, 'cms_metadata.registry.recycling_a5d33b'), description: platformText(locale, 'cms_metadata.registry.facilities_for_separating_recyclable_waste_be2f89'), symbol: 'arrow.3.trianglepath' },
  composting: { icon: 'i-lucide-sprout', label: platformText(locale, 'cms_metadata.registry.composting_af0b03'), description: platformText(locale, 'cms_metadata.registry.facilities_for_collecting_compostable_waste_8a1c80'), symbol: 'leaf' },
  doorman: { icon: 'i-lucide-concierge-bell', label: platformText(locale, 'cms_metadata.registry.doorman_aabd9f'), description: platformText(locale, 'cms_metadata.registry.a_person_who_attends_the_building_s_entrance_ea6b2d'), symbol: 'person.badge.key' },
  gated_community: { icon: 'i-lucide-fence', label: platformText(locale, 'cms_metadata.registry.gated_community_f620f0'), description: platformText(locale, 'cms_metadata.registry.a_community_with_a_controlled_entrance_9dba99'), symbol: 'shield.lefthalf.filled' },
  breakfast: { icon: 'i-lucide-coffee', label: platformText(locale, 'cms_metadata.registry.breakfast_913d33'), description: platformText(locale, 'cms_metadata.registry.breakfast_offered_as_part_of_the_stay_52c6df'), symbol: 'cup.and.saucer' },
  cleaning_before_checkout: { icon: 'i-lucide-sparkles', label: platformText(locale, 'cms_metadata.registry.cleaning_available_during_stay_1e767e'), description: platformText(locale, 'cms_metadata.registry.cleaning_services_available_during_the_stay_d0685a'), symbol: 'sparkles' },
  long_term_stays_allowed: { icon: 'i-lucide-calendar-days', label: platformText(locale, 'cms_metadata.registry.long_term_stays_allowed_26e22f'), description: platformText(locale, 'cms_metadata.registry.the_option_to_book_an_extended_stay_8876d2'), symbol: 'calendar' },
  luggage_dropoff_allowed: { icon: 'i-lucide-luggage', label: platformText(locale, 'cms_metadata.registry.luggage_dropoff_allowed_36ab98'), description: platformText(locale, 'cms_metadata.registry.a_place_to_leave_luggage_before_check_in_or_after_checkout_d5fc83'), symbol: 'suitcase' },
  bay_view: { icon: 'i-lucide-waves', label: platformText(locale, 'cms_metadata.registry.bay_view_1435c9'), symbol: 'water.waves' },
  beach_view: { icon: 'i-lucide-waves', label: platformText(locale, 'cms_metadata.registry.beach_view_f78fd4'), symbol: 'water.waves' },
  canal_view: { icon: 'i-lucide-waves', label: platformText(locale, 'cms_metadata.registry.canal_view_83b3bb'), symbol: 'water.waves' },
  city_view: { icon: 'i-lucide-building-2', label: platformText(locale, 'cms_metadata.registry.city_skyline_view_996f56'), symbol: 'building.2' },
  courtyard_view: { icon: 'i-lucide-fence', label: platformText(locale, 'cms_metadata.registry.courtyard_view_ee2fe2'), symbol: 'square' },
  desert_view: { icon: 'i-lucide-sun', label: platformText(locale, 'cms_metadata.registry.desert_view_b84f46'), symbol: 'sun.max' },
  garden_view: { icon: 'i-lucide-flower-2', label: platformText(locale, 'cms_metadata.registry.garden_view_8b46f4'), symbol: 'leaf' },
  golf_view: { icon: 'i-lucide-flag', label: platformText(locale, 'cms_metadata.registry.golf_course_view_adff65'), symbol: 'flag' },
  harbor_view: { icon: 'i-lucide-ship', label: platformText(locale, 'cms_metadata.registry.harbor_view_9ac67e'), symbol: 'ferry' },
  lake_view: { icon: 'i-lucide-waves', label: platformText(locale, 'cms_metadata.registry.lake_view_7d0f9e'), symbol: 'water.waves' },
  marina_view: { icon: 'i-lucide-ship', label: platformText(locale, 'cms_metadata.registry.marina_view_3c51c6'), symbol: 'ferry' },
  mountain_view: { icon: 'i-lucide-mountain', label: platformText(locale, 'cms_metadata.registry.mountain_view_889b0a'), symbol: 'mountain.2' },
  ocean_view: { icon: 'i-lucide-waves', label: platformText(locale, 'cms_metadata.registry.ocean_view_9818e5'), symbol: 'water.waves' },
  park_view: { icon: 'i-lucide-trees', label: platformText(locale, 'cms_metadata.registry.park_view_6c9ddd'), symbol: 'tree' },
  pool_view: { icon: 'i-lucide-waves-ladder', label: platformText(locale, 'cms_metadata.registry.pool_view_f49b3e'), symbol: 'figure.pool.swim' },
  resort_view: { icon: 'i-lucide-building', label: platformText(locale, 'cms_metadata.registry.resort_view_d07e2b'), symbol: 'building.2' },
  river_view: { icon: 'i-lucide-waves', label: platformText(locale, 'cms_metadata.registry.river_view_c91470'), symbol: 'water.waves' },
  sea_view: { icon: 'i-lucide-waves', label: platformText(locale, 'cms_metadata.registry.sea_view_042299'), symbol: 'water.waves' },
  valley_view: { icon: 'i-lucide-mountain', label: platformText(locale, 'cms_metadata.registry.valley_view_df6ee6'), symbol: 'mountain.2' },
  vineyard_view: { icon: 'i-lucide-grape', label: platformText(locale, 'cms_metadata.registry.vineyard_view_d10873'), symbol: 'leaf' },
  landmark_view: { icon: 'i-lucide-landmark', label: platformText(locale, 'cms_metadata.registry.landmark_view_979fd6'), symbol: 'building.columns' },
} as const satisfies Record<string, { icon: string; label: string; description?: string; symbol: string }>), { getKey: (locale: string = 'en') => locale })

export type StayAmenity = keyof ReturnType<typeof stayAmenities>

export const STAY_ALARM_AMENITIES = ['carbon_monoxide_detector', 'smoke_detector'] as const satisfies readonly StayAmenity[]
export const STAY_ALARM_DETAIL_KEYS = { carbon_monoxide_detector: 'carbon_monoxide_detector_details', smoke_detector: 'smoke_detector_details' } as const
export const stayAlarmDetails = memoize((locale: string = 'en') => ({
  carbon_monoxide_detector: { detailsKey: STAY_ALARM_DETAIL_KEYS.carbon_monoxide_detector, name: stayAmenities(locale).carbon_monoxide_detector.label, description: platformText(locale, 'cms_metadata.registry.share_where_each_carbon_monoxide_alarm_is_located_958747') },
  smoke_detector: { detailsKey: STAY_ALARM_DETAIL_KEYS.smoke_detector, name: stayAmenities(locale).smoke_detector.label, description: platformText(locale, 'cms_metadata.registry.share_where_each_smoke_alarm_is_located_2c2e7e') },
} as const), { getKey: (locale: string = 'en') => locale })
/** A missing record is unknown; false is an explicit report of absence. */
export interface StayAmenityAnswer { code: StayAmenity; available: boolean }
export interface StayAmenityAnswerPatch { code: StayAmenity; available: boolean | null }

export function isStayAmenityCodes(value: unknown): value is StayAmenity[] {
  return Array.isArray(value) && value.every(isStayAmenity) && new Set(value).size === value.length
}

function isAmenityAnswers(value: unknown, nullable: boolean): boolean {
  if (!Array.isArray(value)) return false
  const codes = new Set<StayAmenity>()
  return value.every(answer => {
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)
      || Object.keys(answer).some(key => key !== 'code' && key !== 'available')
      || !isStayAmenity(answer.code) || codes.has(answer.code)
      || (typeof answer.available !== 'boolean' && !(nullable && answer.available === null))) return false
    codes.add(answer.code)
    return true
  })
}

export function isStayAmenityAnswers(value: unknown): value is StayAmenityAnswer[] { return isAmenityAnswers(value, false) }
export function isStayAmenityAnswerPatches(value: unknown): value is StayAmenityAnswerPatch[] { return isAmenityAnswers(value, true) }

/** Stored records have one format after the forward data migration. */
export function parseStayAmenityAnswers(value: unknown): StayAmenityAnswer[] {
  if (!isStayAmenityAnswers(value)) throw new TypeError('Stay amenity answers must be unique catalog codes with boolean available values')
  return stayCodes(stayAmenities()).flatMap(code => value.filter(answer => answer.code === code).map(answer => ({ ...answer })))
}

export function stayAmenityAvailability(answers: readonly StayAmenityAnswer[], code: StayAmenity): boolean | null {
  return answers.find(answer => answer.code === code)?.available ?? null
}

/** Positive-list edits affect positive reports; sparse answers explicitly set or clear a fact. */
export function planStayAmenityAnswers(current: readonly StayAmenityAnswer[], patch: { amenities?: unknown; amenity_answers?: unknown }): StayAmenityAnswer[] {
  const answers = new Map(parseStayAmenityAnswers(current).map(answer => [answer.code, answer.available]))
  let positive: StayAmenity[] | undefined
  if (Object.hasOwn(patch, 'amenities')) {
    if (!isStayAmenityCodes(patch.amenities)) throw new TypeError('stay.amenities must list amenity codes from the catalog, each once')
    positive = patch.amenities
    for (const [code, available] of answers) if (available && !positive.includes(code)) answers.delete(code)
    for (const code of positive) answers.set(code, true)
  }
  if (Object.hasOwn(patch, 'amenity_answers')) {
    if (!isStayAmenityAnswerPatches(patch.amenity_answers)) throw new TypeError('stay.amenity_answers must list unique catalog codes with true, false or null answers')
    for (const answer of patch.amenity_answers) {
      if (positive && positive.includes(answer.code) !== (answer.available === true)) throw new TypeError(`stay.amenities contradicts the explicit answer for ${answer.code}`)
      if (answer.available === null) answers.delete(answer.code)
      else answers.set(answer.code, answer.available)
    }
  }
  return stayCodes(stayAmenities()).flatMap(code => answers.has(code) ? [{ code, available: answers.get(code)! }] : [])
}

/** Airbnb's amenity groups in the editor's order; an amenity can sit in several groups. */
export const stayAmenityGroups = memoize((locale: string = 'en') => ({
  basic: { icon: 'i-lucide-house', label: platformText(locale, 'cms_metadata.registry.basics_8fdd2e'), amenities: ['ac', 'dryer', 'essentials', 'heating', 'hot_water', 'kitchen', 'tv', 'washer', 'wireless_internet'] },
  bathroom: { icon: 'i-lucide-bath', label: platformText(locale, 'cms_metadata.registry.bathroom_5834e3'), amenities: ['bathtub', 'bidet', 'body_soap', 'cleaning_products', 'conditioner', 'hair_dryer', 'hot_water', 'alfresco_shower', 'shampoo', 'shower_gel'] },
  bedroom_laundry: { icon: 'i-lucide-bed-double', label: platformText(locale, 'cms_metadata.registry.bedroom_and_laundry_78cac2'), amenities: ['essentials', 'bed_linens', 'wardrobe_or_closet', 'dryer', 'clothes_drying_rack', 'extra_pillows_and_blankets', 'hangers', 'iron', 'mosquito_net', 'room_darkening_shades', 'safe', 'washer'] },
  entertainment: { icon: 'i-lucide-gamepad-2', label: platformText(locale, 'cms_metadata.registry.entertainment_ceaa55'), amenities: ['arcade_machine', 'batting_cage', 'books', 'bowling_alley', 'climbing_wall', 'ethernet_connection', 'exercise_equipment', 'game_console', 'laser_tag', 'life_size_games', 'mini_golf', 'home_theater', 'piano', 'ping_pong_table', 'pool_table', 'record_player', 'skate_ramp', 'sound_system', 'theme_room', 'tv'] },
  family: { icon: 'i-lucide-baby', label: platformText(locale, 'cms_metadata.registry.family_bd2d67'), amenities: ['baby_bath', 'baby_monitor', 'childrens_bike', 'playroom', 'stair_gates', 'babysitter_recommendations', 'board_games', 'changing_table', 'childrens_books_and_toys', 'childrens_dinnerware', 'crib', 'fireplace_guards', 'high_chair', 'playground', 'outlet_covers', 'pack_n_play_travel_crib', 'table_corner_guards', 'window_guards'] },
  heating_cooling: { icon: 'i-lucide-thermometer', label: platformText(locale, 'cms_metadata.registry.heating_and_cooling_9bfd98'), amenities: ['ac', 'ceiling_fan', 'heating', 'fireplace', 'portable_fans'] },
  home_safety: { icon: 'i-lucide-shield-check', label: platformText(locale, 'cms_metadata.registry.home_safety_537d59'), amenities: ['carbon_monoxide_detector', 'fire_extinguisher', 'first_aid_kit', 'smoke_detector'] },
  internet_office: { icon: 'i-lucide-wifi', label: platformText(locale, 'cms_metadata.registry.internet_and_office_04784e'), amenities: ['laptop_friendly_workspace', 'pocket_wifi', 'wireless_internet'] },
  kitchen_dining: { icon: 'i-lucide-cooking-pot', label: platformText(locale, 'cms_metadata.registry.kitchen_and_dining_91b399'), amenities: ['baking_sheet', 'barbeque_utensils', 'bread_maker', 'blender', 'coffee', 'coffee_maker', 'cooking_basics', 'dining_table', 'dishes_and_silverware', 'dishwasher', 'freezer', 'hot_water_kettle', 'kitchen', 'kitchenette', 'microwave', 'mini_fridge', 'oven', 'refrigerator', 'rice_maker', 'stove', 'toaster', 'trash_compacter', 'wine_glasses'] },
  location: { icon: 'i-lucide-map-pin', label: platformText(locale, 'cms.location_features'), amenities: ['beach_access', 'lake_access', 'laundromat_nearby', 'private_entrance', 'resort_access', 'ski_in_ski_out', 'waterfront'] },
  outdoor: { icon: 'i-lucide-trees', label: platformText(locale, 'cms_metadata.registry.outdoor_9aac14'), amenities: ['garden_or_backyard', 'bbq_area', 'beach_essentials', 'bicycle', 'boat_slip', 'fire_pit', 'hammock', 'kayak', 'alfresco_dining', 'outdoor_seating', 'outdoor_kitchen', 'patio_or_belcony', 'sun_loungers'] },
  facilities: { icon: 'i-lucide-square-parking', label: platformText(locale, 'cms_metadata.registry.parking_and_facilities_3622c1'), amenities: ['free_parking', 'street_parking', 'paid_parking_on_premises', 'paid_parking', 'free_parking_off_premises', 'elevator', 'ev_charger', 'hockey_rink', 'gym', 'jacuzzi', 'pool', 'private_living_room', 'sauna', 'single_level_home', 'ebike_charger', 'solar_power', 'recycling', 'composting', 'doorman', 'gated_community'] },
  services: { icon: 'i-lucide-concierge-bell', label: platformText(locale, 'vertical.agency.offerings'), amenities: ['breakfast', 'cleaning_before_checkout', 'long_term_stays_allowed', 'luggage_dropoff_allowed'] },
  scenic_views: { icon: 'i-lucide-mountain', label: platformText(locale, 'cms.scenic_views'), amenities: ['bay_view', 'beach_view', 'canal_view', 'city_view', 'courtyard_view', 'desert_view', 'garden_view', 'golf_view', 'harbor_view', 'lake_view', 'marina_view', 'mountain_view', 'ocean_view', 'park_view', 'pool_view', 'resort_view', 'river_view', 'sea_view', 'valley_view', 'vineyard_view', 'landmark_view'] },
} as const satisfies Record<string, { icon: string; label: string; amenities: readonly StayAmenity[] }>), { getKey: (locale: string = 'en') => locale })
export type StayAmenityGroup = keyof ReturnType<typeof stayAmenityGroups>

export function isStayAmenity(value: unknown): value is StayAmenity {
  return typeof value === 'string' && Object.hasOwn(stayAmenities(), value)
}

/** The codes of one vocabulary, for validators and JSON schemas. */
export function stayCodes<T extends Record<string, unknown>>(vocabulary: T): Array<keyof T & string> {
  return Object.keys(vocabulary) as Array<keyof T & string>
}

/** A stay's nightly prices grouped by price, the way a receipt reads: "$120 × 3 nights". */
export function stayNightlyGroups(nightly: readonly number[]): Array<{ price: number; nights: number }> {
  const groups = new Map<number, number>()
  for (const price of nightly) groups.set(price, (groups.get(price) ?? 0) + 1)
  return [...groups].map(([price, nights]) => ({ price, nights }))
}
