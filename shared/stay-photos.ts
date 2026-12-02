import { isStayAmenity, type StayAmenity } from './stay-listing'
import { isStayRoomAccessibility, stayRoomAccessibilityFeatures, type StayRoomAccessibility } from './stay-accessibility'

const PHOTO_ARTWORK = '/images/empty-states/photos.webp'

/** Authored rooms and spaces in a home's photo tour. Their existence implies no capacity or amenities. */
export const STAY_PHOTO_ROOM_TYPES = {
  art_studio: { label: 'Art studio', artwork: PHOTO_ARTWORK },
  backyard: { label: 'Backyard', artwork: PHOTO_ARTWORK },
  balcony: { label: 'Balcony', artwork: PHOTO_ARTWORK },
  bedroom: { label: 'Bedroom', artwork: '/images/photo-tour/bedroom.webp' },
  bowling_alley: { label: 'Bowling alley', artwork: PHOTO_ARTWORK },
  childrens_playroom: { label: 'Children’s playroom', artwork: PHOTO_ARTWORK },
  courtyard: { label: 'Courtyard', artwork: PHOTO_ARTWORK },
  darkroom: { label: 'Darkroom', artwork: PHOTO_ARTWORK },
  deck: { label: 'Deck', artwork: PHOTO_ARTWORK },
  dining_area: { label: 'Dining area', artwork: '/images/offers/checkout-table.webp' },
  event_room: { label: 'Event room', artwork: PHOTO_ARTWORK },
  exterior: { label: 'Exterior', artwork: '/images/empty-states/homes.webp' },
  front_yard: { label: 'Front yard', artwork: PHOTO_ARTWORK },
  full_bathroom: { label: 'Full bathroom', artwork: '/images/photo-tour/bathroom.webp' },
  full_kitchen: { label: 'Full kitchen', artwork: '/images/photo-tour/kitchen.webp' },
  game_room: { label: 'Game room', artwork: PHOTO_ARTWORK },
  garage: { label: 'Garage', artwork: PHOTO_ARTWORK },
  garden: { label: 'Garden', artwork: '/images/photo-tour/outdoor.webp' },
  gym: { label: 'Gym', artwork: PHOTO_ARTWORK },
  half_bathroom: { label: 'Half bathroom', artwork: PHOTO_ARTWORK },
  hot_tub: { label: 'Hot tub', artwork: '/images/photo-tour/water.webp' },
  kitchenette: { label: 'Kitchenette', artwork: '/images/photo-tour/kitchen.webp' },
  laundry_area: { label: 'Laundry area', artwork: PHOTO_ARTWORK },
  library: { label: 'Library', artwork: PHOTO_ARTWORK },
  living_room: { label: 'Living room', artwork: '/images/photo-tour/living.webp' },
  movie_theater: { label: 'Movie theater', artwork: PHOTO_ARTWORK },
  music_studio: { label: 'Music studio', artwork: PHOTO_ARTWORK },
  office: { label: 'Office', artwork: PHOTO_ARTWORK },
  patio: { label: 'Patio', artwork: '/images/photo-tour/outdoor.webp' },
  photography_studio: { label: 'Photography studio', artwork: PHOTO_ARTWORK },
  pool: { label: 'Pool', artwork: '/images/photo-tour/water.webp' },
  porch: { label: 'Porch', artwork: PHOTO_ARTWORK },
  rooftop: { label: 'Rooftop', artwork: PHOTO_ARTWORK },
  sunroom: { label: 'Sunroom', artwork: PHOTO_ARTWORK },
  terrace: { label: 'Terrace', artwork: PHOTO_ARTWORK },
  theme_room: { label: 'Theme room', artwork: PHOTO_ARTWORK },
  wine_cellar: { label: 'Wine cellar', artwork: PHOTO_ARTWORK },
  woodshop: { label: 'Woodshop', artwork: PHOTO_ARTWORK },
  workshop: { label: 'Workshop', artwork: PHOTO_ARTWORK },
  workspace: { label: 'Workspace', artwork: PHOTO_ARTWORK },
} as const

export type StayPhotoRoomType = keyof typeof STAY_PHOTO_ROOM_TYPES

export const STAY_BED_TYPES = {
  single: { label: 'Single', icon: 'i-lucide-bed-single' },
  double: { label: 'Double', icon: 'i-lucide-bed-double' },
  queen: { label: 'Queen', icon: 'i-lucide-bed-double' },
  king: { label: 'King', icon: 'i-lucide-bed-double' },
  small_double: { label: 'Small double', icon: 'i-lucide-bed-double' },
  bunk_bed: { label: 'Bunk bed', icon: 'i-lucide-bed-single' },
  sofa_bed: { label: 'Sofa bed', icon: 'i-lucide-sofa' },
  couch: { label: 'Couch', icon: 'i-lucide-sofa' },
  floor_mattress: { label: 'Floor mattress', icon: 'i-lucide-bed-single' },
  air_mattress: { label: 'Air mattress', icon: 'i-lucide-bed-single' },
  crib: { label: 'Crib', icon: 'i-blawby-crib' },
  toddler_bed: { label: 'Toddler bed', icon: 'i-lucide-bed-single' },
  hammock: { label: 'Hammock', icon: 'i-blawby-hammock' },
  water_bed: { label: 'Water bed', icon: 'i-lucide-bed-double' },
} as const
export type StayBedType = keyof typeof STAY_BED_TYPES
export interface StaySleepingArrangement { type: StayBedType; count: number }
export const MAX_STAY_BEDS_PER_TYPE = 50

export function isStayBedType(value: unknown): value is StayBedType {
  return typeof value === 'string' && Object.hasOwn(STAY_BED_TYPES, value)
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
  return value === null ? null : Object.keys(STAY_BED_TYPES).flatMap(type => value.filter(bed => bed.type === type).map(bed => ({ ...bed })))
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
  return typeof value === 'string' && Object.hasOwn(STAY_PHOTO_ROOM_TYPES, value)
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
export function stayPhotoRoomName(room: StayPhotoRoom, rooms: readonly StayPhotoRoom[], label = STAY_PHOTO_ROOM_TYPES[room.type].label as string): string {
  const peers = rooms.filter(entry => entry.type === room.type)
  const index = peers.findIndex(entry => entry.id === room.id)
  if (index < 0) throw new TypeError('The room is not in this photo tour')
  return peers.length > 1 ? `${label} ${index + 1}` : label
}

/** A partial tour must not hide any of the listing's photos from guests. */
export function stayPhotoTourReady(rooms: readonly StayPhotoRoom[]): boolean {
  return rooms.length > 0 && rooms.every(room => room.photo_ids.length > 0)
}
