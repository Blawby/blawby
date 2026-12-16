import { enDashboardApp as en } from '../i18n/locales/en-dashboard-app'

/** The catalog wording needed before a workspace has arrived. */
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
    back: word('back', en.back),
    pageForbidden: word('you_don_t_have_access_to_this_page', en.you_don_t_have_access_to_this_page),
    today: word('today', en.today),
    businessUnavailable: {
      title: word('this_business_can_t_be_opened', en.this_business_can_t_be_opened),
      detail: word('this_business_can_t_be_opened_detail', en.this_business_can_t_be_opened_detail),
      action: word('your_businesses', en.your_businesses),
    },
    unreachable: word('blawby_couldn_t_be_reached_check_your_connection_then_try_again', en.blawby_couldn_t_be_reached_check_your_connection_then_try_again),
  }
}
