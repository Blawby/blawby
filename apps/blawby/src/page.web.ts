import { DASHBOARD_PAYLOAD_ELEMENT, type DashboardPage } from '../../../shared/dashboard-first-paint'

let page: DashboardPage | null | undefined

/** What the server read for the URL this page was loaded at (server/routes/dashboard), read once from the page. */
export function readDashboardPage(): DashboardPage | null {
  if (page !== undefined) return page
  const element = document.getElementById(DASHBOARD_PAYLOAD_ELEMENT)
  page = element ? JSON.parse(element.textContent!) as DashboardPage : null
  return page
}
