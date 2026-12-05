<template>
  <BookingScreen v-if="screen.component === 'booking'" :id="screen.id" :leaf="leaf" :index="screen.index" />
  <ClientOnly v-else-if="screen.component === 'invite'"><ExpoDashboardHost screen="form" :document-path="endpoint!" /></ClientOnly>
  <DashboardLayoutPage v-else-if="screen.component === 'layout'" :id="screen.id" :reference="{ kind: 'layout', endpoint: screen.endpoint! }" />
  <DashboardIndexPanel v-else-if="screen.component === 'insights'" :id="screen.id" :title="t('cms.performance')" fill>
    <ClientOnly>
      <ExpoDashboardHost screen="insights" :document-path="insights" class="min-h-0 flex-1" />
      <template #fallback><DashboardContentLoading :label="t('cms.insights')" /></template>
    </ClientOnly>
  </DashboardIndexPanel>
  <DashboardIndexPanel v-else-if="screen.component === 'agreement-sign'" :id="screen.id" :title="t('cms.agreement')" fill>
    <template #leading><DashboardNavbarLeading :to="route.path.replace(/\/agreement\/sign$/, '')" /></template>
    <ClientOnly>
      <ExpoDashboardHost screen="agreement_sign" :document-path="signing" class="min-h-0 flex-1" />
      <template #fallback><DashboardContentLoading :label="t('cms.agreement')" /></template>
    </ClientOnly>
  </DashboardIndexPanel>
  <CatalogScreenPage v-else :id="named(screen.id)" :index="screen.index" :column="screen.column" :name="name" :endpoint="endpoint" :org-slug="orgSlug" />
</template>

<script setup lang="ts">
import { matchedRouteKey } from 'vue-router'
import type { DashboardScreen } from '~/build/dashboard-routes'
import BookingScreen from '~/components/dashboard/BookingScreen.vue'
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import DashboardLayoutPage from '~/components/dashboard/DashboardLayoutPage.vue'
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'

// One page for every dashboard screen that is only a document: the route record names its panel and its document.
const route = useRoute()
const { t } = useI18n()
// The record this page renders for: `route.meta` is the deepest record's, so a parent pane would otherwise take its open child's screen.
const own = inject(matchedRouteKey, null)?.value
if (!own) throw new Error('A dashboard screen renders for a route record')
const screen = own.meta.dashboardScreen as DashboardScreen
const text = (key: string) => key.startsWith('cms.') ? t(key) : key
const name = screen.name ? text(screen.name) : undefined
const title = screen.title ? text(screen.title) : undefined
useSeoMeta({ ...title ? { title } : {}, robots: 'noindex, nofollow' })

const named = (template: string) => template.replace(/:(\w+)/g, (_, param) => String(route.params[param]))
const signing = computed(() => '/api/account/screen?' + new URLSearchParams({ path: route.path }))
// One screen reads the overview and every metric page; its filters are the URL's.
const insights = computed(() => {
  const { section, page } = route.params
  const query = new URLSearchParams({ org: String(route.params.org_slug) })
  for (const name of ['kind', 'location_id', 'currency', 'start_date', 'end_date']) {
    const value = route.query[name]
    if (typeof value === 'string' && value) query.set(name, value)
  }
  return `/api/dashboard/insights/${section && page ? `${String(section)}/${String(page)}` : 'overview'}?${query}`
})
const leaf = computed(() => named(screen.leaf ?? ''))
const orgSlug = screen.scope === 'account' ? undefined : String(route.params.org_slug)
const textQueries = () => Object.fromEntries(Object.entries(route.query).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
const arrival = textQueries()
// A checkout return is read as it arrived: cleaning the address must not read the document again without the outcome.
const queries = computed(() => screen.checkoutReturn ? arrival : textQueries())
const router = useRouter()
if (screen.checkoutReturn) {
  const analytics = useAnalytics()
  const organization = useDashboardOrganization().organization
  onMounted(async () => {
    const outcome = ['success', 'plan', 'canceled', 'checkout']
    if (arrival.success === 'true' && organization.value?.id) analytics.trackSubscriptionCheckoutSuccess(organization.value.id, arrival.plan)
    if (outcome.some(key => key in arrival)) await router.replace({ query: Object.fromEntries(Object.entries(route.query).filter(([key]) => !outcome.includes(key))) })
  })
}
// The team beside the invitation was read before it; every catalog screen reads again once the form closes.
const revision = useState('catalog-screen-revision', () => 0)
if (screen.component === 'invite') onBeforeUnmount(() => { revision.value++ })
const endpoint = computed(() => {
  const taken = Object.fromEntries((screen.take ?? []).flatMap((key): Array<[string, string]> => {
    if (key === '?*') return Object.entries(queries.value)
    if (key.startsWith('?')) return queries.value[key.slice(1)] === undefined ? [] : [[key.slice(1), queries.value[key.slice(1)]!]]
    const [name, param = name] = key.split('=') as [string, string?]
    if (param === '@path') return [[name, route.path]]
    if (param === '@fullpath') return [[name, route.fullPath]]
    return route.params[param] === undefined ? [] : [[name, String(route.params[param])]]
  }))
  const query = new URLSearchParams({ ...screen.with, ...taken })
  if (screen.endpoint) return query.size ? `${screen.endpoint}?${query}` : screen.endpoint
  // An account screen reads its own path, not the open child's: a parent pane is mounted beside it.
  if (screen.scope === 'account' && !screen.view) {
    const own = `/dashboard/account/${named(screen.path)}`
    return '/api/account/screen?' + new URLSearchParams({ path: own, ...typeof route.query.calendar_return === 'string' && own.startsWith('/dashboard/account/profile/calendar/') ? { calendar_return: route.query.calendar_return } : {} })
  }
  if (!screen.view) return undefined
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: orgSlug!, document: 'true', view: screen.view, ...screen.leaf ? { leaf: leaf.value } : {}, ...screen.screen ? { screen: screen.screen } : {}, ...Object.fromEntries(query) })
})

definePageMeta({
  layout: 'dashboard',
  validate: route => {
    const check = (route.meta.dashboardScreen as DashboardScreen | undefined)?.validate
    return !check || check.values.includes(String(route.params[check.param]))
  },
})
</script>
