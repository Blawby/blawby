import { isDashboardPath } from '~/utils/dashboard-path'

// The dashboard is the Expo app's page (server/routes/dashboard), not a Nuxt page: a link to it from a Nuxt page loads it. A dashboard address
// Nuxt drew itself is its error page, which stays.
export default defineNuxtRouteMiddleware((to) => {
  if (import.meta.client && !useNuxtApp().isHydrating && isDashboardPath(to.path)) return navigateTo(to.fullPath, { external: true })
})
