<template>
  <DashboardLeafPanel v-if="isStay" id="product-visibility" :title="$t('cms.listing_status')" :saving="p.saving.value" :disabled="p.saveDisabled.value || (!p.saveError.value && p.form.published === p.published.value)" :save-label="p.saveLabel.value" :error="p.loadError.value || p.saveError.value || (p.homeQuoteError.value ? getErrorMessage(p.homeQuoteError.value, $t('cms.the_plan_could_not_be_read')) : '')" desktop-cancel @cancel="p.revert" @save="p.save(level.to.value ?? undefined, 'publication-visibility')">
    <DashboardContentLoading v-if="p.homeQuotePending.value" :label="$t('cms.loading_home_cost')" />
    <URadioGroup
      v-if="!p.loadError.value"
      v-model="status"
      :items="[{ value: 'listed', label: $t('cms.listed'), description: $t('cms.your_listing_is_visible_on_your_website') }, { value: 'unlisted', label: $t('cms.unlisted'), description: $t('cms.your_listing_is_hidden_from_your_website') }]"
      :aria-label="$t('cms.listing_status')"
      :disabled="p.saving.value"
      variant="card"
      indicator="hidden"
      color="neutral"
      class="w-full"
    />
  </DashboardLeafPanel>
  <CatalogScreenPage v-else id="product-visibility" :endpoint="field.endpoint" :document="field.document" @saved="p.reload()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { getErrorMessage } from '~/utils/errors'

const { t } = useI18n()

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const field = useProductField(() => 'publication/visibility')
const isStay = computed(() => p.product.value?.kind === 'stay')
const screen = computed(() => p.fieldDocuments.value['publication/visibility'] ?? null)
const status = computed({
  get: () => p.form.published ? 'listed' : 'unlisted',
  set: (value: string) => { if (!p.saving.value && (value === 'listed' || value === 'unlisted')) p.form.published = value === 'listed' },
})
watchEffect(() => {
  if (p.product.value && level.mode.value !== 'yield' && (isStay.value ? !p.managesCatalog.value : !screen.value)) {
    showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
  }
})
onBeforeRouteLeave(() => { if (isStay.value) p.revert() })
</script>
