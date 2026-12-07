import { isDashboardPath } from '~/utils/dashboard-path'

// The dashboard is the Expo app's page (server/routes/dashboard), not a Nuxt page: a link to it from a Nuxt page loads it.
export default defineNuxtRouteMiddleware((to) => {
  if (import.meta.client && isDashboardPath(to.path)) return navigateTo(to.fullPath, { external: true })
})
