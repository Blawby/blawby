import { reconcileAnalyticsConsent } from '~/shared/zaraz-consent-mode'

export default defineNuxtPlugin((nuxtApp) => {
  document.addEventListener('zarazConsentChoicesUpdated', () => {
    void reconcileAnalyticsConsent().catch(error => nuxtApp.callHook('vue:error', error, null, 'analytics-consent-reconciliation'))
  })
})
