import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { addConnectedCalendar, removeConnectedCalendar, replaceStayCalendarExportAddress } from '~/server/domain/stay-connected-calendars'
import { stayAccessFor } from '~/server/domain/stays'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'

export default defineHandler(async event => {
  const product_id = getRouterParam(event, 'product_id', { decode: true })
  const body = await readRequiredBody<Record<string, unknown>>(event)
  if (!product_id) throw new HTTPError({ statusCode: 404, message: 'Home not found.' })
  const { db, env, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  if (body.operation === 'replace_address') return jsonResponse({ calendar_export_url: await replaceStayCalendarExportAddress(db, env, access, product_id) })
  if (body.operation === 'remove' && typeof body.id === 'string') return jsonResponse(await removeConnectedCalendar(db, env, access, product_id, body.id))
  if (body.operation !== 'add') throw new HTTPError({ statusCode: 400, message: 'Choose a calendar operation.' })
  const locale = applicationLocale(event)
  const result = await addConnectedCalendar(db, env, access, product_id, { name: body.name, url: body.url }, locale)
  return jsonResponse({ ...result, message: platformText(locale, 'cms.connected_calendar_read_count', {
    value_1: new Intl.NumberFormat(locale).format(result.nights_found),
  }) })
})
