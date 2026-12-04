<template>
  <div class="grid gap-3" :class="preview ? 'mx-auto max-w-44 grid-cols-1' : 'grid-cols-[minmax(0,1fr)_auto]'" :style="{ '--earnings-accent': presentation.light.accent, '--earnings-accent-dark': presentation.dark.accent }">
    <div class="flex items-end justify-center gap-2 border-b border-default pb-2" :class="preview ? 'h-36' : 'h-56'" role="group" :aria-label="$t('cms.earnings_by_month')">
      <button v-for="row in visibleMonths" :key="row.month" type="button" class="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2 rounded-lg px-0.5" :class="preview ? 'max-w-16' : ''" :aria-pressed="row.month === selected" :aria-label="`${monthLabel(row.month)} ${row.parts === null ? $t('cms.future_value_hidden') : paymentMoney(total(row.parts), currency, interfaceLocale)}`" @click="$emit('select', row.month)">
        <span class="relative w-full flex-1">
          <span class="absolute inset-x-0 border-t border-default" :style="{ top: `${zero}%` }" />
          <!-- One column per month, each source a step of the accent and no gap between them, as Airbnb's paid and upcoming. -->
          <span v-if="above(row.parts)" class="earnings-stack absolute inset-x-0 flex flex-col-reverse overflow-hidden rounded-t-md" :class="row.month > currentMonth ? 'opacity-30 shadow-none' : ''" :style="{ top: `${(top - above(row.parts)) / range * 100}%`, height: `max(1px, ${above(row.parts) / range * 100}%)` }">
            <span v-for="part in positive(row.parts)" :key="part.key" class="earnings-part w-full shrink-0" :style="{ height: `${part.amount / above(row.parts) * 100}%`, '--earnings-tint': `${tint(part.key)}%` }" />
          </span>
          <span v-if="below(row.parts)" class="earnings-part earnings-stack absolute inset-x-0 rounded-b-md" :style="{ top: `${zero}%`, height: `max(1px, ${below(row.parts) / range * 100}%)`, '--earnings-tint': '100%' }" />
        </span>
        <span v-if="!preview" class="text-[10px] sm:text-xs" :class="row.month === selected ? 'rounded-full bg-inverted px-1 py-0.5 font-semibold text-inverted' : 'text-muted'">{{ monthLabel(row.month) }}</span>
      </button>
    </div>
    <div v-if="!preview" class="flex h-48 flex-col justify-between text-right text-xs text-muted"><span v-for="tick in ticks" :key="tick">{{ compact(tick) }}</span></div>
    <div v-if="mobile && !preview && months.length > 5" class="col-span-full flex justify-between"><button type="button" class="p-2" :aria-label="$t('cms.previous_month')" :disabled="selected === months[0]?.month" @click="step(-1)"><UIcon name="i-lucide-chevron-left" /></button><button type="button" class="p-2" :aria-label="$t('cms.next_month')" :disabled="selected === months.at(-1)?.month" @click="step(1)"><UIcon name="i-lucide-chevron-right" /></button></div>
  </div>
</template>

<script setup lang="ts">
import { useMediaQuery } from '@vueuse/core'
import { paymentMoney } from '~/shared/payment-display'
import { formatCalendarDate } from '~/utils/timezone'
import { minorAmountToMajor } from '~/shared/prices'
import { earningsSourceTint } from '~/shared/earnings-display'
import type { CurrencyCode } from '~/shared/currencies'
import type { DashboardPresentation } from '~/shared/dashboard-presentation'
const { locale: interfaceLocale } = useI18n()

type Part = { key: string; amount: number }
/** A month is its parts, stacked in order; `null` hides a month's value. A part's key names its source in `earningsSources`. */
const props = defineProps<{ months: Array<{ month: string; parts: Part[] | null }>; selected: string; currency: string; presentation: DashboardPresentation; preview?: boolean }>()
const emit = defineEmits<{ select: [month: string] }>()
const mobile = useMediaQuery('(max-width: 639px)')
const selectedIndex = computed(() => props.months.findIndex(row => row.month === props.selected))
const visibleMonths = computed(() => { const first = Math.max(0, Math.min(props.months.length - 5, selectedIndex.value - 3)); return mobile.value && !props.preview && props.months.length > 5 ? props.months.slice(first, first + 5) : props.months })
const step = (direction: number) => { const row = props.months[selectedIndex.value + direction]; if (row) emit('select', row.month) }
const currentMonth = new Date().toISOString().slice(0, 7)
const positive = (parts: Part[] | null) => (parts ?? []).filter(part => part.amount > 0)
const above = (parts: Part[] | null) => positive(parts).reduce((sum, part) => sum + part.amount, 0)
const below = (parts: Part[] | null) => -(parts ?? []).filter(part => part.amount < 0).reduce((sum, part) => sum + part.amount, 0)
const total = (parts: Part[]) => parts.reduce((sum, part) => sum + part.amount, 0)
const tint = (key: string) => earningsSourceTint(key) ?? 100
const top = computed(() => Math.max(1, ...visibleMonths.value.map(row => above(row.parts))))
const bottom = computed(() => 0 - Math.max(0, ...visibleMonths.value.map(row => below(row.parts))) || 0)
const range = computed(() => top.value - bottom.value)
const zero = computed(() => top.value / range.value * 100)
const ticks = computed(() => [top.value, top.value - range.value / 3, top.value - range.value * 2 / 3, bottom.value])
const compact = (amount: number) => new Intl.NumberFormat(interfaceLocale.value, { style: 'currency', currency: props.currency, notation: 'compact', maximumFractionDigits: 0 }).format(Math.sign(amount) * Number(minorAmountToMajor(Math.abs(Math.round(amount)), props.currency as CurrencyCode)))
const monthLabel = (month: string) => formatCalendarDate(`${month}-01`, interfaceLocale.value, { month: 'short' })
</script>

