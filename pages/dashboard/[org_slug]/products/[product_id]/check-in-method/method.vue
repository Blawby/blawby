<template>
  <DashboardLeafPanel
    id="product-check-in-method-choice"
    :title="$t('cms.check_in_method')"
    desktop-cancel
    :saving="p.saving.value"
    :disabled="!p.arrivalManage.value || !p.arrivalChanged(['check_in_method'])"
    :error="p.loadError.value || p.arrivalError.value || p.saveError.value || ''"
    @cancel="p.revert"
    @save="p.saveArrival(['check_in_method'], level.to.value ?? undefined)"
  >
    <URadioGroup v-if="p.arrivalDraft.value && !p.arrivalError.value" :model-value="p.arrivalDraft.value.check_in_method ?? undefined" :items="items" variant="card" indicator="hidden" :disabled="p.saving.value || !p.arrivalManage.value" :aria-label="$t('cms.check_in_method')" class="w-full" @update:model-value="choose" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { stayCheckInMethods } from '~/shared/stay-listing'
import { isStayCheckInMethod } from '~/shared/stay-arrival'
const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const items = computed(() => (Object.entries(stayCheckInMethods(registryLocale.value)).map(([value, method]) => ({ value, label: method.label, description: method.description, icon: method.icon }))))
function choose(value: unknown) {
  if (p.arrivalDraft.value && isStayCheckInMethod(value)) p.arrivalDraft.value.check_in_method = value
}
onBeforeRouteLeave(() => p.revert())
</script>
