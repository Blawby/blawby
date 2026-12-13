import { dashboardAppWords } from '../../../shared/dashboard-app-words'
import { readDashboardPage } from './page.web'

export function appWords() {
  return readDashboardPage()?.app_words ?? dashboardAppWords((_, english) => english)
}
