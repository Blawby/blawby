import { defineHandler } from 'nitro'

import { localizationError } from '~/server/utils/localization-errors'
import { isDashboardPath } from '~/utils/dashboard-path'

export default defineHandler((event) => {
  const { pathname } = event.url
  // In the dashboard `locale` names the translation being edited, not the
  // language the page is shown in, and a reload must keep it.
  if (isDashboardPath(pathname) || pathname.startsWith('/api/') || pathname.startsWith('/preview/')) return
  if (event.url.searchParams.has('locale')) {
    localizationError(400, 'LOCALE_QUERY_UNSUPPORTED', 'Public locale selection must use a locale-prefixed path')
  }
})
