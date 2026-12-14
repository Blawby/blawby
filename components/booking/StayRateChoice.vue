<template>
  <!-- A home that offers Airbnb's non-refundable option shows both rates, each with its terms and total. -->
  <div v-if="quote?.rates" role="radiogroup" :aria-label="t('stay.cancellation_policy')" class="space-y-2" data-testid="stay-rate-choice">
    <button
      v-for="option in options" :key="option.rate" type="button" role="radio" :aria-checked="rate === option.rate" :disabled="quotePending"
      class="flex w-full items-start justify-between gap-4 rounded-xl border p-3 text-left text-sm"
      :class="rate === option.rate ? 'border-inverted' : 'border-default'" :data-testid="`stay-rate-${option.rate}`" @click="rate = option.rate"
    >
      <span><span class="block font-semibold">{{ option.label }}</span><span class="mt-0.5 block text-xs text-muted">{{ option.summary }}</span></span>
      <span class="shrink-0 font-semibold tabular-nums">{{ option.total }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import type { StayBookingController } from '~/composables/useStayBooking'
import { bookedPolicyTerms } from '~/shared/stay-cancellation'
const props = defineProps<{ controller: StayBookingController }>()
const { quote, quotePending, rate, money } = props.controller
const { t, locale } = useI18n()
const options = computed(() => (quote.value?.rates ?? []).map(option => {
  const terms = bookedPolicyTerms(option.cancellation_policy, locale.value)
  return { rate: option.rate, label: terms.label, summary: terms.summary, total: money(option.total_minor) }
}))
</script>
