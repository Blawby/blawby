<template>
  <!-- The refundable deposit, a line of its own beside the price and never part of its total: the guest pays it to the business. -->
  <div class="text-sm" data-testid="booking-deposit">
    <p class="flex justify-between gap-4 text-default">
      <span>{{ t(depositLabelKey(kind)) }}</span>
      <span class="tabular-nums">{{ amount }}</span>
    </p>
    <p class="mt-1 text-xs text-muted">{{ t(depositTermsKey(kind)) }}</p>
  </div>
</template>

<script setup lang="ts">
import { depositLabelKey, depositTermsKey } from '~/shared/deposits'
import type { ProductKind } from '~/shared/product-details'

defineProps<{ kind: ProductKind; amount: string }>()
const { t } = useI18n()
</script>
