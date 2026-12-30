import { defineHandler, HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { dashboardCalendarNight } from '~/server/utils/dashboard-bookings'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { setStayNights, stayAccessFor } from '~/server/domain/stays'
import { applicationLocale } from '~/server/utils/localization'
import { organizationEventContext } from '~/server/utils/organization-events'

export default defineHandler(async (event) => {
  const { env, db, organization, session } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  access.audit = organizationEventContext(event, 'dashboard', session.user.id, session.session)
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const { location_id } = getQuery(event)
  if (location_id !== undefined && (typeof location_id !== 'string' || !location_id.trim())) {
    throw new HTTPError({ statusCode: 422, message: 'Choose a valid calendar location' })
  }
  if (location_id !== undefined && body.location_id !== undefined && body.location_id !== location_id) {
    throw new HTTPError({ statusCode: 400, message: 'Choose one calendar location' })
  }
  const product_id = getRouterParam(event, 'product_id') ?? ''
  if (body.product_id !== undefined && body.product_id !== product_id) {
    throw new HTTPError({ statusCode: 400, message: 'Choose one home' })
  }
  const { stays, ...calendar } = await setStayNights(db, env, access, {
    ...body, product_id, from: body.from, to: body.to, location_id: location_id ?? body.location_id,
  }, { requireUnbooked: true, requireCurrentOrFuture: true })
  const locale = applicationLocale(event)
  return jsonResponse({ ...calendar, nights: calendar.nights.map(night => dashboardCalendarNight(night, locale)), bookings: stays })
})
