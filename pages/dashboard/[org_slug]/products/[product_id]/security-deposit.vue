<template>
  <!-- The home's refundable security deposit, as Vrbo and Zillow state one on a listing: every new direct stay asks for it, and each stay keeps its own amount. -->
  <DashboardLeafPanel
    id="product-security-deposit"
    :title="$t('cms.security_deposit')"
    :lead="$t('cms.the_refundable_deposit_each_new_stay_asks_for_you_receive_keep_part')"
    desktop-cancel
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value"
    :error="p.loadError.value || p.saveError.value || ''"
    @cancel="p.revert"
    @save="p.save"
  >
    <UFormField v-if="p.product.value && !p.loadError.value" :label="$t('cms.amount_value_1', { value_1: p.currency })" :hint="$t('cms.leave_empty_for_none')">
      <UInput v-model="p.form.deposit_major" inputmode="decimal" autofocus class="w-full" data-testid="product-security-deposit" />
    </UFormField>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
onBeforeRouteLeave(() => p.revert())
</script>
