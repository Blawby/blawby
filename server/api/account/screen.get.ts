import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { accountScreenView, type AccountScreenView } from '~/shared/account-screen'
import { validatedInternalPath } from '~/shared/auth/return-target'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { accountScreenPane, readLoginMethods } from '~/server/utils/account-screen'
import { readAccountPane } from '~/server/utils/dashboard-context'
import { readAccountAgreementSign } from '~/server/utils/account-booking-screen'
import { getAuthSession } from '~/server/utils/auth'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { isValidTimezone } from '~/utils/timezone'

function screenView(query: Record<string, unknown>, locale: string) {
  if (query.path === undefined) return query.view
  const path = validatedInternalPath(query.path)
  if (query.view !== undefined || !path || path !== query.path || !/^\/dashboard\/account(?:\/[^?#]*)?$/.test(path)) {
    throw new HTTPError({ statusCode: 400, message: platformText(locale, 'cms.account_choose_screen_path'), data: { code: 'INVALID_ACCOUNT_SCREEN_PATH', field: 'path' } })
  }
  return accountScreenView(path)
}

const privateHeaders = { 'cache-control': 'private, no-store' }

/** Account screens share one authenticated read with the web and native renderers. The view selector also serves installed builds. */
export default defineHandler(async event => {
  const env = cloudflareEnv(event)
  const query = getQuery(event)
  const locale = applicationLocale(event)
  const view = screenView(query, locale)
  if (query.path !== undefined && view !== undefined || view === 'account' || view === 'account-payments') {
    return jsonResponse(await readAccountPane(event, accountScreenPane(event, view as AccountScreenView, query.path !== undefined)), { headers: privateHeaders })
  }
  const session = await getAuthSession(event, env, { authoritative: true })
  if (!session || session.user.isAnonymous) throw new HTTPError({ statusCode: 401, message: platformText(locale, 'cms.account_sign_in_required'), data: { code: 'AUTHENTICATION_REQUIRED' } })
  if (typeof view === 'string' && view.startsWith('booking-sign:')) return jsonResponse(await readAccountAgreementSign(event, session.user, view.slice('booking-sign:'.length)), { headers: privateHeaders })
  if (view !== 'account-devices' && view !== 'account-login') {
    throw new HTTPError({ statusCode: 404, message: platformText(locale, 'cms.page_not_found'), data: { code: 'ACCOUNT_SCREEN_NOT_FOUND' } })
  }
  const timezone = query.timezone
  if (typeof timezone !== 'string' || !isValidTimezone(timezone)) throw new HTTPError({ statusCode: 400, message: platformText(locale, 'cms.choose_the_time_zone'), data: { code: 'INVALID_TIMEZONE', field: 'timezone' } })
  const login = await readLoginMethods(event, session.session.token, timezone, view === 'account-login')
  return jsonResponse(view === 'account-login' ? login : login.devices, { headers: privateHeaders })
})
