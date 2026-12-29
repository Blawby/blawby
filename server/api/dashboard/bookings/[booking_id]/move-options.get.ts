import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { dashboardBookingMoveOptions } from '~/server/utils/dashboard-bookings'

/** The sessions a booked visit can change to; a stay changes its dates in its change step. */
export default defineHandler(async event => jsonResponse({ options: await dashboardBookingMoveOptions(event) }))
