import { defineHandler } from 'nitro'
import { platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import { jsonResponse } from '~/server/utils/api-response'
import { dashboardPresentation } from '~/shared/dashboard-presentation'

/** The Blawby app's sign-in screen, in the words of the website's sign-in page and the caller's language. */
export default defineHandler(event => {
  const locale = applicationLocale(event)
  const text = (key: string) => platformText(locale, `cms.${key}`)
  return jsonResponse({
    locale,
    presentation: dashboardPresentation,
    title: text('sign_in'),
    email: text('email'),
    email_placeholder: text('you_example_com'),
    password: text('password'),
    sign_in_with_email: text('sign_in_with_email'),
    sign_in_with_google: text('sign_in_with_google'),
    sign_in_with_apple: text('sign_in_with_apple'),
    or: text('or'),
    failed: text('sign_in_failed_please_try_again'),
  }, { headers: { 'cache-control': 'private, no-store', vary: 'accept-language, cookie' } })
})
