<template>
  <!--
    Catalog is where everything the business offers is found, as Airbnb's Your
    listings: kind pills, then one card per thing. A menu is one card per
    location, opening that location's menu, so the locations need no filter of
    their own; every other offering is its own card, opening the one Product editor.
  -->
  <DashboardIndexPanel id="catalog" :title="$t('cms.catalog')">
    <template #right>
      <div class="flex items-center gap-2">
      <UButton v-if="canCreate" :to="newProductTo" icon="i-lucide-plus" color="neutral" variant="soft" square :aria-label="$t('cms.add')" data-testid="catalog-add" />
      <UButton v-if="catalog?.settings" :to="catalog.settings.to" icon="i-lucide-settings" color="neutral" variant="soft" square :aria-label="catalog.settings.label" data-testid="catalog-settings" />
      </div>
    </template>

    <DashboardEmptyState v-if="loadError" :failure="catalogError" :title="$t('cms.catalog_could_not_be_loaded')" :description="loadError" />
    <template v-else>
      <DashboardFilterPills id="catalog-kind" v-model="kind" :label="$t('cms.kind')" :items="kindFilters" class="mb-8" />
      <UButton v-if="kind === 'stay' && setup?.resume_home_setup && !firstHomeSetup" :to="setup.resume_home_setup.to" color="neutral" variant="outline" class="mb-6" :label="setup.resume_home_setup.label" />
      <section v-if="showFirstHomeSetup && firstHomeSetup" class="mx-auto max-w-2xl space-y-5" data-testid="first-home-setup">
        <h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">{{ firstHomeSetup.title }}</h2>
        <div class="grid gap-3 sm:grid-cols-2">
          <DashboardSurface
            v-for="choice in firstHomeChoices"
            :key="choice.to"
            :as="NuxtLink"
            :presentation="dashboardPresentation"
            :to="choice.to"
            class="flex flex-col gap-4"
          >
            <UIcon :name="choice.icon" class="size-7" aria-hidden="true" />
            <div>
              <span class="block font-semibold">{{ choice.label }}</span>
              <span class="mt-1 block text-sm text-muted">{{ choice.detail }}</span>
            </div>
          </DashboardSurface>
        </div>
      </section>
      <ul v-if="readonlyRows.length" class="divide-y divide-default">
        <li v-for="row in readonlyRows" :key="row.id" class="py-4">
          <p class="font-semibold">{{ row.label }}</p>
          <p v-if="row.summary" class="mt-1 text-sm text-muted">{{ row.summary }}</p>
        </li>
      </ul>
      <OrganizationLocationSelector
        v-if="items.length"
        :items="items"
        :active-item="level.child.value"
        :label-heading-level="2"
        :missing-image-label="$t('cms.no_photo_a13be0')"
        :missing-image-hint="$t('cms.add_one_in_this_item_s_photo_editor')"
        data-testid="catalog-grid"
      />
      <DashboardEmptyState v-else-if="catalogStatus === 'success' && !readonlyRows.length" :illustration="emptyIllustration" :title="$t('cms.no_value_1_yet', { value_1: activeFilterLabel.toLowerCase() })" />
    </template>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import OrganizationLocationSelector, { type OrganizationLocationSelectorItem } from '~/components/dashboard/OrganizationLocationSelector.vue'
import type { CatalogScreen } from '~/shared/catalog-screen'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()

const NuxtLink = resolveComponent('NuxtLink')

interface CatalogView {
  screen: CatalogScreen
  kind: string
  filters: Array<{ value: string; label: string }>
  can_create: boolean
  has_stays: boolean
  settings: { label: string; to: string } | null
  listing_context: { first_home_setup: FirstHomeSetup | null; resume_home_setup: HomeSetupAction | null } | null
}
function isCatalogView(value: unknown): value is CatalogView {
  return isRecord(value) && isRecord(value.screen) && Array.isArray(value.screen.rows) && Array.isArray(value.filters)
    && typeof value.kind === 'string' && typeof value.can_create === 'boolean' && typeof value.has_stays === 'boolean'
    && (value.settings === null || isRecord(value.settings) && typeof value.settings.label === 'string' && typeof value.settings.to === 'string')
    && (value.listing_context === null || isRecord(value.listing_context)
      && (value.listing_context.resume_home_setup === null || isHomeSetupAction(value.listing_context.resume_home_setup))
      && (value.listing_context.first_home_setup === null || isRecord(value.listing_context.first_home_setup) && typeof value.listing_context.first_home_setup.title === 'string'
        && isHomeSetupAction(value.listing_context.first_home_setup.manual) && isRecord(value.listing_context.first_home_setup.airbnb)
        && typeof value.listing_context.first_home_setup.airbnb.can_connect === 'boolean' && isHomeSetupAction(value.listing_context.first_home_setup.airbnb)))
}

const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const organizationId = useDashboardOrganizationId()
const { organization } = useDashboardOrganization()
const dashboardApi = useDashboardApi()
const kind = computed({
  get: () => typeof route.query.kind === 'string' ? route.query.kind : 'all',
  set: (value: string) => void navigateTo({ path: level.path.value, query: { ...route.query, kind: value === 'all' ? undefined : value } }),
})
const { data: catalog, error: catalogError, status: catalogStatus } = await useAsyncData(
  () => `dashboard-catalog:${organizationId}:${kind.value}${level.mode.value === 'yield' ? ':hidden' : ''}`,
  async () => {
    if (level.mode.value === 'yield') return null
    if (import.meta.server) {
      const scope = useDashboardRouteScope().value
      if (!scope) throw createError({ statusCode: 400, get statusMessage() { return t('cms.catalog_organization_is_required') } })
      const provider = useRequestEvent()?.context.dashboardDocumentProvider as { catalog: (orgSlug: string) => Promise<unknown> } | undefined
      const payload = await provider?.catalog(scope.orgSlug)
      if (!isCatalogView(payload)) throw createError({ statusCode: 502, get statusMessage() { return t('cms.invalid_dashboard_catalog') } })
      return payload
    }
    return dashboardApi('/api/dashboard/catalog', { query: { kind: kind.value }, validate: isCatalogView })
  },
)
const loadError = computed(() => catalogError.value ? getErrorMessage(catalogError.value, t('cms.the_catalog_could_not_be_loaded')) : null)
const kindFilters = computed(() => catalog.value?.filters ?? [])
const canCreate = computed(() => catalog.value?.can_create === true)
const newProductTo = computed(() => router.resolve({ path: `${level.path.value}/new`, query: kind.value === 'all' ? {} : { kind: kind.value === 'menu' ? 'dish' : kind.value } }).fullPath)
const emptyIllustration = computed(() => {
  switch (catalog.value?.kind) {
    case 'stay': return '/images/empty-states/homes.webp'
    case 'service': return '/images/empty-states/practice-areas.webp'
    case 'menu':
    case 'dish':
    case 'table': return '/images/empty-states/menu.webp'
    case 'experience':
    case 'class': return '/images/empty-states/calendar.webp'
    case 'membership': return '/images/empty-states/memberships.webp'
    default: return '/images/empty-states/collections.webp'
  }
})
const activeFilterLabel = computed(() => catalog.value?.filters.find(item => item.value === catalog.value?.kind)?.label ?? t('cms.offerings'))
const readonlyRows = computed(() => (catalog.value?.screen.rows ?? []).filter(row => !row.to && !row.native))
const items = computed<OrganizationLocationSelectorItem[]>(() => (catalog.value?.screen.rows ?? []).filter(row => row.to || row.native).map(row => {
  if (!row.to) throw new Error(t('cms.the_catalog_row_has_no_dashboard_destination'))
  return { id: row.id, label: row.label, imageUrl: row.image ?? null, eyebrow: row.eyebrow ?? '', summary: row.summary ?? '', to: row.to }
}))

interface HomeSetupAction { label: string; detail: string; to: string }
interface FirstHomeSetup { title: string; manual: HomeSetupAction; airbnb: HomeSetupAction & { can_connect: boolean } }

function isHomeSetupAction(value: unknown): value is HomeSetupAction {
  return isRecord(value) && typeof value.label === 'string' && typeof value.detail === 'string'
    && typeof value.to === 'string' && value.to.startsWith('/dashboard/')
}

const showFirstHomeSetup = computed(() => canCreate.value && organization.value?.vertical === 'lodging' && catalog.value?.has_stays === false
  && (kind.value === 'stay' || (kind.value === 'all' && items.value.length === 0)))
const setup = computed(() => catalog.value?.listing_context)
const firstHomeSetup = computed(() => setup.value?.first_home_setup)
const firstHomeChoices = computed(() => firstHomeSetup.value ? [
  { ...firstHomeSetup.value.manual, icon: 'i-lucide-house-plus' },
  { ...firstHomeSetup.value.airbnb, icon: 'i-simple-icons-airbnb' },
] : [])

useSeoMeta({ title: () => t('cms.catalog_blawby_dashboard'), robots: 'noindex, nofollow' })
</script>
