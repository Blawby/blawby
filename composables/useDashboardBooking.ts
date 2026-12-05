import type { DashboardBookingDetails } from '~/server/utils/dashboard-booking-details'
import type { StayDetail, StayTurnover } from '~/server/domain/stays'
import type { BookingHome, TurnoverBookingHome } from '~/server/utils/dashboard-bookings'
import type { pendingStayChanges } from '~/server/domain/guest-threads/stay-change-requests'
import { isPublicProvider } from '~/shared/member-scheduling'
import { isRecord } from '~/utils/api-clients'
import { coordinatesFailure } from '~/utils/location-map'

type NightBooking<T> = Omit<T, 'id'> & { booking_id: string; unit: 'nights' }
type StayChange = Awaited<ReturnType<typeof pendingStayChanges>>[number]
type ManagedNightBooking = NightBooking<StayDetail> & { available_actions: string[]; pending_changes: StayChange[] }
export type DashboardNightBooking =
  | { booking: ManagedNightBooking; manage: true; can_message_guest: boolean; home: BookingHome }
  | { booking: NightBooking<StayTurnover>; manage: false; home: TurnoverBookingHome }
export type DashboardBooking = DashboardNightBooking | { booking: DashboardBookingDetails & { unit: 'slot' }; manage: boolean }

export const dashboardBookingPath = (bookingId: string) => `/api/dashboard/bookings/${encodeURIComponent(bookingId)}`

export function isBookingDetailsResponse(value: unknown): value is { booking: DashboardBookingDetails } {
  return isRecord(value)
    && isRecord(value.booking)
    && Array.isArray(value.booking.available_actions) && value.booking.available_actions.every(action => typeof action === 'string')
    && (value.booking.type === 'booking'
      ? typeof value.booking.conversation_id === 'string' && typeof value.booking.booking_id === 'string' && value.booking.payment_id === null
      : value.booking.type === 'payment' && typeof value.booking.payment_id === 'string'
        // An order's payment carries its order conversation; any other purchase has none.
        && (value.booking.conversation_id === null || typeof value.booking.conversation_id === 'string') && value.booking.booking_id === null)
    && typeof value.booking.organization_id === 'string'
    && (value.booking.guest_name === null || typeof value.booking.guest_name === 'string')
    && (value.booking.notes === null || typeof value.booking.notes === 'string')
    && Array.isArray(value.booking.resource_photo_urls) && value.booking.resource_photo_urls.every(url => typeof url === 'string')
    && (value.booking.host === null || isPublicProvider(value.booking.host))
    && (value.booking.location_pin === null || (isRecord(value.booking.location_pin)
      && typeof value.booking.location_pin.latitude === 'number' && typeof value.booking.location_pin.longitude === 'number'
      && !coordinatesFailure({ latitude: value.booking.location_pin.latitude, longitude: value.booking.location_pin.longitude })))
    && (value.booking.location_maps_url === null || typeof value.booking.location_maps_url === 'string')
    && Array.isArray(value.booking.answers)
    && (value.booking.policy === null || isRecord(value.booking.policy))
}
