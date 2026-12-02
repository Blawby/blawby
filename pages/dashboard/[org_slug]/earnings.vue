<template>
  <DashboardIndexPanel id="earnings" class="dashboard-themed" :title="$t('cms.earnings')" :style="data ? dashboardThemeStyle(data.presentation) : undefined">
    <template #right><UDropdownMenu :items="settingsItems" :content="{ align: 'end' }"><UButton icon="i-lucide-settings" color="neutral" variant="ghost" square :aria-label="$t('cms.settings_and_documents')" /></UDropdownMenu></template>
    <div class="space-y-8 pb-10">
      <UAlert v-if="error" color="error" :title="$t('cms.earnings_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.earnings_request_failed'))" />
      <NuxtLink v-if="showingBookingValue" :to="level.path.value" class="block font-medium underline">{{ $t('cms.earnings_overview') }}</NuxtLink>
      <template v-if="data">
        <DashboardSurface :presentation="data.presentation">
          <h2 class="text-center text-sm font-semibold">{{ $t('cms.performance') }}</h2>
          <p class="mt-3 break-words text-center text-4xl font-semibold tracking-tight">{{ total }}</p>
          <p class="mt-2 text-center text-xs text-muted">{{ $t('cms.total_for_value_1_value_2', { value_1: monthName, value_2: data.performance.currency }) }}</p>
          <EarningsBars preview class="mt-5" :months="[{month: selected!.month, parts: earningsParts(selected!)}]" :selected="data.month" :currency="data.performance.currency" :presentation="data.presentation" @select="navigateTo(`${level.path.value}/performance`)" />
          <EarningsBreakdown class="my-5" :rows="data.performance.breakdown.filter(row => row.key !== 'net')" :presentation="data.presentation" />
          <UButton block color="neutral" variant="soft" :label="$t('cms.view_all_details')" :to="`${level.path.value}/performance`" />
        </DashboardSurface>
        <template v-if="data.payouts?.configured">
          <section v-for="group in payoutGroups" :key="group.title" class="space-y-4">
            <h2 class="text-xl font-semibold">{{ group.title }}</h2>
            <NuxtLink v-for="row in group.rows.slice(0, 3)" :key="row.id" :to="`${level.path.value}/payouts/${encodeURIComponent(row.id)}`" class="block">
              <DashboardSurface :presentation="data.presentation"><p class="text-xs text-muted">{{ payoutDate(row.created) }}</p><p class="mt-1 text-lg font-semibold">{{ paymentMoney(row.amount, row.currency.toUpperCase(), interfaceLocale) }}</p><p class="mt-1 text-xs text-muted">{{ $t('cms.value_1_arrival_value_2', { value_1: payoutStatusLabel(row.status), value_2: payoutDate(row.arrival_date) }) }}</p></DashboardSurface>
            </NuxtLink>
            <p v-if="!group.rows.length" class="text-sm text-muted">{{ group.empty }}</p>
            <UButton block color="neutral" variant="soft" :label="group.label" :to="{ path: `${level.path.value}/payouts`, query: { status: group.status } }" />
          </section>
        </template>
        <p v-else-if="data.performance.payouts_connected === false" class="text-sm text-muted">{{ $t('cms.connect_stripe_in_payments_payouts_to_receive_online_payments') }}</p>
        <section class="space-y-4"><h2 class="text-xl font-semibold">{{ $t('cms.reports') }}</h2><NuxtLink :to="`${level.path.value}/booking-value`" class="flex items-center justify-between py-3 font-medium underline">{{ data.performance.booking_value_title }}<UIcon name="i-lucide-chevron-right" /></NuxtLink><NuxtLink :to="`${level.path.value}/performance`" class="flex items-center justify-between py-3 font-medium underline"><i18n-t keypath="cms.monthly_earnings_report_content_1" scope="global"><template #content_1><UIcon name="i-lucide-chevron-right" /></template></i18n-t></NuxtLink><NuxtLink :to="`${level.path.value}/transactions`" class="flex items-center justify-between py-3 font-medium underline"><i18n-t keypath="cms.transactions_and_payment_history_content_1" scope="global"><template #content_1><UIcon name="i-lucide-chevron-right" /></template></i18n-t></NuxtLink><NuxtLink v-if="data.payouts?.configured" :to="`${level.path.value}/payouts`" class="flex items-center justify-between py-3 font-medium underline"><i18n-t keypath="cms.payout_history_and_csv_export_content_1" scope="global"><template #content_1><UIcon name="i-lucide-chevron-right" /></template></i18n-t></NuxtLink></section>
      </template>
      <PaymentsHelp />
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import { dashboardThemeStyle } from '~/shared/dashboard-presentation'
import PaymentsHelp from '~/components/dashboard/PaymentsHelp.vue'
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import EarningsBars from '~/components/dashboard/EarningsBars.vue'
import EarningsBreakdown from '~/components/dashboard/EarningsBreakdown.vue'
import { paymentMoney } from '~/shared/payment-display'
import { earningsParts, isEarningsOverview, payoutDate, payoutStatusLabel, type EarningsOverview } from '~/shared/earnings-display'
import { formatCalendarDate } from '~/utils/timezone'
const { t, locale: interfaceLocale } = useI18n()

definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
useSeoMeta({ title: () => t('cms.earnings_blawby'), robots: 'noindex, nofollow' })
const route = useRoute(), api = useDashboardApi(), level = useRouteLevel()
const showingBookingValue = computed(() => route.path.endsWith('/earnings/booking-value'))
const { data, error } = await useAsyncData(() => `earnings-overview:${route.params.org_slug}:${showingBookingValue.value}`, () => showingBookingValue.value ? Promise.resolve(null) : api<EarningsOverview>('/api/dashboard/payments', { query: { view: 'overview' }, validate: isEarningsOverview }))
const selected = computed(() => data.value?.performance.months.find(row => row.month === data.value?.month))
const monthName = computed(() => data.value ? formatCalendarDate(`${data.value.month}-01`, interfaceLocale.value, { month: 'long' }) : '')
const total = computed(() => selected.value && data.value ? paymentMoney(selected.value.total, data.value.performance.currency, interfaceLocale.value) : '')
const payoutGroups = computed(() => {
  const rows = data.value?.payouts?.payouts ?? []
  const other = rows.filter(row => row.status === 'failed' || row.status === 'canceled')
  return [
    { get title() { return t('cms.upcoming') }, get label() { return t('cms.view_all_upcoming') }, status: 'upcoming', empty: 'No upcoming payouts.', rows: rows.filter(row => ['pending', 'in_transit'].includes(row.status)) },
    { get title() { return t('cms.paid') }, get label() { return t('cms.view_all_paid') }, status: 'paid', empty: 'Nothing has been paid out yet.', rows: rows.filter(row => row.status === 'paid') },
    ...(other.length ? [{ get title() { return t('cms.failed_or_cancelled') }, get label() { return t('cms.view_all_payouts') }, status: 'all', empty: '', rows: other }] : []),
  ]
})
const settingsItems = computed(() => [[{ get label() { return t('cms.payout_settings') }, icon: 'i-lucide-landmark', to: `/dashboard/${route.params.org_slug}/payments` }, { get label() { return t('cms.plan_and_billing') }, icon: 'i-lucide-receipt', to: `/dashboard/${route.params.org_slug}/billing` }]])
</script>
