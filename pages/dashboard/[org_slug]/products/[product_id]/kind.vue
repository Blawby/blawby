<template>
  <DashboardLeafPanel id="product-kind" :title="$t('cms.type')" :lead="$t('cms.choose_what_customers_are_buying_each_type_has_its_own_useful_details')" :desktop-cancel="!p.isNew.value" :saving="p.saving.value" :disabled="p.saveDisabled.value" :save-label="p.saveLabel.value" :error="p.loadError.value || p.saveError.value || ''" @cancel="p.revert" @save="p.save">
    <URadioGroup v-if="p.isNew.value || p.product.value" v-model="selectedKind" :items="items" variant="card" indicator="hidden" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { editableProductKinds, productKindLabels, PRODUCT_KIND_ICONS } from '~/shared/product-details'
const { locale: registryLocale } = useI18n()

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
// A place to stay keeps its kind, and nothing else becomes one: its location and
// stays are held by the kind, so the choice is made once, when it is created.
// The server refuses either change, so neither is offered.
const items = computed(() => editableProductKinds(p.product.value?.kind).map(value => ({ value, label: productKindLabels(registryLocale.value)[value], icon: PRODUCT_KIND_ICONS[value] })))
const selectedKind = computed({
  get: () => p.form.kind || undefined,
  set: val => { p.form.kind = val ?? '' },
})
</script>
