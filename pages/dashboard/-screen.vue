<template>
  <BookingScreen v-if="screen.component === 'booking'" :id="screen.id" :leaf="leaf" :index="screen.index" />
  <MemberAvailabilitySection v-else-if="screen.component === 'member-section'" :section="screen.section!" />
  <MemberAvailabilityLeaf v-else-if="screen.component === 'member-leaf'" :concern="String(route.params.concern)" />
  <MemberTimeOffLeaf v-else-if="screen.component === 'member-time-off'" />
  <DashboardIndexPanel v-else-if="screen.component === 'members'" :id="screen.id" :title="t('cms.team')"><OrganizationMembersList /></DashboardIndexPanel>
  <MemberAvailabilityIndex v-else-if="screen.component === 'member'" :key="`${organizationId}:${route.params.member_id}`" :organization-id="organizationId" :member-id="String(route.params.member_id)" admin />
  <ClientOnly v-else-if="screen.component === 'invite'"><ExpoDashboardHost screen="form" :document-path="endpoint!" /></ClientOnly>
  <DashboardLayoutPage v-else-if="screen.component === 'layout'" :id="screen.id" :reference="{ kind: 'layout', endpoint: screen.endpoint! }" />
  <AgreementPanel v-else-if="screen.component === 'agreement-sign'" :id="screen.id" screen="agreement_sign" :document-path="signing" :back="route.path.replace(/\/agreement\/sign$/, '')" />
  <CatalogScreenPage v-else :id="named(screen.id)" :index="screen.index" :column="screen.column" :name="name" :endpoint="endpoint" :org-slug="orgSlug" />
</template>

<script setup lang="ts">
import { matchedRouteKey } from 'vue-router'
import OrganizationMembersList from '~/components/dashboard/OrganizationMembersList.vue'
import { organizationMembersKey } from '~/utils/organization-members'
import type { DashboardScreen } from '~/build/dashboard-routes'
import AgreementPanel from '~/components/dashboard/AgreementPanel.vue'
import BookingScreen from '~/components/dashboard/BookingScreen.vue'
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import DashboardLayoutPage from '~/components/dashboard/DashboardLayoutPage.vue'
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import MemberAvailabilityIndex from '~/components/dashboard/MemberAvailabilityIndex.vue'
import MemberAvailabilityLeaf from '~/components/dashboard/MemberAvailabilityLeaf.vue'
import MemberAvailabilitySection from '~/components/dashboard/MemberAvailabilitySection.vue'
import MemberTimeOffLeaf from '~/components/dashboard/MemberTimeOffLeaf.vue'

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
const leaf = computed(() => named(screen.leaf ?? ''))
const orgSlug = screen.scope === 'account' ? undefined : String(route.params.org_slug)
const textQueries = () => Object.fromEntries(Object.entries(route.query).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
const arrival = textQueries()
// A checkout return is read as it arrived: cleaning the address must not read the document again without the outcome.
const queries = computed(() => screen.checkoutReturn ? arrival : textQueries())
const organizationId = screen.component === 'member' ? useDashboardOrganizationId() : ''
const app = useNuxtApp()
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
// The roster beside the invitation was read before it; read it again once the form closes.
if (screen.component === 'invite') onBeforeUnmount(() => { void app.runWithContext(() => refreshNuxtData(organizationMembersKey(String(route.params.org_slug)))) })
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
