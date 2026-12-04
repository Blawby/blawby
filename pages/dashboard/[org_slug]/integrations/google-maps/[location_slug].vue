<template>
  <DashboardLeafPanel
    :id="`integration-google-maps-${String(route.params.location_slug)}`"
    :title="location?.title ?? $t('cms.google_maps')"
    :saving="saving"
    :error="error"
    :footer="false"
  >
    <DashboardEmptyState
      v-if="integrations.failureCause.value"
      :failure="integrations.failureCause.value"
      :title="$t('cms.value_1_could_not_be_loaded', { value_1: $t('cms.google_maps') })"
      :description="integrations.failure.value"
      :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'soft', onClick: integrations.refresh }]"
    />
    <IntegrationPlanLock v-else-if="lockedPlan" :name="mapsName" :plan="lockedPlan" />
    <div v-if="location && (!lockedPlan || location.google_place_id)" class="space-y-6">
      <template v-if="location.google_place_id && (!searching || lockedPlan)">
        <!-- The place leads with its picture, large; a muted pin holds the footprint when it has none. -->
        <div class="overflow-hidden rounded-2xl bg-elevated ring ring-default">
          <img v-if="location.image" :src="location.image" alt="" class="aspect-[16/7] w-full object-cover">
          <div v-else class="flex aspect-[16/7] w-full items-center justify-center">
            <UIcon name="i-lucide-map-pin" class="size-10 text-dimmed" />
          </div>
        </div>

        <div class="space-y-2">
          <UBadge color="success" variant="subtle" size="lg" class="rounded-full">
            <i18n-t keypath="cms.content_1_connected_to_google_maps" scope="global"><template #content_1><span class="size-2 rounded-full bg-success" /></template></i18n-t> </UBadge>
          <p v-if="location.address" class="text-muted">{{ location.address }}</p>
          <p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            <span v-if="location.rating !== null" class="flex items-center gap-1 font-medium text-highlighted">
              <UIcon name="i-lucide-star" class="size-4 text-warning" />{{ location.rating }}
            </span>
            <span>{{ $t('cms.value_1_reviews', { value_1: location.review_count ?? 0 }) }}</span>
            <span aria-hidden="true" class="text-dimmed">|</span>
            <span>{{ location.last_synced_at ? $t('cms.updated_value_1', { value_1: new Date(location.last_synced_at).toLocaleDateString(locale, { dateStyle: 'medium' }) }) : $t('cms.not_updated_from_google_yet') }}</span>
          </p>
        </div>

        <dl v-if="location.phone || location.website_url" class="grid grid-cols-[6rem_1fr] gap-x-4 gap-y-2 border-t border-default pt-5 text-sm">
          <template v-if="location.phone">
            <dt class="text-muted">{{ $t('cms.phone') }}</dt>
            <dd class="text-highlighted">{{ formatPhone(location.phone) }}</dd>
          </template>
          <template v-if="location.website_url">
            <dt class="text-muted">{{ $t('cms.website') }}</dt>
            <dd class="min-w-0 truncate"><ULink :to="location.website_url" target="_blank" class="text-highlighted underline underline-offset-4">{{ location.website_url }}</ULink></dd>
          </template>
        </dl>

        <div v-if="!lockedPlan" class="flex flex-wrap gap-3">
          <UButton icon="i-lucide-refresh-cw" color="neutral" variant="outline" @click="confirmingReimport = true">{{ $t('cms.re_import_details_from_google_maps') }}</UButton>
          <UButton color="neutral" variant="ghost" @click="searching = true">{{ $t('cms.connect_a_different_place') }}</UButton>
        </div>
      </template>

      <!-- Picking a prediction is the confirmation: it connects that place. -->
      <UFormField v-else :label="$t('cms.find_this_location_on_google_maps')" :description="$t('cms.picking_it_connects_it_and_imports_its_address_phone_opening_hours_timezone')">
        <GooglePlacePicker :model-value="location.title" @select="connect" />
        <p v-if="saving" class="mt-2 text-sm text-muted" aria-live="polite">{{ $t('cms.connecting_to_google_maps') }}</p>
      </UFormField>
    </div>

    <UModal v-if="!lockedPlan" v-model:open="confirmingReimport" :title="$t('cms.re_import_details_from_google_maps_72a07f')">
      <template #body>
        <p class="text-sm text-default"><i18n-t keypath="cms.this_replaces_value_1_s_content_1_with_what_google_maps_has" scope="global"><template #value_1>{{ location?.title }}</template><template #content_1><strong>{{ $t('cms.address_phone_website_opening_hours_and_timezone') }}</strong></template></i18n-t></p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="confirmingReimport = false">{{ $t('cms.cancel') }}</UButton>
          <UButton :loading="saving" @click="reimport">{{ $t('cms.replace_with_google_maps_details') }}</UButton>
        </div>
      </template>
    </UModal>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import IntegrationPlanLock from '~/components/dashboard/IntegrationPlanLock.vue'
import { formatPhone } from '~/utils/phone'
import GooglePlacePicker from '~/lib/components/workspace/location/GooglePlacePicker.vue'
import type { OnboardingPlacePreview } from '~/composables/useOnboardingFlow'
import { integrationDefinition } from '~/shared/integrations'
import { integrationsKey } from '../../integrations.vue'
const { t, locale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const integrations = inject(integrationsKey)!
const mapsName = computed(() => integrationDefinition('google-maps', locale.value).name)
const lockedPlan = computed(() => integrations.lockedPlan('google-maps'))
const dashboardApi = useDashboardApi()
const level = useRouteLevel()
const location = computed(() => integrations.summary.value?.google_maps.find(candidate => candidate.slug === route.params.location_slug) ?? null)
// A location the business does not have is not a page: it 404s rather than
// drawing a leaf for it. A leaf on its way out yields and reads nothing.
watchEffect(() => {
  if (level.mode.value !== 'yield' && integrations.summary.value && !location.value) {
    showError(createError({ statusCode: 404, get statusMessage() { return t('cms.location_not_found') } }))
  }
})

const isSuccess = (value: unknown): value is { success: true } => isRecord(value) && value.success === true

const searching = ref(false)
const saving = ref(false)
const confirmingReimport = ref(false)
const error = ref('')

async function importPlace(placeId?: string) {
  if (!location.value || lockedPlan.value) return
  saving.value = true
  error.value = ''
  try {
    await dashboardApi('/api/integrations/google-places/sync', {
      method: 'POST',
      body: { organization_id: integrations.organizationId, location_id: location.value.id, ...(placeId ? { google_place_id: placeId } : {}) },
      validate: isSuccess,
    })
    searching.value = false
    confirmingReimport.value = false
    await integrations.refresh()
  } catch (cause) {
    error.value = getErrorMessage(cause, t('cms.google_maps_import_failed'))
    confirmingReimport.value = false
  } finally {
    saving.value = false
  }
}

const connect = (place: OnboardingPlacePreview) => importPlace(place.google_place_id)
const reimport = () => importPlace()
</script>
