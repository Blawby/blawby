import { DASHBOARD_PAYLOAD_ELEMENT, type DashboardPayload } from '~/shared/dashboard-first-paint'

/** What the server read for a dashboard page (server/plugins/dashboard-first-paint.ts), where the app's reads find it on arrival. */
export default defineNuxtPlugin({
  enforce: 'pre',
  setup(nuxtApp) {
    const element = document.getElementById(DASHBOARD_PAYLOAD_ELEMENT)
    if (!element) return
    const { state, data } = JSON.parse(element.textContent!) as DashboardPayload
    for (const [key, value] of Object.entries(state)) useState(key, () => value)
    Object.assign(nuxtApp.payload.data, data)
  },
})
