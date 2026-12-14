import en from '../i18n/locales/en'

/** The catalog wording needed before a workspace has arrived. */
export function dashboardAppWords(word: (key: string, english: string) => string) {
  return {
    offline: {
      status: word('offline.status', en.cms.offline.status),
      title: word('offline.title', en.cms.offline.title),
      detail: word('offline.description', en.cms.offline.description),
    },
    failed: word('page_could_not_be_loaded', en.cms.page_could_not_be_loaded),
    detail: word('app_failure_detail', en.cms.app_failure_detail),
    retry: word('try_again', en.cms.try_again),
    notFound: word('page_not_found', en.cms.page_not_found),
    back: word('back', en.cms.back),
    businessUnavailable: {
      title: word('this_business_can_t_be_opened', en.cms.this_business_can_t_be_opened),
      detail: word('this_business_can_t_be_opened_detail', en.cms.this_business_can_t_be_opened_detail),
      action: word('your_businesses', en.cms.your_businesses),
    },
    unreachable: word('blawby_couldn_t_be_reached_check_your_connection_then_try_again', en.cms.blawby_couldn_t_be_reached_check_your_connection_then_try_again),
  }
}
