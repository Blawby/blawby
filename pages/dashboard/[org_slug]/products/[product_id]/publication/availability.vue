<template>
  <DashboardLeafPanel v-if="isStay" id="product-availability" :title="$t('cms.accept_bookings')" :lead="$t('cms.your_page_can_stay_visible_while_bookings_are_paused')" :saving="p.saving.value" :disabled="p.saveDisabled.value || (!p.saveError.value && p.form.active === p.product.value?.active)" :save-label="p.saveLabel.value" :error="p.loadError.value || p.saveError.value || (p.homeQuoteError.value ? getErrorMessage(p.homeQuoteError.value, $t('cms.the_plan_could_not_be_read')) : '')" desktop-cancel @cancel="p.revert" @save="p.save(level.to.value ?? undefined, 'publication-availability')">
    <DashboardContentLoading v-if="p.homeQuotePending.value" :label="$t('cms.loading_home_cost')" />
    <SettingRow v-if="p.product.value && !p.loadError.value" v-model="p.form.active" :label="$t('cms.accept_bookings')" :disabled="p.saving.value" />
  </DashboardLeafPanel>
  <CatalogScreenPage v-else id="product-availability" :endpoint="field.endpoint" :document="field.document" @saved="p.reload()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { getErrorMessage } from '~/utils/errors'

const { t } = useI18n()

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const field = useProductField(() => 'publication/availability')
const isStay = computed(() => p.product.value?.kind === 'stay')
const screen = computed(() => p.fieldDocuments.value['publication/availability'] ?? null)
watchEffect(() => {
  if (!isStay.value && p.product.value && !p.loadError.value && !screen.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
onBeforeRouteLeave(() => { if (isStay.value) p.revert() })
</script>
