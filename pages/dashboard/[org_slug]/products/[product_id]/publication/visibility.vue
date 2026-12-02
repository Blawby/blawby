<template>
  <DashboardLeafPanel id="product-visibility" :title="isStay ? $t('cms.listing_status') : $t('cms.status')" :lead="isStay ? undefined : $t('cms.choose_whether_value_1_can_see_this_offering_on_your_website', { value_1: legal ? $t('cms.clients_8f4d90') : $t('cms.customers_21eb21') })" :saving="p.saving.value" :disabled="p.saveDisabled.value || (!p.saveError.value && p.form.published === p.published.value)" :save-label="p.saveLabel.value" :error="p.loadError.value || p.saveError.value || (p.homeQuoteError.value ? getErrorMessage(p.homeQuoteError.value, $t('cms.the_plan_could_not_be_read')) : '')" :desktop-cancel="isStay" @cancel="p.revert" @save="p.save(level.to.value ?? undefined, 'publication-visibility')">
    <DashboardContentLoading v-if="p.homeQuotePending.value" :label="$t('cms.loading_home_cost')" />
    <URadioGroup
      v-if="isStay && !p.loadError.value"
      v-model="status"
      :items="[{ value: 'listed', label: $t('cms.listed'), description: $t('cms.your_listing_is_visible_on_your_website') }, { value: 'unlisted', label: $t('cms.unlisted'), description: $t('cms.your_listing_is_hidden_from_your_website') }]"
      :aria-label="$t('cms.listing_status')"
      :disabled="p.saving.value"
      variant="card"
      indicator="hidden"
      color="neutral"
      class="w-full"
    />
    <SettingRow v-else-if="p.product.value && !p.loadError.value" v-model="p.form.published" :label="$t('cms.published')" :description="$t('cms.value_1_can_find_this_offering_on_your_website', { value_1: legal ? $t('cms.clients') : $t('cms.customers') })" :disabled="p.saving.value" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const isStay = computed(() => p.product.value?.kind === 'stay')
const legal = computed(() => p.product.value?.kind === 'service')
const status = computed({
  get: () => p.form.published ? 'listed' : 'unlisted',
  set: (value: string) => { if (!p.saving.value && (value === 'listed' || value === 'unlisted')) p.form.published = value === 'listed' },
})
watchEffect(() => {
  if (p.product.value && level.mode.value !== 'yield' && !p.managesCatalog.value) {
    showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
  }
})
onBeforeRouteLeave(() => p.revert())
</script>
