<template>
  <div>
    <!-- Vue owns the container; React owns its children. -->
    <div ref="surface" class="dashboard-shell" />
    <ExpoDashboardHost v-if="surface" :mount-target="surface" :url="url" :levels="levels" :first="first" />
  </div>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import { dashboardRedirect, resolveDashboardLevels } from '~/shared/dashboard-route'
import { FIRST_PAINT_KEY, type DashboardFirstPaint } from '~/shared/dashboard-first-paint'
import { authClient } from '~/lib/auth-client'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'

/**
 * Every dashboard URL. The shared route tables resolve it to its panes and the Expo dashboard draws them with the workspace's tabs, on the web as in
 * the apps; this page is the web host: it hands the browser's session, router and device to the shell, and the first paint the server read for the
 * URL (server/plugins/dashboard-first-paint.ts).
 */
definePageMeta({
  layout: 'dashboard',
  // One shell for every URL: a navigation changes what it is given, not the page.
  key: 'dashboard',
  middleware: [async (to, from) => {
    // The awaits below leave Nuxt's context; the not-found answer is given inside it.
    const nuxtApp = useNuxtApp()
    const panel = to.path.replace(/\/+$/, '').split('/').slice(3).join('/')
    const slug = dashboardOrganizationSlug(to.path)
    const redirect = slug && dashboardRedirect(to.fullPath.split('#')[0]!)
    if (redirect) return { path: redirect.split('?')[0], query: to.query, hash: to.hash, replace: true }
    // A navigation into a business completes once its context has answered: the screen being left stays up, and nothing of the new one is drawn
    // with the last business's context or none. A failed read still completes it; the shell says why.
    let organizationId: string | undefined
    if (slug) {
      const context = useDashboardContext({ orgSlug: slug })
      // Entering a business reads its context afresh; moving within it keeps what is held.
      const entering = dashboardOrganizationSlug(from.path) !== slug && !nuxtApp.isHydrating && context.status.value !== 'pending'
      if (entering) await context.refresh()
      else await context
      organizationId = context.data.value?.organization.id
      // A transaction is a record the business already has a screen for: the visit it paid for, or the purchase itself.
      const payment = /^earnings\/transactions\/([^/]+)$/.exec(panel)
      if (payment) {
        const destination = await dashboardFetch('/api/dashboard/payments', { orgSlug: slug }, {
          query: { view: 'destination', payment_id: decodeURIComponent(payment[1]!) },
          validate: (value: unknown): value is { to: string } => isRecord(value) && typeof value.to === 'string',
        })
        const record = new URL(destination.to, 'https://dashboard.local')
        return { path: record.pathname, query: Object.fromEntries(record.searchParams), hash: record.hash, replace: true }
      }
    }
    // The product editor is addressed by the business id; without a context the shell reports that, not a missing page.
    if (!resolveDashboardLevels(to.fullPath.split('#')[0]!, organizationId ?? 'unread').length) return nuxtApp.runWithContext(() => abortNavigation(createError({ statusCode: 404, statusMessage: `Page not found: ${to.path}`, fatal: true })))
  }],
})

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const dashboard = useDashboardOrganization()
const surface = useTemplateRef<HTMLElement>('surface')
const address = () => route.fullPath.split('#')[0]!
const resolve = (url: string) => dashboardOrganizationSlug(url.split('?')[0]!) && !dashboard.state.value ? [] : resolveDashboardLevels(url, dashboard.organizationId.value ?? undefined)

// A provider's checkout returns with its outcome in the query. Its screen keeps reading the URL it arrived at while the address is cleaned of the outcome.
const OUTCOME = ['success', 'plan', 'canceled', 'checkout']
const arrival = resolve(address()).find(level => level.checkoutReturn && OUTCOME.some(key => key in route.query))
const arrivalQuery = { ...route.query }
const url = computed(address)
const levels = computed(() => resolve(url.value).map(level => level.checkoutReturn && arrival?.path === level.path ? arrival : level))
if (arrival) {
  const analytics = useAnalytics()
  onMounted(async () => {
    const id = dashboard.organizationId.value
    if (arrivalQuery.success === 'true' && id) analytics.trackSubscriptionCheckoutSuccess(id, typeof arrivalQuery.plan === 'string' ? arrivalQuery.plan : undefined)
    await router.replace({ query: Object.fromEntries(Object.entries(route.query).filter(([key]) => !OUTCOME.includes(key))) })
  })
}

useSeoMeta({
  title: () => {
    const title = levels.value.at(-1)?.title
    return title?.startsWith('cms.') ? t(title) : title
  },
  robots: 'noindex, nofollow',
})

// The first paint is the arrival's: what the server read for the URL the page was loaded at. The browser starts from the session it read, so
// the shell draws without asking Better Auth for it again.
const nuxtApp = useNuxtApp()
const first = nuxtApp.isHydrating ? nuxtApp.payload.data[FIRST_PAINT_KEY] as DashboardFirstPaint | undefined : undefined
if (first?.session) authClient.hydrateSession(first.session as Parameters<typeof authClient.hydrateSession>[0])
</script>
