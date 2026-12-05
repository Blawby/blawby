<template>
  <BookingScreen v-if="screen.component === 'booking'" :id="screen.id" :leaf="leaf" :index="screen.index" />
  <MemberAvailabilitySection v-else-if="screen.component === 'member-section'" :section="screen.section!" />
  <MemberAvailabilityLeaf v-else-if="screen.component === 'member-leaf'" :concern="String(route.params.concern)" />
  <MemberTimeOffLeaf v-else-if="screen.component === 'member-time-off'" />
  <DashboardLayoutPage v-else-if="screen.component === 'layout'" :id="screen.id" :reference="{ kind: 'layout', endpoint: screen.endpoint! }" />
  <AgreementPanel v-else-if="screen.component === 'agreement-sign'" :id="screen.id" screen="agreement_sign" :document-path="signing" :back="route.path.replace(/\/agreement\/sign$/, '')" />
  <CatalogScreenPage v-else :id="named(screen.id)" :index="screen.index" :column="screen.column" :name="name" :endpoint="endpoint" :org-slug="orgSlug" />
</template>

<script setup lang="ts">
import { matchedRouteKey } from 'vue-router'
import type { DashboardScreen } from '~/build/dashboard-routes'
import AgreementPanel from '~/components/dashboard/AgreementPanel.vue'
import BookingScreen from '~/components/dashboard/BookingScreen.vue'
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import DashboardLayoutPage from '~/components/dashboard/DashboardLayoutPage.vue'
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
const queries = computed(() => Object.fromEntries(Object.entries(route.query).filter((entry): entry is [string, string] => typeof entry[1] === 'string')))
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
