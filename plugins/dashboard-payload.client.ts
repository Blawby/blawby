import { DASHBOARD_PAYLOAD_ELEMENT } from '~/shared/dashboard-first-paint'

/** The payload data the server read for a dashboard page (server/plugins/dashboard-first-paint.ts), where the page's reads find it on arrival. */
export default defineNuxtPlugin({
  enforce: 'pre',
  setup(nuxtApp) {
    const element = document.getElementById(DASHBOARD_PAYLOAD_ELEMENT)
    if (element) Object.assign(nuxtApp.payload.data, JSON.parse(element.textContent!))
  },
})
