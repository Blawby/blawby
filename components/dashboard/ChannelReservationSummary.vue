<template>
  <DashboardSurface :presentation="presentation" :aria-label="$t('cms.channel_reservations')">
    <h2 class="text-xl font-semibold text-highlighted">{{ $t('cms.channel_reservations') }}</h2>
    <p class="mt-2 text-sm text-muted">{{ $t('cms.arriving_in_value_1', { value_1: month }) }}</p>
    <dl class="mt-4 space-y-4">
      <div v-for="row in rows" :key="row.channel + row.currency" class="flex items-center justify-between gap-4">
        <dt><span class="block font-medium text-highlighted">{{ labels[row.channel] }}</span><span class="text-sm text-muted">{{ row.count }} {{ row.count === 1 ? $t('cms.reservation') : $t('cms.reservations') }}</span></dt>
        <dd class="font-medium text-highlighted">{{ paymentMoney(row.amount, row.currency, moneyLocale) }}</dd>
      </div>
    </dl>
    <p class="mt-4 text-sm text-muted">{{ $t('cms.channel_reported_reservation_amounts_by_arrival_month_check_the_channel_for_bank') }}</p>
  </DashboardSurface>
</template>

<script setup lang="ts">
import type { EarningsPerformance } from '~/shared/earnings-display'
import type { DashboardPresentation } from '~/shared/dashboard-presentation'
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { paymentMoney } from '~/shared/payment-display'
const { locale: moneyLocale } = useI18n()

defineProps<{ rows: EarningsPerformance['channel_reservations']; month: string; presentation: DashboardPresentation }>()
const labels: Record<string, string> = { airbnb: 'Airbnb', booking_com: 'Booking.com', vrbo: 'Vrbo' }
</script>
