<template>
  <!-- A home that offers Airbnb's non-refundable option shows both rates, each with its terms and total. -->
  <URadioGroup
    v-if="quote?.rates" v-model="rate" :items="options" variant="card" :disabled="quotePending" :aria-label="t('stay.cancellation_policy')"
    :ui="{ fieldset: 'gap-2', item: 'rounded-xl p-3', wrapper: 'w-full' }" data-testid="stay-rate-choice"
  >
    <template #label="{ item }">
      <span class="flex w-full items-start justify-between gap-4 text-sm"><span class="font-semibold">{{ item.label }}</span><span class="shrink-0 font-semibold tabular-nums">{{ item.total }}</span></span>
    </template>
  </URadioGroup>
  <section v-else-if="policy" data-testid="stay-cancellation-policy" :aria-label="t('stay.cancellation_policy')">
    <h3 class="text-sm font-semibold">{{ policy.label }}</h3>
    <ul class="mt-1 list-disc space-y-1 pl-4 text-sm text-muted">
      <li v-for="term in policy.terms" :key="term">{{ term }}</li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import type { StayBookingController } from '~/composables/useStayBooking'
import { bookedPolicyTerms } from '~/shared/stay-cancellation'
const props = defineProps<{ controller: StayBookingController }>()
const { quote, quotePending, rate, money } = props.controller
const { t, locale } = useI18n()
const policy = computed(() => quote.value && bookedPolicyTerms(quote.value.cancellation_policy, 'guest', locale.value))
const options = computed(() => (quote.value?.rates ?? []).map(option => {
  const terms = bookedPolicyTerms(option.cancellation_policy, 'guest', locale.value)
  return { value: option.rate, label: terms.label, description: terms.summary, total: money(option.total_minor) }
}))
</script>
