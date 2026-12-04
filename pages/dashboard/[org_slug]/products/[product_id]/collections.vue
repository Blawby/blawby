<template>
  <DashboardIndexPanel id="product-collections" :title="screen?.title ?? ''" column="leaf">
    <UAlert v-if="failure" class="mb-6" color="error" variant="soft" :description="failure" />
    <DashboardContentLoading v-else-if="p.loadPending.value && !screen" />
    <DashboardScreenDocument v-else-if="screen" ref="editor" :document="screen" :reload-on-save="p.reload" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })
const { t } = useI18n()
const p = inject(productEditorKey)!
const editor = useTemplateRef('editor')
const screen = computed(() => p.fieldDocuments.value.collections)
const failure = computed(() => p.loadError.value || (!p.loadPending.value && p.product.value && !screen.value ? t('cms.the_collections_could_not_be_loaded') : null))
onBeforeRouteLeave(() => !editor.value?.saving)
onBeforeRouteUpdate(() => !editor.value?.saving)
</script>
