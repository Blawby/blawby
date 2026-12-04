<template>
  <div class="my-12 w-full rounded-2xl border border-default bg-elevated p-6 shadow-sm sm:p-10">
    <h3 class="mb-3 text-center text-3xl font-semibold text-highlighted">{{ title ?? t('cms.calculate_rate') }}</h3>
    <p class="mx-auto mb-8 max-w-2xl text-center text-muted">{{ description ?? t('cms.estimate_rate_description') }}</p>

    <div class="grid grid-cols-1 gap-10 lg:grid-cols-2">
      <div class="space-y-6">
        <fieldset>
          <legend class="mb-2 flex w-full items-baseline justify-between gap-4 text-sm font-semibold text-[var(--tenant-primary,var(--ui-text-highlighted))]">
            <span>{{ t('cms.household_size') }}</span><span class="text-xs font-normal text-muted">{{ t('cms.household_dependents') }}</span>
          </legend>
          <div class="grid grid-cols-4 gap-2 sm:grid-cols-8">
            <label v-for="size in 8" :key="size" class="cursor-pointer">
              <input v-model.number="householdSize" type="radio" name="household-size" :value="size" class="peer sr-only">
              <span class="flex aspect-square items-center justify-center rounded-lg text-lg font-semibold ring-1 ring-default transition peer-checked:bg-[var(--tenant-accent,var(--ui-primary))] peer-checked:text-on-primary peer-checked:ring-[var(--tenant-accent,var(--ui-primary))] peer-focus-visible:ring-2 peer-focus-visible:ring-primary">{{ size }}</span>
            </label>
          </div>
        </fieldset>

        <div>
          <div class="mb-2 flex items-baseline justify-between gap-4">
            <label for="tenant-income" class="text-sm font-semibold text-[var(--tenant-primary,var(--ui-text-highlighted))]">{{ t('cms.household_income') }}</label>
            <div class="flex rounded-md bg-muted p-1 text-xs font-medium" :aria-label="t('cms.income_period')">
              <button v-for="option in ['annual', 'monthly'] as const" :key="option" type="button" class="rounded px-2 py-1 capitalize cursor-pointer" :class="period === option ? 'bg-elevated text-highlighted shadow' : 'text-muted'" @click="period = option">{{ option === 'annual' ? t('cms.annual') : t('stay.monthly') }}</button>
            </div>
          </div>
          <UInputNumber id="tenant-income" v-model.optional="income" :locale="locale" :min="0" :step="0.01" :step-snapping="false" :increment="false" :decrement="false" :disable-wheel-change="true" :format-options="{ style: 'currency', currency: 'USD', currencyDisplay: 'code' }" :placeholder="money(0)" autocomplete="off" size="xl" class="w-full" />
        </div>
      </div>

      <div class="flex flex-col justify-center rounded-xl border border-muted bg-[var(--tenant-primary-100,var(--ui-bg-muted))] p-6">
        <h4 class="mb-1 text-lg font-semibold text-[var(--tenant-primary,var(--ui-text-highlighted))]">{{ t('cms.estimated_hourly_rate') }}</h4>
        <p v-if="!result" class="mb-6 text-sm italic text-muted">{{ t('cms.income_for_rate') }}</p>
        <p v-else-if="'error' in result" role="alert" class="text-sm text-error">{{ result.error }}</p>
        <div v-else class="space-y-4">
          <div class="flex items-center justify-between text-sm"><span class="text-muted">{{ t('cms.standard_rate') }}</span><span class="font-medium">{{ hourlyRate(result.standardRate) }}</span></div>
          <div class="flex items-center justify-between text-sm"><span class="text-muted">{{ t('cms.discount') }}<span v-if="result.percentage"> ({{ percentage(result.percentage) }})</span></span><span class="font-medium" :class="result.percentage ? 'text-success' : ''">{{ result.percentage ? hourlyRate(result.rate - result.standardRate) : t('cms.none') }}</span></div>
          <div class="border-t border-default pt-4"><div class="flex items-center justify-between"><span class="text-xl font-bold text-[var(--tenant-primary,var(--ui-text-highlighted))]">{{ t('cms.your_rate') }}</span><span class="text-3xl font-bold text-[var(--tenant-accent-strong,var(--ui-primary))]">{{ hourlyRate(result.rate) }}</span></div></div>
        </div>
      </div>
    </div>
    <p v-if="note !== ''" class="mt-6 text-center text-xs text-muted">{{ note ?? t('cms.estimate_rate_note') }}</p>
  </div>
</template>

<script setup lang="ts">
import { calculateSlidingScaleRate } from '~/utils/pricing-calculator'

const props = defineProps<{ title?: string; description?: string; note?: string; rows: unknown[][] }>()
const { t, locale } = useI18n()
const householdSize = ref(1)
const income = ref<number>()
const period = ref<'annual' | 'monthly'>('annual')
const money = (value: number) => new Intl.NumberFormat(locale.value, { style: 'currency', currency: 'USD', currencyDisplay: 'code', maximumFractionDigits: 2 }).format(value)
const percentage = (value: number) => new Intl.NumberFormat(locale.value, { style: 'percent', maximumFractionDigits: 0 }).format(value / 100)
const hourlyRate = (value: number) => t('cms.amount_per_hour', { amount: money(value) })

const result = computed(() => {
  if (income.value === undefined) return null
  try {
    return calculateSlidingScaleRate({ householdSize: householdSize.value, income: income.value, period: period.value, rows: props.rows, locale: locale.value })
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
})
</script>
