import { useMemoize } from '@vueuse/core'
import { platformText } from '~/shared/platform-locales'
import { MAX_ORDERED_MEDIA_ASSETS } from './media-placement-contract'

/** Features inspected on Airbnb's bedroom editor; these are host-authored facts, not approvals. */
export const stayRoomAccessibilityDefinitions = useMemoize((locale: string = 'en') => ({
  step_free_access: {
    label: platformText(locale, 'stay.home_accessibility_features.home_step_free_access.label'), icon: 'i-lucide-accessibility',
    description: platformText(locale, 'stay.accessibility_features.step_free_access.description'),
    guidelines: ['Confirm that the bedroom is on the ground floor or reached by a lift or ramp without steps above 5 cm (2 in).', 'Open the bedroom door and photograph it from outside, looking into the room.', 'Angle the camera down to show the entire entrance threshold.'],
  },
  wide_doorway: {
    label: platformText(locale, 'stay.home_accessibility_features.home_wide_doorway.label'), icon: 'i-lucide-door-open',
    description: platformText(locale, 'stay.accessibility_features.wide_doorway.description'),
    guidelines: ['Photograph the open doorway with a tape measure across its width.', 'Show both ends of the tape measure and make the numbers readable.'],
  },
} as const), { getKey: (locale: string = 'en') => locale })

/** Listing-wide features inspected on Airbnb; none creates or identifies a room. */
export const stayHomeAccessibilityDefinitions = useMemoize((locale: string = 'en') => ({
  disabled_parking_spot: {
    label: platformText(locale, 'stay.home_accessibility_features.disabled_parking_spot.label'), icon: 'i-lucide-accessibility',
    description: platformText(locale, 'stay.home_accessibility_features.disabled_parking_spot.description'),
    guidelines: ['For a private space, take a photo from far enough away to show its full width.', 'For a public space, show the signs identifying it as accessible parking.'],
  },
  path_to_entrance_lit_at_night: {
    label: platformText(locale, 'stay.home_accessibility_features.path_to_entrance_lit_at_night.label'), icon: 'i-lucide-lightbulb',
    description: platformText(locale, 'stay.home_accessibility_features.path_to_entrance_lit_at_night.description'),
    guidelines: ['Photograph the light sources along the path at night.', 'Show where each light is in relation to the path.', 'Light from inside the listing does not count as lighting for the path.'],
  },
  home_step_free_access: {
    label: platformText(locale, 'stay.home_accessibility_features.home_step_free_access.label'), icon: 'i-lucide-accessibility',
    description: platformText(locale, 'stay.home_accessibility_features.home_step_free_access.description'),
    guidelines: ['Open every door and gate along the route and put any ramps in place.', 'Take photos from the arrival or parking area and at least every 3 m along the route to the entrance.', 'Photograph the open entrance from outside, about 2.4 m away, with the entire threshold visible.'],
  },
  home_wide_doorway: {
    label: platformText(locale, 'stay.home_accessibility_features.home_wide_doorway.label'), icon: 'i-lucide-door-open',
    description: platformText(locale, 'stay.home_accessibility_features.home_wide_doorway.description'),
    guidelines: ['Place a tape measure across the narrowest part of the open door frame.', 'Photograph the whole tape measure with both ends visible.', 'Add a close-up that makes the measurement and its units readable.'],
  },
  pool_hoist: {
    label: platformText(locale, 'stay.home_accessibility_features.pool_hoist.label'), icon: 'i-lucide-accessibility',
    description: platformText(locale, 'stay.home_accessibility_features.pool_hoist.description'),
    guidelines: ['Photograph the hoist and show how close it is to the pool or hot tub.'],
  },
  ceiling_hoist: {
    label: platformText(locale, 'stay.home_accessibility_features.ceiling_hoist.label'), icon: 'i-lucide-accessibility',
    description: platformText(locale, 'stay.home_accessibility_features.ceiling_hoist.description'),
    guidelines: ['Photograph the ceiling-mounted or mobile hoist in the bedroom or bathroom where guests can use it.'],
  },
} as const), { getKey: (locale: string = 'en') => locale })

export const STAY_HOME_ACCESSIBILITY_FEATURES = [
  'disabled_parking_spot',
  'path_to_entrance_lit_at_night',
  'home_step_free_access',
  'home_wide_doorway',
  'pool_hoist',
  'ceiling_hoist',
] as const

export type StayHomeAccessibilityFeature = (typeof STAY_HOME_ACCESSIBILITY_FEATURES)[number]
export interface StayHomeAccessibility {
  feature: StayHomeAccessibilityFeature
  available: boolean | null
  /** Canonical Product image/gallery asset IDs in the Product's photo order. */
  photo_ids: string[]
}

export const STAY_ROOM_ACCESSIBILITY_FEATURES = ['step_free_access', 'wide_doorway'] as const
export type StayRoomAccessibilityFeature = (typeof STAY_ROOM_ACCESSIBILITY_FEATURES)[number]
export interface StayRoomAccessibility {
  feature: StayRoomAccessibilityFeature
  available: boolean | null
  /** Canonical Product image/gallery asset IDs in the Product's photo order. */
  photo_ids: string[]
}

export function isStayRoomAccessibilityFeature(value: unknown): value is StayRoomAccessibilityFeature {
  return typeof value === 'string' && Object.hasOwn(stayRoomAccessibilityDefinitions(), value)
}

export function isStayHomeAccessibilityFeature(value: unknown): value is StayHomeAccessibilityFeature {
  return typeof value === 'string' && Object.hasOwn(stayHomeAccessibilityDefinitions(), value)
}

function isAccessibilityAnswer(value: unknown, isFeature: (feature: unknown) => boolean): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const answer = value as Record<string, unknown>
  return Object.keys(answer).every(key => ['feature', 'available', 'photo_ids'].includes(key))
    && isFeature(answer.feature)
    && (answer.available === null || typeof answer.available === 'boolean')
    && Array.isArray(answer.photo_ids) && answer.photo_ids.every(id => typeof id === 'string' && id.length > 0 && id === id.trim())
    && new Set(answer.photo_ids).size === answer.photo_ids.length
    && answer.photo_ids.length <= MAX_ORDERED_MEDIA_ASSETS
    && (answer.available === true ? answer.photo_ids.length > 0 : answer.photo_ids.length === 0)
}

export function isStayRoomAccessibility(value: unknown): value is StayRoomAccessibility {
  return isAccessibilityAnswer(value, isStayRoomAccessibilityFeature)
}

export function isStayHomeAccessibility(value: unknown): value is StayHomeAccessibility {
  return isAccessibilityAnswer(value, isStayHomeAccessibilityFeature)
}

export function stayRoomAccessibilityFeatures(roomType: unknown): StayRoomAccessibilityFeature[] {
  return roomType === 'bedroom' ? Object.keys(stayRoomAccessibilityDefinitions()) as StayRoomAccessibilityFeature[] : []
}
