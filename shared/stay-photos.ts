import { memoize } from './memoize'
import { platformText } from '~/shared/platform-locales'
import { isStayAmenity, type StayAmenity } from './stay-listing'
import { isStayRoomAccessibility, stayRoomAccessibilityFeatures, type StayRoomAccessibility } from './stay-accessibility'

const PHOTO_ARTWORK = '/images/empty-states/photos.webp'

/** The photo tour's outstanding edits, in the order a manager can take them. */
export function stayPhotoTourTasks(rooms: readonly StayPhotoRoom[], photoCount: number): string[] {
  if (!photoCount) return ['add']
  if (!rooms.length) return ['rooms/add']
  return rooms.filter(room => !room.photo_ids.length).map(room => `rooms/${encodeURIComponent(room.id)}/add`)
}

/** Authored rooms and spaces in a home's photo tour. Their existence implies no capacity or amenities. */
export const stayPhotoRoomTypes = memoize((locale: string = 'en') => ({
  art_studio: { label: platformText(locale, 'stay.photo_room_types.art_studio'), artwork: PHOTO_ARTWORK },
  backyard: { label: platformText(locale, 'stay.photo_room_types.backyard'), artwork: PHOTO_ARTWORK },
  balcony: { label: platformText(locale, 'stay.photo_room_types.balcony'), artwork: PHOTO_ARTWORK },
  bedroom: { label: platformText(locale, 'stay.photo_room_types.bedroom'), artwork: '/images/photo-tour/bedroom.webp' },
  bowling_alley: { label: platformText(locale, 'stay.photo_room_types.bowling_alley'), artwork: PHOTO_ARTWORK },
  childrens_playroom: { label: platformText(locale, 'stay.photo_room_types.childrens_playroom'), artwork: PHOTO_ARTWORK },
  courtyard: { label: platformText(locale, 'stay.photo_room_types.courtyard'), artwork: PHOTO_ARTWORK },
  darkroom: { label: platformText(locale, 'stay.photo_room_types.darkroom'), artwork: PHOTO_ARTWORK },
  deck: { label: platformText(locale, 'stay.photo_room_types.deck'), artwork: PHOTO_ARTWORK },
  dining_area: { label: platformText(locale, 'stay.photo_room_types.dining_area'), artwork: '/images/offers/checkout-table.webp' },
  event_room: { label: platformText(locale, 'stay.photo_room_types.event_room'), artwork: PHOTO_ARTWORK },
  exterior: { label: platformText(locale, 'site.photos.category_exterior'), artwork: '/images/empty-states/homes.webp' },
  front_yard: { label: platformText(locale, 'stay.photo_room_types.front_yard'), artwork: PHOTO_ARTWORK },
  full_bathroom: { label: platformText(locale, 'stay.photo_room_types.full_bathroom'), artwork: '/images/photo-tour/bathroom.webp' },
  full_kitchen: { label: platformText(locale, 'stay.photo_room_types.full_kitchen'), artwork: '/images/photo-tour/kitchen.webp' },
  game_room: { label: platformText(locale, 'stay.photo_room_types.game_room'), artwork: PHOTO_ARTWORK },
  garage: { label: platformText(locale, 'stay.photo_room_types.garage'), artwork: PHOTO_ARTWORK },
  garden: { label: platformText(locale, 'stay.photo_room_types.garden'), artwork: '/images/photo-tour/outdoor.webp' },
  gym: { label: platformText(locale, 'stay.photo_room_types.gym'), artwork: PHOTO_ARTWORK },
  half_bathroom: { label: platformText(locale, 'stay.photo_room_types.half_bathroom'), artwork: PHOTO_ARTWORK },
  hot_tub: { label: platformText(locale, 'stay.photo_room_types.hot_tub'), artwork: '/images/photo-tour/water.webp' },
  kitchenette: { label: platformText(locale, 'stay.photo_room_types.kitchenette'), artwork: '/images/photo-tour/kitchen.webp' },
  laundry_area: { label: platformText(locale, 'stay.photo_room_types.laundry_area'), artwork: PHOTO_ARTWORK },
  library: { label: platformText(locale, 'stay.photo_room_types.library'), artwork: PHOTO_ARTWORK },
  living_room: { label: platformText(locale, 'stay.photo_room_types.living_room'), artwork: '/images/photo-tour/living.webp' },
  movie_theater: { label: platformText(locale, 'stay.photo_room_types.movie_theater'), artwork: PHOTO_ARTWORK },
  music_studio: { label: platformText(locale, 'stay.photo_room_types.music_studio'), artwork: PHOTO_ARTWORK },
  office: { label: platformText(locale, 'cms_metadata.registry.stay_room_office'), artwork: PHOTO_ARTWORK },
  patio: { label: platformText(locale, 'stay.photo_room_types.patio'), artwork: '/images/photo-tour/outdoor.webp' },
  photography_studio: { label: platformText(locale, 'stay.photo_room_types.photography_studio'), artwork: PHOTO_ARTWORK },
  pool: { label: platformText(locale, 'stay.photo_room_types.pool'), artwork: '/images/photo-tour/water.webp' },
  porch: { label: platformText(locale, 'stay.photo_room_types.porch'), artwork: PHOTO_ARTWORK },
  rooftop: { label: platformText(locale, 'stay.photo_room_types.rooftop'), artwork: PHOTO_ARTWORK },
  sunroom: { label: platformText(locale, 'stay.photo_room_types.sunroom'), artwork: PHOTO_ARTWORK },
  terrace: { label: platformText(locale, 'stay.photo_room_types.terrace'), artwork: PHOTO_ARTWORK },
  theme_room: { label: platformText(locale, 'stay.photo_room_types.theme_room'), artwork: PHOTO_ARTWORK },
  wine_cellar: { label: platformText(locale, 'stay.photo_room_types.wine_cellar'), artwork: PHOTO_ARTWORK },
  woodshop: { label: platformText(locale, 'stay.photo_room_types.woodshop'), artwork: PHOTO_ARTWORK },
  workshop: { label: platformText(locale, 'stay.photo_room_types.workshop'), artwork: PHOTO_ARTWORK },
  workspace: { label: platformText(locale, 'stay.photo_room_types.workspace'), artwork: PHOTO_ARTWORK },
} as const), { getKey: (locale: string = 'en') => locale })

export type StayPhotoRoomType = keyof ReturnType<typeof stayPhotoRoomTypes>

export const stayBedTypes = memoize((locale: string = 'en') => ({
  single: { label: platformText(locale, 'cms_metadata.registry.single_8888a0'), icon: 'i-lucide-bed-single' },
  double: { label: platformText(locale, 'cms_metadata.registry.double_529441'), icon: 'i-lucide-bed-double' },
  queen: { label: platformText(locale, 'cms_metadata.registry.queen_153f6e'), icon: 'i-lucide-bed-double' },
  king: { label: platformText(locale, 'cms_metadata.registry.king_13166b'), icon: 'i-lucide-bed-double' },
  small_double: { label: platformText(locale, 'cms_metadata.registry.small_double_e859b9'), icon: 'i-lucide-bed-double' },
  bunk_bed: { label: platformText(locale, 'cms_metadata.registry.bunk_bed_285dc5'), icon: 'i-lucide-bed-single' },
  sofa_bed: { label: platformText(locale, 'cms_metadata.registry.sofa_bed_90d97f'), icon: 'i-lucide-sofa' },
  couch: { label: platformText(locale, 'cms_metadata.registry.couch_542376'), icon: 'i-lucide-sofa' },
  floor_mattress: { label: platformText(locale, 'cms_metadata.registry.floor_mattress_8d03ca'), icon: 'i-lucide-bed-single' },
  air_mattress: { label: platformText(locale, 'cms_metadata.registry.air_mattress_5468cc'), icon: 'i-lucide-bed-single' },
  crib: { label: platformText(locale, 'cms_metadata.registry.crib_5b049e'), icon: 'i-blawby-crib' },
  toddler_bed: { label: platformText(locale, 'cms_metadata.registry.toddler_bed_b1ede4'), icon: 'i-lucide-bed-single' },
  hammock: { label: platformText(locale, 'cms_metadata.registry.hammock_de1ef5'), icon: 'i-blawby-hammock' },
  water_bed: { label: platformText(locale, 'cms_metadata.registry.water_bed_b65002'), icon: 'i-lucide-bed-double' },
} as const), { getKey: (locale: string = 'en') => locale })
export type StayBedType = keyof ReturnType<typeof stayBedTypes>
export interface StaySleepingArrangement { type: StayBedType; count: number }
export const MAX_STAY_BEDS_PER_TYPE = 50

export function isStayBedType(value: unknown): value is StayBedType {
  return typeof value === 'string' && Object.hasOwn(stayBedTypes(), value)
}

/** Null is unanswered; an empty list explicitly records no sleeping arrangements. */
export function isStaySleepingArrangements(value: unknown): value is StaySleepingArrangement[] | null {
  if (value === null) return true
  if (!Array.isArray(value)) return false
  const types = new Set<StayBedType>()
  return value.every(entry => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)
      || Object.keys(entry).some(key => key !== 'type' && key !== 'count')
      || !isStayBedType(entry.type) || types.has(entry.type)
      || !Number.isInteger(entry.count) || entry.count < 1 || entry.count > MAX_STAY_BEDS_PER_TYPE) return false
    types.add(entry.type)
    return true
  })
}

export function parseStaySleepingArrangements(value: unknown): StaySleepingArrangement[] | null {
  if (!isStaySleepingArrangements(value)) throw new TypeError(`Sleeping arrangements must be null or a list of unique bed types with whole counts from 1 to ${MAX_STAY_BEDS_PER_TYPE}`)
  return value === null ? null : Object.keys(stayBedTypes()).flatMap(type => value.filter(bed => bed.type === type).map(bed => ({ ...bed })))
}

export interface StayPhotoRoom {
  id: string
  type: StayPhotoRoomType
  /** Product image/gallery asset IDs, in their canonical photo order. */
  photo_ids: string[]
  details_version: number
  sleeping_arrangements: StaySleepingArrangement[] | null
  /** Only authored bedrooms may state whether they have a private attached bathroom. */
  private_attached_bathroom: boolean | null
  /** Room references to amenities present in the canonical listing amenity set. */
  amenities: StayAmenity[]
  accessibility: StayRoomAccessibility[]
}

export function isStayPhotoRoomType(value: unknown): value is StayPhotoRoomType {
  return typeof value === 'string' && Object.hasOwn(stayPhotoRoomTypes(), value)
}

/** Every surface reads the same explicit room facts, including unanswered values. */
export function isStayPhotoRoom(value: unknown): value is StayPhotoRoom {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const room = value as Record<string, unknown>
  if (!isStayPhotoRoomType(room.type)) return false
  const features = stayRoomAccessibilityFeatures(room.type)
  return Object.keys(room).every(key => ['id', 'type', 'photo_ids', 'details_version', 'sleeping_arrangements', 'private_attached_bathroom', 'amenities', 'accessibility'].includes(key))
    && typeof room.id === 'string' && room.id.length > 0
    && isStayPhotoRoomType(room.type)
    && Array.isArray(room.photo_ids) && room.photo_ids.every(id => typeof id === 'string' && id.length > 0)
    && new Set(room.photo_ids).size === room.photo_ids.length
    && Number.isInteger(room.details_version) && (room.details_version as number) >= 1
    && isStaySleepingArrangements(room.sleeping_arrangements)
    && (room.private_attached_bathroom === null || (room.type === 'bedroom' && typeof room.private_attached_bathroom === 'boolean'))
    && Array.isArray(room.amenities) && room.amenities.every(isStayAmenity) && new Set(room.amenities).size === room.amenities.length
    && Array.isArray(room.accessibility) && room.accessibility.length === features.length
    && room.accessibility.every((answer, index) => isStayRoomAccessibility(answer) && answer.feature === features[index])
}

/** Multiple authored rooms of a type receive a number in their saved order. */
export function stayPhotoRoomName(room: StayPhotoRoom, rooms: readonly StayPhotoRoom[], label = stayPhotoRoomTypes()[room.type].label as string): string {
  const peers = rooms.filter(entry => entry.type === room.type)
  const index = peers.findIndex(entry => entry.id === room.id)
  if (index < 0) throw new TypeError('The room is not in this photo tour')
  return peers.length > 1 ? `${label} ${index + 1}` : label
}

/** A partial tour must not hide any of the listing's photos from guests. */
export function stayPhotoTourReady(rooms: readonly StayPhotoRoom[]): boolean {
  return rooms.length > 0 && rooms.every(room => room.photo_ids.length > 0)
}
