import { screenAddress } from '../host'
import { readDashboardPage } from '../page'

export function dashboardPageUnavailable(href: string) {
  const page = readDashboardPage()
  return page?.unavailable && href && screenAddress(page.unavailable.url) === screenAddress(href) ? page : null
}
