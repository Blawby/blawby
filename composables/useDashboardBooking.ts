import type { DashboardBookingDetails } from '~/server/utils/dashboard-booking-details'
import type { StayDetail, StayTurnover } from '~/server/domain/stays'
import type { BookingHome, TurnoverBookingHome } from '~/server/utils/dashboard-bookings'
import type { pendingStayChanges } from '~/server/domain/guest-threads/stay-change-requests'

type NightBooking<T> = Omit<T, 'id'> & { booking_id: string; unit: 'nights' }
type StayChange = Awaited<ReturnType<typeof pendingStayChanges>>[number]
type ManagedNightBooking = NightBooking<StayDetail> & { available_actions: string[]; pending_changes: StayChange[] }
export type DashboardNightBooking =
  | { booking: ManagedNightBooking; manage: true; can_message_guest: boolean; can_open_guest_conversation: boolean; home: BookingHome }
  | { booking: NightBooking<StayTurnover> & Pick<StayDetail, 'readiness'>; manage: false; home: TurnoverBookingHome }
export type DashboardBooking = DashboardNightBooking | { booking: DashboardBookingDetails & { unit: 'slot' }; manage: boolean }

export const dashboardBookingPath = (bookingId: string) => `/api/dashboard/bookings/${encodeURIComponent(bookingId)}`
