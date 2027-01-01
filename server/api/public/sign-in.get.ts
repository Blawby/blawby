import { defineHandler } from 'nitro'
import { getRequestURL } from 'nitro/h3'
import { platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import { jsonResponse } from '~/server/utils/api-response'
import { dashboardPresentation } from '~/shared/dashboard-presentation'

/** The Blawby app's sign-in screen, in the words of the website's sign-in page and the caller's language. */
export default defineHandler(event => {
  const locale = applicationLocale(event)
  const text = (key: string) => platformText(locale, `cms.${key}`)
  // The app draws each `{content_n}` slot as a link, so the sentence keeps its slots.
  const sentence = (key: string, slots: string[]) => platformText(locale, `cms.${key}`, Object.fromEntries(slots.map(slot => [slot, `{${slot}}`])))
  const link = (path: string) => new URL(path, getRequestURL(event).origin).href
  return jsonResponse({
    locale,
    presentation: dashboardPresentation,
    title: text('sign_in'),
    name: text('full_name'),
    email: text('email'),
    email_placeholder: text('you_example_com'),
    password: text('password'),
    sign_in_with_email: text('sign_in_with_email'),
    sign_in_with_google: text('sign_in_with_google'),
    sign_in_with_apple: text('sign_in_with_apple'),
    or: text('or'),
    failed: text('sign_in_failed_please_try_again'),
    email_required: text('enter_your_email'),
    password_required: text('enter_your_password'),
    wrong_credentials: text('wrong_email_or_password'),
    create_account: text('create_account'),
    sign_up: text('sign_up'),
    sign_up_failed: text('sign_up_failed_please_try_again'),
    verify_email: text('verify_your_email_before_signing_in'),
    no_account: sentence('don_t_have_an_account_content_1', ['content_1']),
    have_account: sentence('already_have_an_account_content_1', ['content_1']),
    forgot_password: { label: text('forgot_password'), url: link('/forgot-password') },
    support: { label: text('get_help'), url: link('/help') },
    terms: {
      notice: sentence('by_continuing_you_agree_to_our_content_1_and_content_2', ['content_1', 'content_2']),
      terms: { label: text('terms_of_service'), url: link('/policies/terms') },
      privacy: { label: text('privacy_policy'), url: link('/policies/privacy') },
    },
  }, { headers: { 'cache-control': 'private, no-store', vary: 'accept-language, cookie' } })
})
