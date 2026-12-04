<template>
  <DashboardLeafPanel id="product-internal-name" :title="$t('cms.internal_name')" :lead="$t('cms.a_short_name_for_your_team_used_in_your_calendar_reservations_and')" :saving="p.saving.value" :disabled="p.saveDisabled.value" :error="p.loadError.value || p.saveError.value || ''" @cancel="p.revert" @save="p.save">
    <UInput v-if="p.product.value?.stay" v-model="p.form.internal_name" :aria-label="$t('cms.internal_name')" maxlength="240" autofocus class="w-full" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
</script>
