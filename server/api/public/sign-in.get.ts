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
    create_account: text('create_account'),
    sign_up: text('sign_up'),
    sign_up_failed: text('sign_up_failed_please_try_again'),
    verify_email: text('verify_your_email_before_signing_in'),
    no_account: text('don_t_have_an_account_content_1'),
    have_account: text('already_have_an_account_content_1'),
    forgot_password: text('forgot_password'),
    // Better Auth emails the link; it opens the website's reset page.
    reset: { title: text('reset_your_password'), lead: text('enter_the_email_you_use_for_blawby_and_we_ll_send_you'), send: text('send_reset_link'), back: text('back_to_sign_in'),
      sent: text('check_your_email_for_a_password_reset_link'), failed: text('could_not_send_reset_email'), redirect_to: link('/reset-password') },
    support: { label: text('get_help'), url: link('/help') },
    terms: {
      notice: text('by_continuing_you_agree_to_our_content_1_and_content_2'),
      terms: { label: text('terms_of_service'), url: link('/policies/terms') },
      privacy: { label: text('privacy_policy'), url: link('/policies/privacy') },
    },
  }, { headers: { 'cache-control': 'private, no-store', vary: 'accept-language, cookie' } })
})
