<template>
  <!-- Shopify's local pickup: buyers collect an order free at a location that offers its items. -->
  <DashboardLeafPanel id="shipping-pickup" :title="$t('cms.local_pickup')" :lead="$t('cms.buyers_can_choose_free_pickup_at_these_locations')" :footer="false">
    <UAlert v-if="saveError" color="error" variant="soft" :description="saveError" class="mb-4" />
    <SettingRow v-for="location in locations" :key="location.id" :model-value="location.pickup_enabled" :label="location.title" :disabled="saving !== null" @update:model-value="value => setPickup(location.id, value)" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { getErrorMessage } from '~/utils/errors'
import { isRecord } from '~/utils/api-clients'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.local_pickup_blawby'), robots: 'noindex, nofollow' })

const dashboardApi = useDashboardApi()
const { data, refresh } = await useShippingSettings()
const locations = computed(() => data.value?.locations ?? [])
const saving = ref<string | null>(null)
const saveError = ref('')
async function setPickup(locationId: string, value: boolean) {
  saving.value = locationId
  saveError.value = ''
  try {
    await dashboardApi('/api/dashboard/shipping/pickup', { method: 'PUT', body: { location_id: locationId, pickup_enabled: value }, validate: (body): body is { success: true } => isRecord(body) && body.success === true })
    await refresh()
  } catch (cause) {
    saveError.value = getErrorMessage(cause, t('cms.pickup_could_not_be_saved'))
  } finally {
    saving.value = null
  }
}
</script>
