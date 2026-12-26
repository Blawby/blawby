import { enDashboardApp as en } from '../i18n/locales/en-dashboard-app'

/** The catalog wording needed before a workspace has arrived, or by a person who has none yet. */
export function dashboardAppWords(word: (key: string, english: string) => string) {
  return {
    offline: {
      status: word('offline.status', en.offline.status),
      title: word('offline.title', en.offline.title),
      detail: word('offline.description', en.offline.description),
    },
    failed: word('page_could_not_be_loaded', en.page_could_not_be_loaded),
    detail: word('app_failure_detail', en.app_failure_detail),
    retry: word('try_again', en.try_again),
    notFoundDetail: word('page_not_found_detail', en.page_not_found_detail),
    notFound: word('page_not_found', en.page_not_found),
    switchAccount: word('sign_in_with_a_different_account', en.sign_in_with_a_different_account),
    back: word('back', en.back),
    invitationUnavailable: word('invitation_unavailable', en.invitation_unavailable),
    today: word('today', en.today),
    businessUnavailable: {
      action: word('your_businesses', en.your_businesses),
    },
    write_failed: word('dashboard_write_failed', en.dashboard_write_failed),
    updateRequired: {
      title: word('update_required_title', en.update_required_title),
      detail: word('update_required_detail', en.update_required_detail),
      action: word('update', en.update),
    },
    unreachable: word('blawby_couldn_t_be_reached_check_your_connection_then_try_again', en.blawby_couldn_t_be_reached_check_your_connection_then_try_again),
  }
}
