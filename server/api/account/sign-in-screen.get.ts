import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'

/** The sign-in wording of the Expo app, in the reader's language. Apple's own button carries its own label. */
export default defineHandler(event => {
  const locale = applicationLocale(event)
  return jsonResponse({ title: platformText(locale, 'cms.sign_in'), google_label: platformText(locale, 'cms.sign_in_with_google'),
    email_label: platformText(locale, 'cms.email'), password_label: platformText(locale, 'cms.password') },
    { headers: { 'cache-control': 'private, no-store' } })
})
