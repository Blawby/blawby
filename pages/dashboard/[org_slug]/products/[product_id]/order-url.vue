<template>
  <DashboardLeafPanel
    id="product-order-url"
    :desktop-cancel="!p.isNew.value"
    :title="p.sectionLabels['order-url']"
    :lead="$t('cms.customers_continue_to_this_website_to_order_or_book_adding_a_link')"
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value"
    :save-label="p.saveLabel.value"
    :error="p.loadError.value || p.saveError.value || p.photoError.value || ''"
    @cancel="p.revert"
    @save="p.save"
  >
    <template v-if="p.isNew.value || p.product.value">
      <UFormField :label="$t('cms.website_address')" :hint="$t('cms.optional')">
        <UInput v-model="p.form.order_url" type="url" :placeholder="$t('cms.https')" class="w-full" />
      </UFormField>
    </template>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
</script>
