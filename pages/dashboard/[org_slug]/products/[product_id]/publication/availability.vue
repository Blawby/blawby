<template>
  <DashboardLeafPanel id="product-availability" :title="label" :lead="legal ? $t('cms.your_page_can_stay_visible_while_consultation_requests_are_paused') : p.bookingOffering.value ? $t('cms.your_page_can_stay_visible_while_bookings_are_paused') : $t('cms.your_page_can_stay_visible_while_orders_are_paused')" :saving="p.saving.value" :disabled="p.saveDisabled.value || (!p.saveError.value && p.form.active === p.product.value?.active)" :save-label="p.saveLabel.value" :error="p.loadError.value || p.saveError.value || (p.homeQuoteError.value ? getErrorMessage(p.homeQuoteError.value, $t('cms.the_plan_could_not_be_read')) : '')" :desktop-cancel="p.product.value?.kind === 'stay'" @cancel="p.revert" @save="p.save(level.to.value ?? undefined, 'publication-availability')">
    <DashboardContentLoading v-if="p.homeQuotePending.value" :label="$t('cms.loading_home_cost')" />
    <SettingRow v-if="p.product.value && !p.loadError.value" v-model="p.form.active" :label="label" :disabled="p.saving.value" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const legal = computed(() => p.product.value?.kind === 'service')
const label = computed(() => legal.value ? t('cms.accept_consultation_requests') : p.bookingOffering.value ? t('cms.accept_bookings') : t('cms.accept_orders'))
watchEffect(() => {
  if (legal.value && !p.loadError.value && !p.product.value?.booking) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
onBeforeRouteLeave(() => p.revert())
</script>
