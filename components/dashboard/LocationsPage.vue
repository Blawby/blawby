<template>
  <DashboardIndexPanel id="locations" :title="locationsLabel">
    <template #right>
      <UButton
        v-if="createPath"
        :to="createPath"
        icon="i-lucide-plus"
        color="neutral"
        variant="soft"
        square
        :aria-label="$t('cms.add_value_1', { value_1: locationNoun })"
      />
    </template>
    <DashboardEmptyState v-if="locationsError" :failure="locationsError" :title="$t('cms.could_not_load_locations')" :description="getErrorMessage(locationsError, $t('cms.locations_could_not_be_loaded'))" />
    <DashboardContentLoading v-else-if="locationsPending && !locations.length" :label="$t('cms.loading_value_1', { value_1: locationsLabel.toLowerCase() })" />
    <DashboardEmptyState illustration="/images/empty-states/locations.webp"
      v-else-if="!locations.length"
      icon="i-lucide-map-pin"
      :title="$t('cms.no_value_1_yet', { value_1: locationsLabel.toLowerCase() })"
      :actions="createPath ? [{ label: $t('cms.add_your_first_value_1', { value_1: locationNoun }), icon: 'i-lucide-plus', to: createPath }] : undefined"
    />

    <DashboardOrganizationLocationSelector
      v-else
      :items="tiles"
      :missing-image-label="$t('cms.no_hero_photo')"
      :missing-image-hint="$t('cms.add_one_under_this_location_s_media')"
    />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardOrganizationLocationSelector, { type OrganizationLocationSelectorItem } from '~/components/dashboard/OrganizationLocationSelector.vue'
import { getErrorMessage } from '~/utils/errors'
import { locationIndexTitle } from '~/utils/workspace-description'
import { isLegalPractice } from '~/utils/site-routing'
const { t, locale } = useI18n()


const route = useRoute()
const { organization, organizationPaths } = useDashboardOrganization()
const orgSlug = computed(() => String(route.params.org_slug || ''))
const level = useRouteLevel()
const { index, locations, error: locationsError, pending: locationsPending } = await useOrganizationLocations({ enabled: () => level.mode.value !== 'yield' })
const locationsLabel = computed(() => index.value?.title ?? locationIndexTitle(organization.value?.vertical ?? null, locale.value))
const locationNoun = computed(() => isLegalPractice(organization.value?.vertical) ? t('cms.office_5cc3f8') : t('cms.location_e6eaea'))
const createPath = computed(() => !locationsError.value && index.value?.can_create ? organizationPaths.value?.newLocation : undefined)

/**
 * A location is identified by where it is, so the tile carries its address
 * and its own hero photograph. The name belongs under the tile, in text.
 */
const tiles = computed<OrganizationLocationSelectorItem[]>(() => locations.value.map((location) => {
  const lines = location.address?.addressLines?.filter(line => line.trim()) ?? []
  return {
    id: location.id,
    label: location.title,
    imageUrl: location.picture_url,
    eyebrow: '',
    get summary() { return lines.length ? lines.join(', ') : t('cms.address_not_set') },
    to: `/dashboard/${orgSlug.value}/locations/${location.slug}`,
  }
}))

useSeoMeta({ title: () => `${locationsLabel.value} | Blawby`, robots: 'noindex, nofollow' })
</script>
