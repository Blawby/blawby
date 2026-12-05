<template>
  <div class="mt-5">
    <div v-for="line in lines" :key="line.id" class="mt-4">
      <p class="text-sm font-medium text-highlighted">{{ line.label }}</p>
      <p class="mt-1 text-sm text-muted">{{ line.amount }}</p>
      <p v-if="line.detail" class="mt-1 text-sm text-muted"
        :data-payment-surcharge="line.id === 'amount-paid' ? '' : undefined">{{ line.detail }}</p>
    </div>
    <div class="mt-4">
      <NuxtLink v-if="payment.receipt_url" :to="payment.receipt_url" target="_blank" rel="noopener noreferrer" class="flex items-center gap-3 py-2.5 text-sm text-highlighted">
        <UIcon name="i-lucide-receipt" class="size-4 shrink-0 text-highlighted" />
        <span class="min-w-0 flex-1 text-sm font-medium text-highlighted">{{ paymentReceiptLabel(presentationLocale) }}</span>
        <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-muted" />
      </NuxtLink>
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { paymentReceiptLabel, paymentDisplayLines, type PaymentDisplay, type PaymentRefundDisplay } from '~/shared/payment-display'

const { locale: presentationLocale } = useI18n()
const props = withDefaults(defineProps<{ payment: PaymentDisplay; refunds?: PaymentRefundDisplay[] }>(), { refunds: () => [] })
const lines = computed(() => paymentDisplayLines(props.payment, props.refunds, presentationLocale.value))
</script>
