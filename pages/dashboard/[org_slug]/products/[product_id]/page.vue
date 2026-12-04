<template>
  <!--
    Page content for a service that has no page yet. A page is edited in one
    place, Pages; once this product has one, its Page content row opens it
    there. Nothing is created by opening this.
  -->
  <DashboardIndexPanel id="product-page" :title="p.sectionLabels['page']">
    <DashboardEmptyState v-if="p.loadError.value" :failure="p.loadError.value" :title="$t('cms.page_could_not_be_loaded')" :description="p.loadError.value" />
    <DashboardContentLoading v-else-if="p.loadPending.value && !p.product.value" :label="$t('cms.loading_page')" />
    <DashboardEmptyState
      v-else-if="p.product.value?.page"
      illustration="/images/empty-states/pages.webp"
      :title="p.product.value.page.title"
      :actions="[{ label: $t('cms.edit_page_content'), to: `/dashboard/${String(route.params.org_slug)}/website/pages/${encodeURIComponent(p.product.value.page.id)}` }]"
    />
    <DashboardEmptyState
      v-else-if="p.product.value"
      illustration="/images/empty-states/pages.webp"
      :title="$t('cms.no_page')"
      :actions="[{ label: $t('cms.create_page'), icon: 'i-lucide-plus', loading: p.saving.value, onClick: p.createPage }]"
    >
      <template #footer><UAlert v-if="p.saveError.value" class="text-left" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="p.saveError.value" /></template>
    </DashboardEmptyState>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const route = useRoute()
</script>
